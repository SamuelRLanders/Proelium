import { randomDeployment, randomFleet } from "./ai";
import { MAX_MISSILES, MAX_SHIPS, TICK_RATE } from "./constants";
import { emptyFleet, parseFleet, type Fleet } from "./fleet";
import { SpatialGrid } from "./grid";
import { ShipRegistry } from "./registry";
import { Rng } from "./rng";
import { SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClassId } from "./shipClasses";

/**
 * The simulation of one hex: an independent arena with its own ships, spatial grid and local
 * coordinates. For now it still runs the old battle prototype (deploy, then battle). Hexes never
 * interact directly; the world sim (world.ts) owns them and steps each one on the shared global
 * tick.
 *
 * Deterministic: given the same setup and the same inputs at the same ticks, every run produces
 * bit-identical state. Only +, -, *, /, sqrt and floor are used on
 * floats; all randomness comes from the seeded Rng.
 *
 * Ships are stored struct-of-arrays. Once the battle starts, slots are appended and never
 * reused, so a ship's index is a stable id for the renderer. During deployment a removed group
 * is compacted out (nothing refers to ship indices yet) and `rosterVersion` goes up, so the
 * renderer knows indices moved.
 *
 * Movement: each ship only sees enemies within DETECTION_RANGE. It attacks the nearest one it
 * sees; with none in sight it flies to its side's target point, or else to the map center, and
 * circles it there.
 */

export const PLAYER = 0;
export const ENEMY = 1;

export type Phase = "deploy" | "battle" | "over";

export interface HexSetup {
  seed: number;
  /** Battlefield size in world units. */
  width: number;
  height: number;
  /**
   * Ticks of deployment before the battle starts on its own. Leave it out to wait for the
   * player's ready input, however long that takes.
   */
  deployTicks?: number;
  /** Global tick the hex starts at, so a hex created mid-game runs on the shared clock. Default 0. */
  startTick?: number;
  /** The human player's fleet: what they may place. The enemy fleet is generated from the seed. */
  playerFleet: Fleet;
}

/** A player places one group of a ship class at a point. Applied at the start of `tick`. */
export interface SpawnInput {
  kind?: "spawn";
  tick: number;
  player: number;
  classId: ShipClassId;
  x: number;
  y: number;
}

/**
 * A player is done deploying. Once the human player is ready, the battle starts at that tick.
 * Ignored while they still have ships to place. (The enemy AI is always ready.)
 */
export interface ReadyInput {
  kind: "ready";
  tick: number;
  player: number;
}

/**
 * During deployment, takes back the player's group nearest (x, y), if one of its ships is
 * within `radius` of that point (measured to the hull's edge). The group returns to stock.
 */
export interface RemoveInput {
  kind: "remove";
  tick: number;
  player: number;
  x: number;
  y: number;
  radius: number;
}

/** During battle, sets the point the player's ships head for when they see no enemy. */
export interface TargetInput {
  kind: "target";
  tick: number;
  player: number;
  x: number;
  y: number;
}

/** Clears the player's target point: idle ships go back to heading for the map center. */
export interface ClearTargetInput {
  kind: "clearTarget";
  tick: number;
  player: number;
}

/** During battle, a player gives up: the battle ends at once and the other side wins. */
export interface YieldInput {
  kind: "yield";
  tick: number;
  player: number;
}

export type Input = SpawnInput | ReadyInput | RemoveInput | TargetInput | ClearTargetInput | YieldInput;

const RAM = 0, LASER = 1, MISSILE = 2;

/** Per-class constants converted to per-tick units. */
interface ClassStats {
  radius: number;
  health: number;
  speed: number;
  steer: number;
  attack: typeof RAM | typeof LASER | typeof MISSILE;
  damage: number;
  missileSpeed: number;
  splash: number;
  range: number;
  rangeSq: number;
  cooldown: number;
  groupSize: number;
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
    attack: a.kind === "ram" ? RAM : a.kind === "laser" ? LASER : MISSILE,
    damage: a.damage,
    missileSpeed: a.kind === "missile" ? a.speed / TICK_RATE : 0,
    splash: a.kind === "missile" ? a.splash : 0,
    range,
    rangeSq: range * range,
    cooldown: a.kind === "ram" ? 0 : Math.max(1, Math.round(a.cooldown * TICK_RATE)),
    groupSize: c.groupSize,
  };
});

export const CLASS_INDEX: Readonly<Record<ShipClassId, number>> = Object.fromEntries(
  SHIP_CLASS_IDS.map((id, i) => [id, i]),
) as Record<ShipClassId, number>;

/** Offsets of the three drones in a bundle when placed (matches the drone icon in shipModels.ts). */
const DRONE_OFFSETS = [0, -4.5, -4, 2.5, 4, 2.5];

/** Ticks between nearest-enemy searches (staggered per ship). */
const RETARGET_TICKS = 10;
/** How far every ship can see enemies, world units (twice a frigate's laser range). */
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

export class HexSim {
  readonly width: number;
  readonly height: number;
  /** Ticks until the battle starts on its own, or Infinity to wait for the player. */
  readonly deployTicks: number;
  /** Global tick this hex started at. */
  readonly startTick: number;

  /** The global tick this hex will run next. */
  tick: number;
  phase: Phase = "deploy";
  /** Set when phase is "over": the winning player, or -1 for a draw. */
  winner = -1;
  /** The player who yielded, or -1. */
  yielded = -1;
  /** Tick the battle phase began (-1 until then). */
  battleStartTick = -1;
  /** Players who have said they are done deploying. */
  readonly ready: [boolean, boolean] = [false, true];

  /** Groups each player still has available to place. */
  readonly stock: [Fleet, Fleet];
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
  /** Which placement each ship came from: drones placed together share a group. */
  readonly group = new Int32Array(MAX_SHIPS);
  /** Each ship's global id in the world's ShipRegistry: permanent, unlike its slot here. */
  readonly gid = new Int32Array(MAX_SHIPS);
  private nextGroup = 0;
  /** Goes up whenever deployment removals shift ship indices. */
  rosterVersion = 0;

  /** Each player's target point, if set: idle ships fly there instead of to the center. */
  readonly hasTarget: [boolean, boolean] = [false, false];
  readonly targetX: [number, number] = [0, 0];
  readonly targetY: [number, number] = [0, 0];

  /**
   * Missiles in flight, stored compactly (a detonated missile is replaced by the last one).
   * Position, velocity, aim point, target ship (or -1), owner team, damage, splash radius, ticks left.
   */
  missileCount = 0;
  readonly mx = new Float64Array(MAX_MISSILES);
  readonly my = new Float64Array(MAX_MISSILES);
  readonly mvx = new Float64Array(MAX_MISSILES);
  readonly mvy = new Float64Array(MAX_MISSILES);
  readonly maimX = new Float64Array(MAX_MISSILES);
  readonly maimY = new Float64Array(MAX_MISSILES);
  readonly mtarget = new Int32Array(MAX_MISSILES);
  readonly mteam = new Uint8Array(MAX_MISSILES);
  readonly mdamage = new Float64Array(MAX_MISSILES);
  readonly msplash = new Float64Array(MAX_MISSILES);
  readonly mspeed = new Float64Array(MAX_MISSILES);
  readonly mlife = new Int32Array(MAX_MISSILES);

  /**
   * Events from the last step: laser [shooter, target] pairs, destroyed ship indices, and
   * missile detonations as [x, y, radius, team] quads.
   */
  readonly shots: number[] = [];
  readonly deaths: number[] = [];
  readonly blasts: number[] = [];

  /** Every input applied so far, in order. Setup + this list is a full replay. */
  readonly inputLog: Input[] = [];

  private readonly rng: Rng;
  private readonly grid: SpatialGrid;
  private pending: Input[] = [];

  /**
   * `registry` is the world's ship registry, where this hex's ships get their global ids, and
   * `hexId` is this hex's index in the world. A standalone hex (tests) gets its own registry.
   */
  constructor(
    setup: HexSetup,
    readonly registry = new ShipRegistry(),
    readonly hexId = 0,
  ) {
    this.width = setup.width;
    this.height = setup.height;
    this.deployTicks = setup.deployTicks ?? Infinity;
    this.startTick = setup.startTick ?? 0;
    this.tick = this.startTick;
    this.rng = new Rng(setup.seed);
    this.stock = [parseFleet(setup.playerFleet) ?? emptyFleet(), emptyFleet()];
    this.grid = new SpatialGrid(this.width, this.height, GRID_CELL, MAX_SHIPS);
    this.target.fill(-1);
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
    this.blasts.length = 0;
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

    if (this.phase === "deploy" && (this.tick - this.startTick >= this.deployTicks || this.ready[PLAYER])) {
      this.deployEnemy();
      this.phase = "battle";
      this.battleStartTick = this.tick;
    }

    if (this.phase === "battle") {
      this.grid.build(this.x, this.y, this.alive, this.count);
      for (let i = 0; i < this.count; i++) if (this.alive[i]) this.updateShip(i);
      this.updateMissiles();
      this.checkEnd();
    }

    this.tick++;
  }

  /** Applies one input. Returns whether it changed anything (only those are logged). */
  private apply(input: Input): boolean {
    const p = input.player;
    if (p !== PLAYER && p !== ENEMY) return false;
    switch (input.kind) {
      case "ready":
        if (this.phase !== "deploy" || this.ready[p] || !this.allPlaced(p)) return false;
        this.ready[p] = true;
        return true;
      case "remove":
        return this.phase === "deploy" && this.removeNear(p, input.x, input.y, input.radius);
      case "target":
        if (this.phase !== "battle") return false;
        this.hasTarget[p] = true;
        this.targetX[p] = clamp(input.x, 0, this.width);
        this.targetY[p] = clamp(input.y, 0, this.height);
        return true;
      case "clearTarget":
        if (this.phase !== "battle" || !this.hasTarget[p]) return false;
        this.hasTarget[p] = false;
        return true;
      case "yield":
        if (this.phase !== "battle") return false;
        this.yielded = p;
        this.winner = p === PLAYER ? ENEMY : PLAYER;
        this.phase = "over";
        return true;
      default:
        return this.spawn(p, input.classId, input.x, input.y);
    }
  }

  /** Whether a player has no groups left to place. */
  allPlaced(player: number): boolean {
    const stock = this.stock[player as 0 | 1];
    return SHIP_CLASS_IDS.every((id) => stock[id] === 0);
  }

  /** Places one group for a player if they have stock left. Returns whether it was placed. */
  spawn(player: number, classId: ShipClassId, px: number, py: number): boolean {
    const stock = this.stock[player];
    if (!stock || stock[classId] <= 0 || this.phase === "over") return false;
    const c = CLASS_INDEX[classId];
    const s = CLASS_STATS[c]!;
    if (this.count + s.groupSize > MAX_SHIPS) return false;
    stock[classId]--;
    const group = this.nextGroup++;
    for (let k = 0; k < s.groupSize; k++) {
      const ox = s.groupSize > 1 ? DRONE_OFFSETS[k * 2]! : 0;
      const oy = s.groupSize > 1 ? DRONE_OFFSETS[k * 2 + 1]! : 0;
      this.addShip(player, c, px + ox, py + oy, group);
    }
    return true;
  }

  /**
   * Takes back the player's group with a ship nearest (px, py), if any is within `radius` of
   * its hull. Only valid during deployment: no ship or missile refers to ship indices
   * yet, so the remaining ships are simply shifted down to keep the arrays packed.
   */
  private removeNear(player: number, px: number, py: number, radius: number): boolean {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i] || this.team[i] !== player) continue;
      const dx = this.x[i]! - px, dy = this.y[i]! - py;
      const d = Math.sqrt(dx * dx + dy * dy) - CLASS_STATS[this.cls[i]!]!.radius;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD > radius) return false;
    const group = this.group[best]!;
    this.stock[player as 0 | 1][SHIP_CLASS_IDS[this.cls[best]!]!]++;

    let w = 0;
    for (let r = 0; r < this.count; r++) {
      if (this.group[r] === group && this.team[r] === player) {
        if (this.alive[r]) {
          this.aliveCount[player as 0 | 1]--;
          this.registry.release(this.gid[r]!);
        }
        continue;
      }
      if (w !== r) {
        this.gid[w] = this.gid[r]!;
        if (this.alive[r]) this.registry.move(this.gid[w]!, this.hexId, w);
        this.x[w] = this.x[r]!;
        this.y[w] = this.y[r]!;
        this.vx[w] = this.vx[r]!;
        this.vy[w] = this.vy[r]!;
        this.hx[w] = this.hx[r]!;
        this.hy[w] = this.hy[r]!;
        this.hp[w] = this.hp[r]!;
        this.cooldown[w] = this.cooldown[r]!;
        this.target[w] = this.target[r]!;
        this.retarget[w] = this.retarget[r]!;
        this.team[w] = this.team[r]!;
        this.cls[w] = this.cls[r]!;
        this.alive[w] = this.alive[r]!;
        this.group[w] = this.group[r]!;
      }
      w++;
    }
    for (let k = w; k < this.count; k++) this.alive[k] = 0;
    this.count = w;
    this.rosterVersion++;
    return true;
  }

  private addShip(team: number, c: number, px: number, py: number, group: number): void {
    const i = this.count++;
    const x = clamp(px, 0, this.width);
    const y = clamp(py, 0, this.height);
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = 0;
    this.vy[i] = 0;
    // Face the middle of the map until the ship starts moving.
    const dx = this.width / 2 - x;
    const dy = this.height / 2 - y;
    const d = Math.sqrt(dx * dx + dy * dy);
    this.hx[i] = d > 1e-6 ? dx / d : 1;
    this.hy[i] = d > 1e-6 ? dy / d : 0;
    const s = CLASS_STATS[c]!;
    this.hp[i] = s.health;
    this.cooldown[i] = s.cooldown > 0 ? i % s.cooldown : 0; // stagger first shots
    this.target[i] = -1;
    this.retarget[i] = 0;
    this.team[i] = team;
    this.cls[i] = c;
    this.alive[i] = 1;
    this.group[i] = group;
    this.gid[i] = this.registry.issue(this.hexId, i);
    this.aliveCount[team as 0 | 1]++;
  }

  private deployEnemy(): void {
    const fleet = randomFleet(this.rng);
    this.stock[ENEMY] = fleet;
    for (const p of randomDeployment(this.rng, fleet, this.width, this.height)) {
      this.spawn(ENEMY, p.classId, p.x, p.y);
    }
  }

  private updateShip(i: number): void {
    const s = CLASS_STATS[this.cls[i]!]!;
    const x = this.x, y = this.y;

    // Targeting: keep the current target while it's alive and in sight, and re-search for the
    // nearest visible enemy every few ticks.
    // A ship with nothing in sight also waits for its next search rather than searching every tick.
    let t = this.target[i]!;
    let lost = false;
    if (t >= 0) {
      const ex = x[t]! - x[i]!, ey = y[t]! - y[i]!;
      lost = !this.alive[t] || ex * ex + ey * ey > DETECTION_RANGE_SQ;
    }
    if (lost || --this.retarget[i]! <= 0) {
      t = this.nearestEnemy(i);
      this.target[i] = t;
      this.retarget[i] = RETARGET_TICKS + (i % RETARGET_TICKS);
    }

    if (this.cooldown[i]! > 0) this.cooldown[i]!--;

    let dvx = 0, dvy = 0;
    if (t >= 0) {
      const dx = x[t]! - x[i]!;
      const dy = y[t]! - y[i]!;
      const d = Math.sqrt(dx * dx + dy * dy);
      const ux = d > 1e-9 ? dx / d : 1;
      const uy = d > 1e-9 ? dy / d : 0;

      if (s.attack === RAM) {
        if (d <= s.radius + CLASS_STATS[this.cls[t]!]!.radius + 1) {
          this.damage(t, s.damage);
          this.kill(i);
          return;
        }
        dvx = ux * s.speed;
        dvy = uy * s.speed;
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
          if (s.attack === LASER) {
            this.shots.push(i, t);
            this.damage(t, s.damage);
          } else {
            this.launchMissile(i, t, s, ux, uy);
          }
        }
      }
    } else {
      // Nothing in sight: head for the side's target point, or the map center, and circle it.
      const team = this.team[i] as 0 | 1;
      const gx = this.hasTarget[team] ? this.targetX[team] : this.width / 2;
      const gy = this.hasTarget[team] ? this.targetY[team] : this.height / 2;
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

    // Separation from nearby friendly ships so groups don't collapse into a point.
    const g = this.grid;
    const cx = g.cellX(x[i]!), cy = g.cellY(y[i]!);
    for (let gy = Math.max(0, cy - 1); gy <= Math.min(g.rows - 1, cy + 1); gy++) {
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

    // Steer velocity toward desired velocity, cap speed, move, stay on the map.
    let vx = this.vx[i]! + (dvx - this.vx[i]!) * s.steer;
    let vy = this.vy[i]! + (dvy - this.vy[i]!) * s.steer;
    const sp2 = vx * vx + vy * vy;
    if (sp2 > s.speed * s.speed) {
      const k = s.speed / Math.sqrt(sp2);
      vx *= k;
      vy *= k;
    }
    let nx = x[i]! + vx;
    let ny = y[i]! + vy;
    if (nx < 0 || nx > this.width) {
      nx = clamp(nx, 0, this.width);
      vx = 0;
    }
    if (ny < 0 || ny > this.height) {
      ny = clamp(ny, 0, this.height);
      vy = 0;
    }
    x[i] = nx;
    y[i] = ny;
    this.vx[i] = vx;
    this.vy[i] = vy;
    const sp = Math.sqrt(vx * vx + vy * vy);
    if (sp > 0.05) {
      this.hx[i] = vx / sp;
      this.hy[i] = vy / sp;
    }

  }

  private launchMissile(i: number, t: number, s: ClassStats, ux: number, uy: number): void {
    if (this.missileCount >= MAX_MISSILES) return;
    const m = this.missileCount++;
    this.mx[m] = this.x[i]!;
    this.my[m] = this.y[i]!;
    this.mvx[m] = ux * s.missileSpeed;
    this.mvy[m] = uy * s.missileSpeed;
    this.maimX[m] = this.x[t]!;
    this.maimY[m] = this.y[t]!;
    this.mtarget[m] = t;
    this.mteam[m] = this.team[i]!;
    this.mdamage[m] = s.damage;
    this.msplash[m] = s.splash;
    this.mspeed[m] = s.missileSpeed;
    this.mlife[m] = Math.ceil((s.range * 2) / s.missileSpeed);
  }

  /** Homes each missile on its target (or the spot it died) and detonates on arrival. */
  private updateMissiles(): void {
    let m = 0;
    while (m < this.missileCount) {
      const t = this.mtarget[m]!;
      if (t >= 0 && this.alive[t]) {
        this.maimX[m] = this.x[t]!;
        this.maimY[m] = this.y[t]!;
      } else {
        this.mtarget[m] = -1;
      }
      const dx = this.maimX[m]! - this.mx[m]!;
      const dy = this.maimY[m]! - this.my[m]!;
      const d = Math.sqrt(dx * dx + dy * dy);
      const speed = this.mspeed[m]!;
      const hitDist = speed + (t >= 0 ? CLASS_STATS[this.cls[t]!]!.radius : 0);
      if (d <= hitDist || --this.mlife[m]! <= 0) {
        if (d <= hitDist) this.detonate(this.maimX[m]!, this.maimY[m]!, m);
        this.removeMissile(m);
        continue; // slot m now holds the former last missile
      }
      // Turn smoothly toward the aim point.
      let vx = this.mvx[m]! + ((dx / d) * speed - this.mvx[m]!) * 0.35;
      let vy = this.mvy[m]! + ((dy / d) * speed - this.mvy[m]!) * 0.35;
      const v = Math.sqrt(vx * vx + vy * vy);
      if (v > 1e-9) {
        vx = (vx / v) * speed;
        vy = (vy / v) * speed;
      }
      this.mvx[m] = vx;
      this.mvy[m] = vy;
      this.mx[m]! += vx;
      this.my[m]! += vy;
      m++;
    }
  }

  private detonate(px: number, py: number, m: number): void {
    const r = this.msplash[m]!;
    const team = this.mteam[m]!;
    this.blasts.push(px, py, r, team);
    const g = this.grid;
    const x0 = g.cellX(px - r), x1 = g.cellX(px + r), y0 = g.cellY(py - r), y1 = g.cellY(py + r);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const cell = gy * g.cols + gx;
        for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
          const j = g.items[k]!;
          if (!this.alive[j] || this.team[j] === team) continue;
          const dx = this.x[j]! - px, dy = this.y[j]! - py;
          const reach = r + CLASS_STATS[this.cls[j]!]!.radius;
          if (dx * dx + dy * dy <= reach * reach) this.damage(j, this.mdamage[m]!);
        }
      }
    }
  }

  private removeMissile(m: number): void {
    const last = --this.missileCount;
    if (m === last) return;
    this.mx[m] = this.mx[last]!;
    this.my[m] = this.my[last]!;
    this.mvx[m] = this.mvx[last]!;
    this.mvy[m] = this.mvy[last]!;
    this.maimX[m] = this.maimX[last]!;
    this.maimY[m] = this.maimY[last]!;
    this.mtarget[m] = this.mtarget[last]!;
    this.mteam[m] = this.mteam[last]!;
    this.mdamage[m] = this.mdamage[last]!;
    this.msplash[m] = this.msplash[last]!;
    this.mspeed[m] = this.mspeed[last]!;
    this.mlife[m] = this.mlife[last]!;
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
  h = Math.imul(h ^ b.missileCount, 0x01000193);
  for (let m = 0; m < b.missileCount; m++) {
    const w = new Uint32Array(new Float64Array([b.mx[m]!, b.my[m]!]).buffer);
    for (const v of w) h = Math.imul(h ^ v, 0x01000193);
  }
  for (let i = 0; i < b.count; i++) h = Math.imul(h ^ b.alive[i]!, 0x01000193);
  for (const p of [0, 1] as const) {
    h = Math.imul(h ^ (b.hasTarget[p] ? 1 : 0), 0x01000193);
    const w = new Uint32Array(new Float64Array([b.targetX[p], b.targetY[p]]).buffer);
    for (const v of w) h = Math.imul(h ^ v, 0x01000193);
  }
  h = Math.imul(h ^ (b.yielded + 1), 0x01000193);
  return h >>> 0;
}
