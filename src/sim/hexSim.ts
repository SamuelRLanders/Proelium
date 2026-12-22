import { randomFleet } from "./ai";
import { confinePoint, EDGE_NORMALS, edgeEntry, inArena, makeArena, spiral, type Arena } from "./arena";
import { MAX_SHIPS, TICK_RATE } from "./constants";
import { ACTIONS, compileProgram, CONDITIONS, DEFAULT_PROGRAM, parsePrograms, type CompiledProgram, type Programs } from "./programs";
import { emptyFleet, parseFleet, type Fleet } from "./fleet";
import { SpatialGrid } from "./grid";
import { ShipRegistry } from "./registry";
import { Rng } from "./rng";
import { FLEET_CLASS_IDS, SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClassId } from "./shipClasses";

/**
 * The simulation of one hex: an independent arena (a hexagon, see arena.ts) with its own ships,
 * spatial grid and local coordinates. Hexes never interact directly; the world sim (world.ts)
 * owns them and steps each one on the shared global tick.
 *
 * The prototype battle: the player's flagship and fleet start in formation around the centre ("approach"),
 * the bot fleet flies in through one edge after a few seconds ("battle"), and the battle ends
 * when one side has no ships left ("over").
 *
 * Deterministic: given the same setup and the same inputs at the same ticks, every run produces
 * bit-identical state. Only +, -, *, /, sqrt and floor are used on
 * floats; all randomness comes from the seeded Rng.
 *
 * Ships are stored struct-of-arrays. Slots are appended and never reused, so within a hex a
 * ship's index is a stable id for the renderer; across hexes ships are known by global id.
 *
 * Movement: each ship only sees enemies within DETECTION_RANGE, and acts on its class's program
 * (programs.ts). The default: attack the enemy it sees (the one its player marked, if in sight,
 * else the nearest); with none in sight fly to its side's waypoint, or else to the map center,
 * and circle it there. A flagship is flown by its player instead (steer inputs): it goes where
 * it's steered, or holds still, and only picks its own targets to fire at.
 */

export const PLAYER = 0;
export const ENEMY = 1;

export type Phase = "approach" | "battle" | "over";

export interface HexSetup {
  seed: number;
  /** Arena size: centre to vertex, world units. */
  radius: number;
  /** Global tick the hex starts at, so a hex created mid-game runs on the shared clock. Default 0. */
  startTick?: number;
  /** The human player's fleet, which starts in formation around their flagship at the centre. */
  playerFleet: Fleet;
  /** The bot fleet. Default: random, from the seed, costing as much as the player's fleet. */
  enemyFleet?: Fleet;
  /** Ticks until the bot fleet flies in. Default ENEMY_ARRIVAL_TICKS. */
  enemyArrivalTicks?: number;
  /** Behavior programs for some ship classes; the rest run DEFAULT_PROGRAM. */
  programs?: Programs;
  /**
   * Tests: place exactly these ships instead. Then there's no formation, no flagship unless one
   * is listed, and no bot arrival, and the battle starts at once.
   */
  ships?: ShipPlacement[];
}

export interface ShipPlacement {
  team: number;
  classId: ShipClassId;
  x: number;
  y: number;
}

/** Sets the point the player's ships head for when they see no enemy. */
export interface WaypointInput {
  kind: "waypoint";
  tick: number;
  player: number;
  x: number;
  y: number;
}

/** Clears the player's waypoint: idle ships go back to heading for the map center. */
export interface ClearWaypointInput {
  kind: "clearWaypoint";
  tick: number;
  player: number;
}

/**
 * Steers the player's flagship: it heads in direction (dx, dy) at top speed, or with (0, 0) slows
 * to a stop and holds still. Only the direction matters, not the length.
 */
export interface SteerInput {
  kind: "steer";
  tick: number;
  player: number;
  dx: number;
  dy: number;
}

/**
 * Marks an enemy ship, named by its global id: every one of the player's ships that sees it
 * attacks it ahead of anything else. The mark lasts until it's cleared or the ship is destroyed.
 */
export interface MarkInput {
  kind: "mark";
  tick: number;
  player: number;
  gid: number;
}

/** Clears the player's mark. */
export interface ClearMarkInput {
  kind: "clearMark";
  tick: number;
  player: number;
}

/** During battle, a player gives up: the battle ends at once and the other side wins. */
export interface YieldInput {
  kind: "yield";
  tick: number;
  player: number;
}

export type Input = WaypointInput | ClearWaypointInput | MarkInput | ClearMarkInput | SteerInput | YieldInput;

const RAM = 0, LASER = 1;

/** Program codes (see programs.ts). */
const IF_ENEMY = CONDITIONS.indexOf("enemyInSight");
const IF_WAYPOINT = CONDITIONS.indexOf("hasWaypoint");
const IF_ALWAYS = CONDITIONS.indexOf("always");
const DO_ATTACK = ACTIONS.indexOf("attack");
const DO_ORBIT_WAYPOINT = ACTIONS.indexOf("orbitWaypoint");
const DO_ORBIT_CENTER = ACTIONS.indexOf("orbitCenter");
/** No rule matched: hold still. */
const DO_NOTHING = -1;

/** Per-class constants converted to per-tick units. */
interface ClassStats {
  radius: number;
  health: number;
  speed: number;
  steer: number;
  attack: typeof RAM | typeof LASER;
  damage: number;
  /** Rams only: damage the rammer takes per hit. */
  selfDamage: number;
  range: number;
  rangeSq: number;
  /** Ticks between shots, or between rams. */
  cooldown: number;
}

const CLASS_STATS: ClassStats[] = SHIP_CLASS_IDS.map((id) => {
  const c = SHIP_CLASSES[id];
  const a = c.attack;
  const range = a.kind === "ram" ? 0 : a.range;
  return {
    radius: c.radius,
    health: c.health,
    speed: c.speed / TICK_RATE,
    steer: Math.min(1, c.agility / TICK_RATE),
    attack: a.kind === "ram" ? RAM : LASER,
    damage: a.damage,
    selfDamage: a.kind === "ram" ? a.selfDamage : 0,
    range,
    rangeSq: range * range,
    cooldown: Math.max(1, Math.round(a.cooldown * TICK_RATE)),
  };
});

export const CLASS_INDEX: Readonly<Record<ShipClassId, number>> = Object.fromEntries(
  SHIP_CLASS_IDS.map((id, i) => [id, i]),
) as Record<ShipClassId, number>;

/** Ticks between nearest-enemy searches (staggered per ship). */
const RETARGET_TICKS = 10;
/** How far every ship can see enemies, world units. */
export const DETECTION_RANGE = 600;
const DETECTION_RANGE_SQ = DETECTION_RANGE * DETECTION_RANGE;
/**
 * Ships with nothing in sight circle their goal point (target or map center) instead of piling
 * onto it: orbits are ORBIT_RADIUS plus up to 3 ORBIT_SPREAD steps (per ship), and within
 * ORBIT_BAND of its orbit a ship blends from flying in to flying around, at ORBIT_SPEED of top speed.
 */
const ORBIT_RADIUS = 220;
const ORBIT_SPREAD = 45;
const ORBIT_BAND = 140;
const ORBIT_SPEED = 0.7;
const SEPARATION_GAP = 6;
const GRID_CELL = 48;
/** Rammers aim at where their target will be in up to this many ticks. */
const RAM_LEAD_TICKS = 30;
/** Ticks from the start until the bot fleet flies in. */
export const ENEMY_ARRIVAL_TICKS = 3 * TICK_RATE;
/** Distance between neighbouring cells of the starting formation and the bot fleet's entry rows. */
const FORMATION_SPACING = 30;
/** A random bot fleet is worth at least this many points, even against a tiny player fleet. */
const MIN_ENEMY_POINTS = 30;

export class HexSim {
  readonly arena: Arena;
  /** Bounding box of the arena. */
  readonly width: number;
  readonly height: number;
  /** Global tick this hex started at. */
  readonly startTick: number;
  /** Tick the bot fleet flies in (-1 if it never does). */
  readonly enemyArrivalTick: number;

  /** The global tick this hex will run next. */
  tick: number;
  phase: Phase = "approach";
  /** Set when phase is "over": the winning player, or -1 for a draw. */
  winner = -1;
  /** The player who yielded, or -1. */
  yielded = -1;
  /** Tick the battle phase began (-1 until then). */
  battleStartTick = -1;
  /** Each side's flagship slot, or -1 (none, or destroyed). */
  readonly flagship: [number, number] = [-1, -1];

  /** Ships currently alive on the board, per player. */
  readonly aliveCount: [number, number] = [0, 0];

  count = 0;
  readonly x = new Float64Array(MAX_SHIPS);
  readonly y = new Float64Array(MAX_SHIPS);
  readonly vx = new Float64Array(MAX_SHIPS);
  readonly vy = new Float64Array(MAX_SHIPS);
  /** Unit heading (direction the nose points). */
  readonly hx = new Float64Array(MAX_SHIPS);
  readonly hy = new Float64Array(MAX_SHIPS);
  readonly hp = new Float64Array(MAX_SHIPS);
  readonly cooldown = new Int32Array(MAX_SHIPS);
  readonly target = new Int32Array(MAX_SHIPS);
  readonly retarget = new Int32Array(MAX_SHIPS);
  readonly team = new Uint8Array(MAX_SHIPS);
  /** Index into SHIP_CLASS_IDS. */
  readonly cls = new Uint8Array(MAX_SHIPS);
  readonly alive = new Uint8Array(MAX_SHIPS);
  /** Each ship's global id in the world's ShipRegistry: permanent, unlike its slot here. */
  readonly gid = new Int32Array(MAX_SHIPS);

  /** Each player's waypoint, if set: idle ships fly there instead of to the center. */
  readonly hasWaypoint: [boolean, boolean] = [false, false];
  readonly waypointX: [number, number] = [0, 0];
  readonly waypointY: [number, number] = [0, 0];
  /** The enemy ship each player has marked (its slot here), or -1. */
  readonly mark: [number, number] = [-1, -1];
  /** Each player's flagship steering: a unit direction, or (0, 0) to hold still. */
  readonly steerX: [number, number] = [0, 0];
  readonly steerY: [number, number] = [0, 0];

  /**
   * Events from the last step: laser [shooter, target] pairs, destroyed ship indices, and ram
   * hits as [x, y] pairs (where the two hulls met).
   */
  readonly shots: number[] = [];
  readonly deaths: number[] = [];
  readonly rams: number[] = [];

  /** Every input applied so far, in order. Setup + this list is a full replay. */
  readonly inputLog: Input[] = [];

  private readonly rng: Rng;
  private readonly grid: SpatialGrid;
  private pending: Input[] = [];
  private readonly enemyFleet: Fleet | null;
  /** Each class's compiled program, by class index. */
  private readonly programs: CompiledProgram[];

  /**
   * `registry` is the world's ship registry, where this hex's ships get their global ids, and
   * `hexId` is this hex's index in the world. A standalone hex (tests) gets its own registry.
   */
  constructor(
    setup: HexSetup,
    readonly registry = new ShipRegistry(),
    readonly hexId = 0,
  ) {
    this.arena = makeArena(setup.radius);
    this.width = this.arena.width;
    this.height = this.arena.height;
    this.startTick = setup.startTick ?? 0;
    this.tick = this.startTick;
    this.rng = new Rng(setup.seed);
    this.grid = new SpatialGrid(this.width, this.height, GRID_CELL, MAX_SHIPS);
    this.target.fill(-1);
    this.enemyFleet = setup.enemyFleet ? parseFleet(setup.enemyFleet) : null;
    const programs = parsePrograms(setup.programs);
    this.programs = SHIP_CLASS_IDS.map((id) => compileProgram((id === "flagship" ? null : programs[id]) ?? DEFAULT_PROGRAM));

    if (setup.ships) {
      for (const p of setup.ships) this.spawnShip(p.team, CLASS_INDEX[p.classId], p.x, p.y);
      this.enemyArrivalTick = -1;
      this.phase = "battle";
      this.battleStartTick = this.tick;
      return;
    }
    this.enemyArrivalTick = this.tick + (setup.enemyArrivalTicks ?? ENEMY_ARRIVAL_TICKS);
    this.placeFormation(parseFleet(setup.playerFleet) ?? emptyFleet());
  }

  /** Schedules an input. Inputs for the same tick apply in the order they were queued. */
  queue(input: Input): void {
    if (input.tick < this.tick) throw new Error(`input for past tick ${input.tick} (now ${this.tick})`);
    let i = this.pending.length;
    while (i > 0 && this.pending[i - 1]!.tick > input.tick) i--;
    this.pending.splice(i, 0, input);
  }

  step(): void {
    this.shots.length = 0;
    this.deaths.length = 0;
    this.rams.length = 0;
    // Keep counting after the battle ends: every hex stays on the shared global tick.
    if (this.phase === "over") {
      this.tick++;
      return;
    }

    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      if (this.apply(input)) this.inputLog.push(input);
      // A yield ends the battle on the spot: nothing else happens this tick.
      if (this.yielded >= 0) {
        this.tick++;
        return;
      }
    }

    if (this.phase === "approach" && this.tick >= this.enemyArrivalTick) {
      this.enemyArrives();
      this.phase = "battle";
      this.battleStartTick = this.tick;
    }

    this.grid.build(this.x, this.y, this.alive, this.count);
    for (let i = 0; i < this.count; i++) if (this.alive[i]) this.updateShip(i);
    if (this.phase === "battle") this.checkEnd();

    this.tick++;
  }

  /** Applies one input. Returns whether it changed anything (only those are logged). */
  private apply(input: Input): boolean {
    const p = input.player;
    if (p !== PLAYER && p !== ENEMY) return false;
    switch (input.kind) {
      case "waypoint": {
        if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return false;
        const pt = [input.x, input.y];
        confinePoint(this.arena, pt);
        this.hasWaypoint[p] = true;
        this.waypointX[p] = pt[0]!;
        this.waypointY[p] = pt[1]!;
        return true;
      }
      case "clearWaypoint":
        if (!this.hasWaypoint[p]) return false;
        this.hasWaypoint[p] = false;
        return true;
      case "mark": {
        if (!Number.isInteger(input.gid) || this.registry.hexOf(input.gid) !== this.hexId) return false;
        const m = this.registry.slotOf(input.gid);
        if (!this.alive[m] || this.team[m] === p || this.mark[p] === m) return false;
        this.mark[p] = m;
        return true;
      }
      case "clearMark":
        if (this.mark[p] < 0) return false;
        this.mark[p] = -1;
        return true;
      case "steer": {
        const { dx, dy } = input;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
        const l = Math.sqrt(dx * dx + dy * dy);
        const sx = l > 1e-9 ? dx / l : 0, sy = l > 1e-9 ? dy / l : 0;
        if (sx === this.steerX[p] && sy === this.steerY[p]) return false;
        this.steerX[p] = sx;
        this.steerY[p] = sy;
        return true;
      }
      case "yield":
        if (this.phase !== "battle") return false;
        this.yielded = p;
        this.winner = p === PLAYER ? ENEMY : PLAYER;
        this.phase = "over";
        return true;
      default:
        return false;
    }
  }

  /**
   * The player's flagship at the centre and their fleet in a hexagonal formation around it,
   * largest hulls innermost.
   */
  private placeFormation(fleet: Fleet): void {
    const order = [...FLEET_CLASS_IDS].sort((p, q) => SHIP_CLASSES[q].radius - SHIP_CLASSES[p].radius);
    const classes: number[] = [CLASS_INDEX.flagship];
    for (const id of order) for (let k = 0; k < fleet[id]; k++) classes.push(CLASS_INDEX[id]);
    const cells = spiral(classes.length, FORMATION_SPACING);
    classes.forEach((c, k) => this.spawnShip(PLAYER, c, this.arena.cx + cells[k * 2]!, this.arena.cy + cells[k * 2 + 1]!));
  }

  /** The bot fleet flies in through an edge picked by the seed, in rows just inside it. */
  private enemyArrives(): void {
    const fleet = this.enemyFleet ?? randomFleet(this.rng, Math.max(MIN_ENEMY_POINTS, this.playerFleetCost()));
    const classes: number[] = [];
    for (const id of FLEET_CLASS_IDS) for (let k = 0; k < fleet[id]; k++) classes.push(CLASS_INDEX[id]);
    // Shuffle, so the classes mix along the rows.
    for (let k = classes.length - 1; k > 0; k--) {
      const j = this.rng.int(k + 1);
      [classes[k], classes[j]] = [classes[j]!, classes[k]!];
    }
    const edge = this.rng.int(6);
    const spots = edgeEntry(this.rng, this.arena, edge, classes.length, FORMATION_SPACING);
    classes.forEach((c, k) => this.spawnShip(ENEMY, c, spots[k * 2]!, spots[k * 2 + 1]!));
  }

  /** What the player's ships cost (the flagship is free). */
  private playerFleetCost(): number {
    let cost = 0;
    for (let i = 0; i < this.count; i++) if (this.team[i] === PLAYER) cost += SHIP_CLASSES[SHIP_CLASS_IDS[this.cls[i]!]!].cost;
    return cost;
  }

  /** Adds a ship of class c at (px, py). A flagship becomes its side's flagship. */
  private spawnShip(team: number, c: number, px: number, py: number): void {
    if (this.count >= MAX_SHIPS) return;
    if (c === CLASS_INDEX.flagship) this.flagship[team as 0 | 1] = this.count;
    this.addShip(team, c, px, py);
  }

  private readonly pointBuf = [0, 0];

  private addShip(team: number, c: number, px: number, py: number): void {
    const i = this.count++;
    const pt = this.pointBuf;
    pt[0] = px;
    pt[1] = py;
    confinePoint(this.arena, pt);
    const x = pt[0]!, y = pt[1]!;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = 0;
    this.vy[i] = 0;
    // Face the centre until the ship starts moving.
    const dx = this.arena.cx - x;
    const dy = this.arena.cy - y;
    const d = Math.sqrt(dx * dx + dy * dy);
    this.hx[i] = d > 1e-6 ? dx / d : 1;
    this.hy[i] = d > 1e-6 ? dy / d : 0;
    const s = CLASS_STATS[c]!;
    this.hp[i] = s.health;
    this.cooldown[i] = s.attack === LASER ? i % s.cooldown : 0; // stagger first shots
    this.target[i] = -1;
    this.retarget[i] = 0;
    this.team[i] = team;
    this.cls[i] = c;
    this.alive[i] = 1;
    this.gid[i] = this.registry.issue(this.hexId, i);
    this.aliveCount[team as 0 | 1]++;
  }

  private updateShip(i: number): void {
    const s = CLASS_STATS[this.cls[i]!]!;
    const x = this.x, y = this.y;

    // Targeting: the enemy its player marked, whenever it's in sight. Otherwise keep the current
    // target while it's alive and in sight, and re-search for the nearest visible enemy every few
    // ticks. A ship with nothing in sight also waits for its next search rather than searching every tick.
    const team = this.team[i] as 0 | 1;
    let t = this.target[i]!;
    const m = this.mark[team];
    let marked = false;
    if (m >= 0) {
      const ex = x[m]! - x[i]!, ey = y[m]! - y[i]!;
      marked = ex * ex + ey * ey <= DETECTION_RANGE_SQ;
    }
    let lost = false;
    if (marked) {
      t = m;
      this.target[i] = m;
    } else if (t >= 0) {
      const ex = x[t]! - x[i]!, ey = y[t]! - y[i]!;
      lost = !this.alive[t] || ex * ex + ey * ey > DETECTION_RANGE_SQ;
    }
    if (!marked && (lost || --this.retarget[i]! <= 0)) {
      t = this.nearestEnemy(i);
      this.target[i] = t;
      this.retarget[i] = RETARGET_TICKS + (i % RETARGET_TICKS);
    }

    if (this.cooldown[i]! > 0) this.cooldown[i]!--;

    // A flagship is flown by its player: it goes where it's steered and fires at whatever it sees in range.
    const piloted = this.flagship[team] === i;
    let dvx = 0, dvy = 0;
    if (piloted) {
      dvx = this.steerX[team] * s.speed;
      dvy = this.steerY[team] * s.speed;
      if (t >= 0 && s.attack === LASER && this.cooldown[i] === 0) {
        let f = t;
        let dx = x[f]! - x[i]!, dy = y[f]! - y[i]!;
        if (marked && dx * dx + dy * dy > s.rangeSq) {
          // The mark is in sight but out of range: shoot the nearest enemy meanwhile.
          f = this.nearestEnemy(i);
          dx = x[f]! - x[i]!;
          dy = y[f]! - y[i]!;
        }
        if (dx * dx + dy * dy <= s.rangeSq) {
          this.cooldown[i] = s.cooldown;
          this.shots.push(i, f);
          this.damage(f, s.damage);
        }
      }
    } else {
      const act = this.decide(i, t, team);
      if (act === DO_ATTACK && t >= 0) {
        const dx = x[t]! - x[i]!;
        const dy = y[t]! - y[i]!;
        const d = Math.sqrt(dx * dx + dy * dy);
        const ux = d > 1e-9 ? dx / d : 1;
        const uy = d > 1e-9 ? dy / d : 0;

        if (s.attack === RAM) {
          // Contact: the hulls touch, give or take one tick of travel.
          if (this.cooldown[i] === 0 && d <= s.radius + CLASS_STATS[this.cls[t]!]!.radius + s.speed) {
            // Hit: both hulls take damage, and the rammer bounces off.
            this.rams.push(x[i]! + ux * s.radius, y[i]! + uy * s.radius);
            this.damage(t, s.damage);
            this.damage(i, s.selfDamage);
            if (!this.alive[i]) return;
            this.cooldown[i] = s.cooldown;
            this.vx[i] = -ux * s.speed * 0.5;
            this.vy[i] = -uy * s.speed * 0.5;
          }
          if (this.cooldown[i]! > 0) {
            // Veer off to one side to come round for another run.
            const side = i & 1 ? 1 : -1;
            dvx = (-ux * 0.4 - uy * side * 0.9) * s.speed;
            dvy = (-uy * 0.4 + ux * side * 0.9) * s.speed;
          } else {
            // Charge at where the target will be, not where it is, or a circling target is never caught.
            const lead = Math.min(d / s.speed, RAM_LEAD_TICKS);
            const ax = dx + this.vx[t]! * lead, ay = dy + this.vy[t]! * lead;
            const al = Math.sqrt(ax * ax + ay * ay);
            dvx = al > 1e-9 ? (ax / al) * s.speed : ux * s.speed;
            dvy = al > 1e-9 ? (ay / al) * s.speed : uy * s.speed;
          }
        } else {
          if (d > s.range * 0.85) {
            dvx = ux * s.speed;
            dvy = uy * s.speed;
          } else {
            // In range: circle the target, drifting toward ~60% of max range.
            const side = i & 1 ? 1 : -1;
            const radial = (d - s.range * 0.6) / s.range;
            dvx = (-uy * side * 0.6 + ux * radial) * s.speed;
            dvy = (ux * side * 0.6 + uy * radial) * s.speed;
          }
          if (this.cooldown[i] === 0 && d * d <= s.rangeSq) {
            this.cooldown[i] = s.cooldown;
            this.shots.push(i, t);
            this.damage(t, s.damage);
          }
        }
      } else if (act === DO_ORBIT_WAYPOINT || act === DO_ORBIT_CENTER) {
        // Head for the side's target point (or the map center) and circle it.
        const way = act === DO_ORBIT_WAYPOINT && this.hasWaypoint[team];
        const gx = way ? this.waypointX[team] : this.arena.cx;
        const gy = way ? this.waypointY[team] : this.arena.cy;
        const dx = gx - x[i]!, dy = gy - y[i]!;
        const d = Math.sqrt(dx * dx + dy * dy);
        const ux = d > 1e-9 ? dx / d : 1, uy = d > 1e-9 ? dy / d : 0;
        // radial is 1 far outside the orbit (fly straight in), -1 well inside (fly out), 0 on it.
        const orbit = ORBIT_RADIUS + (i % 4) * ORBIT_SPREAD;
        const radial = clamp((d - orbit) / ORBIT_BAND, -1, 1);
        const out = radial < 0 ? -radial : radial;
        // Everyone circles the same way (clockwise on screen, y down), so orbits don't cross head-on.
        const wx = ux * radial + uy * (1 - out);
        const wy = uy * radial - ux * (1 - out);
        const wl = Math.sqrt(wx * wx + wy * wy);
        const sp = s.speed * (ORBIT_SPEED + (1 - ORBIT_SPEED) * out);
        dvx = (wx / wl) * sp;
        dvy = (wy / wl) * sp;
      }
      // DO_NOTHING (or attack with no enemy in sight): hold still.
    }

    // Separation from nearby friendly ships so groups don't collapse into a point. The flagship
    // goes exactly where it's steered; the fleet makes way for it.
    const g = this.grid;
    const cx = g.cellX(x[i]!), cy = g.cellY(y[i]!);
    if (!piloted) for (let gy = Math.max(0, cy - 1); gy <= Math.min(g.rows - 1, cy + 1); gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(g.cols - 1, cx + 1); gx++) {
        const cell = gy * g.cols + gx;
        for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
          const j = g.items[k]!;
          if (j === i || !this.alive[j] || this.team[j] !== this.team[i]) continue;
          const minD = s.radius + CLASS_STATS[this.cls[j]!]!.radius + SEPARATION_GAP;
          let ex = x[i]! - x[j]!;
          let ey = y[i]! - y[j]!;
          let d2 = ex * ex + ey * ey;
          if (d2 >= minD * minD) continue;
          if (d2 < 1e-12) {
            ex = i < j ? -1 : 1; // exactly overlapping: split deterministically
            ey = 0;
            d2 = 1;
          }
          const d = Math.sqrt(d2);
          const push = (1 - d / minD) * s.speed;
          dvx += (ex / d) * push;
          dvy += (ey / d) * push;
        }
      }
    }

    // Steer velocity toward desired velocity, cap speed, move, stay in the arena.
    let vx = this.vx[i]! + (dvx - this.vx[i]!) * s.steer;
    let vy = this.vy[i]! + (dvy - this.vy[i]!) * s.steer;
    const sp2 = vx * vx + vy * vy;
    if (sp2 > s.speed * s.speed) {
      const k = s.speed / Math.sqrt(sp2);
      vx *= k;
      vy *= k;
    }
    x[i] = x[i]! + vx;
    y[i] = y[i]! + vy;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.confine(i);
    vx = this.vx[i]!;
    vy = this.vy[i]!;
    const sp = Math.sqrt(vx * vx + vy * vy);
    if (sp > 0.05) {
      this.hx[i] = vx / sp;
      this.hy[i] = vy / sp;
    }
  }

  /** The action of the first rule in ship i's program whose condition holds (t: the enemy it sees, or -1). */
  private decide(i: number, t: number, team: 0 | 1): number {
    const prog = this.programs[this.cls[i]!]!;
    for (let k = 0; k < prog.length; k += 2) {
      const c = prog[k]!;
      if (c === IF_ALWAYS || (c === IF_ENEMY && t >= 0) || (c === IF_WAYPOINT && this.hasWaypoint[team])) return prog[k + 1]!;
    }
    return DO_NOTHING;
  }

  /** Keeps ship i in the arena: pushed back in across any edge it crossed, losing its speed into that edge. */
  private confine(i: number): void {
    const a = this.arena;
    if (inArena(a, this.x[i]!, this.y[i]!)) return;
    for (let pass = 0; pass < 2; pass++) {
      let any = false;
      for (const [nx, ny] of EDGE_NORMALS) {
        const d = (this.x[i]! - a.cx) * nx + (this.y[i]! - a.cy) * ny - a.apothem;
        if (d <= 0) continue;
        any = true;
        this.x[i]! -= nx * d;
        this.y[i]! -= ny * d;
        const vn = this.vx[i]! * nx + this.vy[i]! * ny;
        if (vn > 0) {
          this.vx[i]! -= nx * vn;
          this.vy[i]! -= ny * vn;
        }
      }
      if (!any) return;
    }
  }

  /**
   * Nearest living enemy that ship i can see (within DETECTION_RANGE), or -1. Searches grid
   * rings outward and stops as soon as no unsearched cell could hold anything closer.
   */
  nearestEnemy(i: number): number {
    const g = this.grid;
    const px = this.x[i]!, py = this.y[i]!;
    const team = this.team[i];
    const cx = g.cellX(px), cy = g.cellY(py);
    let best = -1;
    let bestD2 = DETECTION_RANGE_SQ;

    const scan = (gx: number, gy: number) => {
      if (gx < 0 || gy < 0 || gx >= g.cols || gy >= g.rows) return;
      const cell = gy * g.cols + gx;
      for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
        const j = g.items[k]!;
        if (!this.alive[j] || this.team[j] === team) continue;
        const dx = this.x[j]! - px, dy = this.y[j]! - py;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2 || (d2 === bestD2 && (best < 0 || j < best))) {
          bestD2 = d2;
          best = j;
        }
      }
    };

    // Every cell beyond ring r is at least r * cellSize away, so past this ring nothing is in range.
    const rings = Math.ceil(DETECTION_RANGE / g.cellSize);
    for (let r = 0; r <= rings; r++) {
      if (r === 0) scan(cx, cy);
      else {
        // Skip the parts of the ring that fall off the grid.
        if (cx - r < 0 && cy - r < 0 && cx + r >= g.cols && cy + r >= g.rows) break;
        for (let gx = Math.max(0, cx - r); gx <= Math.min(g.cols - 1, cx + r); gx++) {
          scan(gx, cy - r);
          scan(gx, cy + r);
        }
        for (let gy = Math.max(0, cy - r + 1); gy <= Math.min(g.rows - 1, cy + r - 1); gy++) {
          scan(cx - r, gy);
          scan(cx + r, gy);
        }
      }
      const reach = r * g.cellSize;
      if (best >= 0 && bestD2 <= reach * reach) return best;
    }
    return best;
  }

  private damage(t: number, amount: number): void {
    if (!this.alive[t]) return;
    this.hp[t]! -= amount;
    if (this.hp[t]! <= 0) this.kill(t);
  }

  private kill(i: number): void {
    if (!this.alive[i]) return;
    this.alive[i] = 0;
    this.aliveCount[this.team[i] as 0 | 1]--;
    this.deaths.push(i);
    this.registry.release(this.gid[i]!);
    const team = this.team[i] as 0 | 1;
    if (this.flagship[team] === i) this.flagship[team] = -1;
    const other = team === PLAYER ? ENEMY : PLAYER;
    if (this.mark[other] === i) this.mark[other] = -1;
  }

  private checkEnd(): void {
    const [mine, theirs] = this.aliveCount;
    if (mine > 0 && theirs > 0) return;
    this.phase = "over";
    this.winner = mine === 0 && theirs === 0 ? -1 : mine === 0 ? ENEMY : PLAYER;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** FNV-1a hash of the ship state, for determinism checks. */
export function stateHash(b: HexSim): number {
  let h = 0x811c9dc5 ^ b.tick;
  const mix = (arr: Float64Array) => {
    const words = new Uint32Array(arr.buffer, 0, b.count * 2);
    for (let k = 0; k < words.length; k++) h = Math.imul(h ^ words[k]!, 0x01000193);
  };
  mix(b.x);
  mix(b.y);
  mix(b.hp);
  for (let i = 0; i < b.count; i++) h = Math.imul(h ^ b.alive[i]!, 0x01000193);
  for (const p of [0, 1] as const) {
    h = Math.imul(h ^ (b.hasWaypoint[p] ? 1 : 0), 0x01000193);
    const w = new Uint32Array(new Float64Array([b.waypointX[p], b.waypointY[p], b.steerX[p], b.steerY[p], b.mark[p]]).buffer);
    for (const v of w) h = Math.imul(h ^ v, 0x01000193);
  }
  h = Math.imul(h ^ (b.yielded + 1), 0x01000193);
  return h >>> 0;
}
