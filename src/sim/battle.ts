import { randomDeployment, randomFleet } from "./ai";
import { MAX_DEBRIS, MAX_MISSILES, MAX_SHIPS, TICK_RATE } from "./constants";
import { emptyFleet, parseFleet, type Fleet } from "./fleet";
import { SpatialGrid } from "./grid";
import { Rng } from "./rng";
import { SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClassId } from "./shipClasses";

/**
 * The battle simulation. Deterministic: given the same setup and the same inputs at the same
 * ticks, every run produces bit-identical state. Only +, -, *, /, sqrt and floor are used on
 * floats; all randomness comes from the seeded Rng.
 *
 * Ships are stored struct-of-arrays. Once the battle starts, slots are appended and never
 * reused, so a ship's index is a stable id for the renderer. During deployment a removed group
 * is compacted out (nothing refers to ship indices yet) and `rosterVersion` goes up, so the
 * renderer knows indices moved. Debris slots are never reused.
 *
 * Movement: each ship only sees enemies within DETECTION_RANGE. It attacks the nearest one it
 * sees; with none in sight it flies to its side's target point, or else to the map center, and
 * circles it there.
 *
 * Debris: a destroyed big ship (more than CHUNK_MIN_COST points) leaves a single static chunk
 * sized by its point cost, which lasts CHUNK_LIFE_TICKS; small ships leave nothing. Ships steer
 * around debris ahead of them and away from debris beside them. A big ship that hits a chunk
 * anyway smashes it and takes DEBRIS_DAMAGE; a small one can't break it: it takes the damage
 * (fatal for drones and interceptors) and is shoved back out. Fresh debris is harmless for
 * DEBRIS_ARM_TICKS, so a ship dying inside a tight formation doesn't instantly take its
 * neighbours with it. Debris blocks fire: a ship only shoots
 * when the line to its target is clear, and sidesteps to find a clear line; missiles that run
 * into debris blow up on it.
 */

export const PLAYER = 0;
export const ENEMY = 1;

export type Phase = "deploy" | "battle" | "over";

export interface BattleSetup {
  seed: number;
  /** Battlefield size in world units. */
  width: number;
  height: number;
  /**
   * Ticks of deployment before the battle starts on its own. Leave it out to wait for the
   * player's ready input, however long that takes.
   */
  deployTicks?: number;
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

/** Ships costing more than this many points are "big": they leave a chunk when destroyed and can smash chunks. */
export const CHUNK_MIN_COST = 4;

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
  /** Big ships leave a chunk when destroyed and smash chunks they hit; small ones do neither. */
  big: boolean;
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
    big: c.cost > CHUNK_MIN_COST,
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

/** Damage a ship takes when it hits a piece of debris. */
export const DEBRIS_DAMAGE = 16;
/** Ticks before new debris can damage ships: time for nearby ships to move clear. */
export const DEBRIS_ARM_TICKS = TICK_RATE;
/** Chunk radius per point of the destroyed ship's cost, world units. */
export const CHUNK_RADIUS_PER_POINT = 2.25;
/** Ticks a chunk lasts before it drifts apart and disappears. */
export const CHUNK_LIFE_TICKS = 10 * TICK_RATE;
/** Ships look this many ticks of travel ahead for debris to steer around. */
const AVOID_LOOKAHEAD_TICKS = 45;
/** Extra clearance ships try to keep from debris, world units. */
const AVOID_MARGIN = 8;
/** How hard ships swerve around debris ahead, and brake for it, relative to their top speed. */
const AVOID_SWERVE = 2.5;
const AVOID_BRAKE = 0.8;
const AVOID_AGILITY = 3;
/** A ship slower than this fraction of its top speed while it wants to move is held up... */
const STUCK_SPEED_SQ = 0.15 * 0.15;
/** ...and after this many ticks of that, it ignores debris entirely. */
const STUCK_TICKS = 2 * TICK_RATE;
/** Largest debris radius, so collision queries know how far to look. */
const MAX_DEBRIS_RADIUS = Math.max(...SHIP_CLASS_IDS.map((id) => SHIP_CLASSES[id].cost * CHUNK_RADIUS_PER_POINT));
const GRID_CELL = 48;

export class Battle {
  readonly width: number;
  readonly height: number;
  /** Ticks until the battle starts on its own, or Infinity to wait for the player. */
  readonly deployTicks: number;

  tick = 0;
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
  /** Ticks a ship has been held nearly still by debris while trying to move (see STUCK_TICKS). */
  readonly blocked = new Int32Array(MAX_SHIPS);
  /**
   * Debris was in the way of the last shot a ship tried: which way to sidestep to get a clear
   * line (+1 or -1, relative to the line to the target), or 0 when the line was clear.
   */
  readonly sidestep = new Int8Array(MAX_SHIPS);
  readonly team = new Uint8Array(MAX_SHIPS);
  /** Index into SHIP_CLASS_IDS. */
  readonly cls = new Uint8Array(MAX_SHIPS);
  readonly alive = new Uint8Array(MAX_SHIPS);
  /** Which placement each ship came from: drones placed together share a group. */
  readonly group = new Int32Array(MAX_SHIPS);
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

  /** Debris pieces: position, collision radius, and whether it's still there. */
  debrisCount = 0;
  readonly dx = new Float64Array(MAX_DEBRIS);
  readonly dy = new Float64Array(MAX_DEBRIS);
  readonly dr = new Float64Array(MAX_DEBRIS);
  readonly dalive = new Uint8Array(MAX_DEBRIS);
  /** Tick from which each piece can damage ships. */
  readonly darmed = new Int32Array(MAX_DEBRIS);
  /** Tick at which each piece disappears. */
  readonly dexpire = new Int32Array(MAX_DEBRIS);
  /** Every piece before this one is gone. */
  private debrisLiveFrom = 0;
  /** Debris events from the last step: pieces created, destroyed by a ship, and expired. */
  readonly debrisAdded: number[] = [];
  readonly debrisRemoved: number[] = [];
  readonly debrisExpired: number[] = [];

  /** Every input applied so far, in order. Setup + this list is a full replay. */
  readonly inputLog: Input[] = [];

  private readonly rng: Rng;
  private readonly grid: SpatialGrid;
  private readonly debrisGrid: SpatialGrid;
  /** Debris was added since the debris grid was last built. (Removals just clear dalive.) */
  private debrisDirty = false;
  private pending: Input[] = [];

  constructor(setup: BattleSetup) {
    this.width = setup.width;
    this.height = setup.height;
    this.deployTicks = setup.deployTicks ?? Infinity;
    this.rng = new Rng(setup.seed);
    this.stock = [parseFleet(setup.playerFleet) ?? emptyFleet(), emptyFleet()];
    this.grid = new SpatialGrid(this.width, this.height, GRID_CELL, MAX_SHIPS);
    this.debrisGrid = new SpatialGrid(this.width, this.height, GRID_CELL, MAX_DEBRIS);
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
    this.debrisAdded.length = 0;
    this.debrisRemoved.length = 0;
    this.debrisExpired.length = 0;
    if (this.phase === "over") return;

    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      if (this.apply(input)) this.inputLog.push(input);
      // A yield ends the battle on the spot: nothing else happens this tick.
      if (this.yielded >= 0) {
        this.tick++;
        return;
      }
    }

    if (this.phase === "deploy" && (this.tick >= this.deployTicks || this.ready[PLAYER])) {
      this.deployEnemy();
      this.phase = "battle";
      this.battleStartTick = this.tick;
    }

    if (this.phase === "battle") {
      this.expireDebris();
      this.grid.build(this.x, this.y, this.alive, this.count);
      if (this.debrisDirty) {
        this.debrisGrid.build(this.dx, this.dy, this.dalive, this.debrisCount);
        this.debrisDirty = false;
      }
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
   * its hull. Only valid during deployment: no ship, missile or debris refers to ship indices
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
        if (this.alive[r]) this.aliveCount[player as 0 | 1]--;
        continue;
      }
      if (w !== r) {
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
        this.blocked[w] = this.blocked[r]!;
        this.sidestep[w] = this.sidestep[r]!;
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
    this.blocked[i] = 0;
    this.sidestep[i] = 0;
    this.team[i] = team;
    this.cls[i] = c;
    this.alive[i] = 1;
    this.group[i] = group;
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
      if (t !== this.target[i]) this.sidestep[i] = 0;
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
        const inRange = d * d <= s.rangeSq;
        if (!inRange) this.sidestep[i] = 0;
        const step = this.sidestep[i]!;
        if (step !== 0) {
          // Debris blocks the shot: slide sideways (and a little closer) to open a clear line.
          dvx = (-uy * step + ux * 0.25) * s.speed;
          dvy = (ux * step + uy * 0.25) * s.speed;
        } else if (d > s.range * 0.85) {
          dvx = ux * s.speed;
          dvy = uy * s.speed;
        } else {
          // In range: circle the target, drifting toward ~60% of max range.
          const side = i & 1 ? 1 : -1;
          const radial = (d - s.range * 0.6) / s.range;
          dvx = (-uy * side * 0.6 + ux * radial) * s.speed;
          dvy = (ux * side * 0.6 + uy * radial) * s.speed;
        }
        if (this.cooldown[i] === 0 && inRange) {
          // Checked only when ready to fire, so the cost scales with shots, not ships.
          const blocker = this.shotBlocker(x[i]!, y[i]!, x[t]!, y[t]!);
          if (blocker < 0) {
            this.sidestep[i] = 0;
            this.cooldown[i] = s.cooldown;
            if (s.attack === LASER) {
              this.shots.push(i, t);
              this.damage(t, s.damage);
            } else {
              this.launchMissile(i, t, s, ux, uy);
            }
          } else {
            // Sidestep away from the side of the line the blocking piece is on.
            const lateral = (this.dx[blocker]! - x[i]!) * -uy + (this.dy[blocker]! - y[i]!) * ux;
            this.sidestep[i] = lateral > 0 ? -1 : lateral < 0 ? 1 : i & 1 ? 1 : -1;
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

    // Steer around debris ahead.
    // (Applied after steering, with extra agility: see below.)
    const avoid = this.avoidDebris(i, s, dvx, dvy);
    // A ship boxed in by debris would otherwise sit still forever: the longer it's held up, the
    // less it cares, until it ploughs through (taking the damage).
    const want2 = dvx * dvx + dvy * dvy;
    const has2 = this.vx[i]! * this.vx[i]! + this.vy[i]! * this.vy[i]!;
    // Only big ships plough through: a small one can't break a chunk, so it keeps steering round.
    const held = s.big && (avoid[0] !== 0 || avoid[1] !== 0) && want2 > s.speed * s.speed * 0.25 && has2 < s.speed * s.speed * STUCK_SPEED_SQ;
    const b = held ? Math.min(STUCK_TICKS, this.blocked[i]! + 1) : Math.max(0, this.blocked[i]! - 2);
    this.blocked[i] = b;
    const patience = 1 - b / STUCK_TICKS;
    const avoidX = avoid[0]! * patience, avoidY = avoid[1]! * patience;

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
    // Debris avoidance acts AVOID_AGILITY times faster than normal turning (dodging thrusters):
    // at normal agility, slow hulls react too late to miss debris in a busy fight.
    const dodge = Math.min(1, s.steer * AVOID_AGILITY);
    let vx = this.vx[i]! + (dvx - this.vx[i]!) * s.steer + avoidX * dodge;
    let vy = this.vy[i]! + (dvy - this.vy[i]!) * s.steer + avoidY * dodge;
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

    this.collideDebris(i, s);
  }

  private readonly avoidOut = new Float64Array(2);

  /**
   * Velocity nudge that steers ship i around debris along its desired path (dvx, dvy): every
   * piece within the lookahead that the ship would pass too close to pushes it sideways, harder
   * the nearer and more head-on it is.
   */
  private avoidDebris(i: number, s: ClassStats, dvx: number, dvy: number): Float64Array {
    const out = this.avoidOut;
    out[0] = 0;
    out[1] = 0;
    if (this.debrisCount === 0) return out;
    const want = Math.sqrt(dvx * dvx + dvy * dvy);
    // With nowhere to go, look along the heading (only nearby debris will matter).
    const fx = want > 1e-9 ? dvx / want : this.hx[i]!, fy = want > 1e-9 ? dvy / want : this.hy[i]!;
    const px = this.x[i]!, py = this.y[i]!;
    const look = s.radius + s.speed * AVOID_LOOKAHEAD_TICKS;
    const reach = s.radius + MAX_DEBRIS_RADIUS + AVOID_MARGIN;
    const ex = px + fx * look, ey = py + fy * look;
    const g = this.debrisGrid;
    const gx0 = g.cellX(Math.min(px, ex) - reach), gx1 = g.cellX(Math.max(px, ex) + reach);
    const gy0 = g.cellY(Math.min(py, ey) - reach), gy1 = g.cellY(Math.max(py, ey) + reach);

    let push = 0;
    let threat = 0;
    let awayX = 0, awayY = 0;
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = gy * g.cols + gx;
        for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
          const d = g.items[k]!;
          if (!this.dalive[d]) continue;
          const rx = this.dx[d]! - px, ry = this.dy[d]! - py;
          const clear = s.radius + this.dr[d]! + AVOID_MARGIN;
          // Too close in any direction: back away from it.
          const d2 = rx * rx + ry * ry;
          if (d2 < clear * clear && d2 > 1e-12) {
            const dist = Math.sqrt(d2);
            const k = (1 - dist / clear) * 2;
            awayX -= (rx / dist) * k;
            awayY -= (ry / dist) * k;
          }
          const along = rx * fx + ry * fy;
          if (along <= 0 || along > look) continue;
          const lateral = ry * fx - rx * fy; // signed distance to the right of the path
          const off = lateral < 0 ? -lateral : lateral;
          if (off >= clear) continue;
          const side = lateral > 0 ? -1 : lateral < 0 ? 1 : i & 1 ? 1 : -1; // turn away from it
          const w = (1 - along / look) * (1 - off / clear);
          push += side * w;
          if (w > threat) threat = w;
        }
      }
    }
    // Swerve sideways (to the right of the path is (-fy, fx)) and brake in proportion to how
    // close and head-on the worst piece is, so sluggish ships get time to turn.
    const k = (push > 1 ? 1 : push < -1 ? -1 : push) * s.speed * AVOID_SWERVE;
    const brake = threat * want * AVOID_BRAKE;
    out[0] = -fy * k - fx * brake + awayX * s.speed;
    out[1] = fx * k - fy * brake + awayY * s.speed;
    return out;
  }

  /**
   * Ship i hits any armed debris it overlaps and takes damage. A big ship smashes the piece; a
   * small one is pushed back out to its surface and loses its speed into it.
   */
  private collideDebris(i: number, s: ClassStats): void {
    if (this.debrisCount === 0) return;
    const g = this.debrisGrid;
    const px = this.x[i]!, py = this.y[i]!;
    const reach = s.radius + MAX_DEBRIS_RADIUS;
    for (let gy = g.cellY(py - reach); gy <= g.cellY(py + reach); gy++) {
      for (let gx = g.cellX(px - reach); gx <= g.cellX(px + reach); gx++) {
        const cell = gy * g.cols + gx;
        for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
          const d = g.items[k]!;
          if (!this.dalive[d] || this.tick < this.darmed[d]!) continue;
          const rx = this.dx[d]! - this.x[i]!, ry = this.dy[d]! - this.y[i]!;
          const hit = s.radius + this.dr[d]!;
          const d2 = rx * rx + ry * ry;
          if (d2 >= hit * hit) continue;
          if (s.big) {
            this.dalive[d] = 0;
            this.debrisRemoved.push(d);
          } else {
            // Bounce off: back out along the line from the chunk's center.
            const dist = Math.sqrt(d2);
            const nx = dist > 1e-9 ? -rx / dist : -this.hx[i]!, ny = dist > 1e-9 ? -ry / dist : -this.hy[i]!;
            this.x[i] = clamp(this.dx[d]! + nx * hit, 0, this.width);
            this.y[i] = clamp(this.dy[d]! + ny * hit, 0, this.height);
            const inward = this.vx[i]! * nx + this.vy[i]! * ny;
            if (inward < 0) {
              this.vx[i]! -= nx * inward;
              this.vy[i]! -= ny * inward;
            }
          }
          this.damage(i, DEBRIS_DAMAGE);
          if (!this.alive[i]) return;
        }
      }
    }
  }

  /**
   * The first live debris piece (by index) that the segment from (ax, ay) to (bx, by) passes
   * through, or -1 if the line is clear.
   */
  shotBlocker(ax: number, ay: number, bx: number, by: number): number {
    if (this.debrisCount === 0) return -1;
    const g = this.debrisGrid;
    const ex = bx - ax, ey = by - ay;
    const len2 = ex * ex + ey * ey;
    const reach = MAX_DEBRIS_RADIUS;
    let best = -1;
    for (let gy = g.cellY(Math.min(ay, by) - reach); gy <= g.cellY(Math.max(ay, by) + reach); gy++) {
      for (let gx = g.cellX(Math.min(ax, bx) - reach); gx <= g.cellX(Math.max(ax, bx) + reach); gx++) {
        const cell = gy * g.cols + gx;
        for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
          const d = g.items[k]!;
          if (!this.dalive[d] || (best >= 0 && d >= best)) continue;
          // Distance from the piece's center to the nearest point of the segment.
          const px = this.dx[d]! - ax, py = this.dy[d]! - ay;
          let u = len2 > 1e-12 ? (px * ex + py * ey) / len2 : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const qx = px - ex * u, qy = py - ey * u;
          const r = this.dr[d]!;
          if (qx * qx + qy * qy < r * r) best = d;
        }
      }
    }
    return best;
  }

  /** Index of a live debris piece that point (px, py) is inside, or -1. */
  private debrisAt(px: number, py: number): number {
    const g = this.debrisGrid;
    const reach = MAX_DEBRIS_RADIUS;
    for (let gy = g.cellY(py - reach); gy <= g.cellY(py + reach); gy++) {
      for (let gx = g.cellX(px - reach); gx <= g.cellX(px + reach); gx++) {
        const cell = gy * g.cols + gx;
        for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
          const d = g.items[k]!;
          if (!this.dalive[d]) continue;
          const rx = this.dx[d]! - px, ry = this.dy[d]! - py;
          if (rx * rx + ry * ry < this.dr[d]! * this.dr[d]!) return d;
        }
      }
    }
    return -1;
  }

  /**
   * Removes debris that has reached the end of its life. Pieces are created in order and live
   * at most CHUNK_LIFE_TICKS, so only those from the first live one onward need checking.
   */
  private expireDebris(): void {
    for (let d = this.debrisLiveFrom; d < this.debrisCount; d++) {
      if (!this.dalive[d] || this.dexpire[d]! > this.tick) continue;
      this.dalive[d] = 0;
      this.debrisExpired.push(d);
    }
    while (this.debrisLiveFrom < this.debrisCount && !this.dalive[this.debrisLiveFrom]) this.debrisLiveFrom++;
  }

  /** Adds one piece of debris. Public for tests; normally only destroyed ships create it. */
  addDebris(px: number, py: number, r: number, life = CHUNK_LIFE_TICKS): void {
    if (this.debrisCount >= MAX_DEBRIS) return;
    const d = this.debrisCount++;
    this.dx[d] = clamp(px, 0, this.width);
    this.dy[d] = clamp(py, 0, this.height);
    this.dr[d] = r;
    this.dalive[d] = 1;
    this.darmed[d] = this.tick + DEBRIS_ARM_TICKS;
    this.dexpire[d] = this.tick + life;
    this.debrisAdded.push(d);
    this.debrisDirty = true;
  }

  /** Leaves a chunk sized by its cost where a destroyed big ship was. Small ships leave nothing. */
  private shatter(i: number): void {
    const s = CLASS_STATS[this.cls[i]!]!;
    if (!s.big) return;
    const cost = SHIP_CLASSES[SHIP_CLASS_IDS[this.cls[i]!]!].cost;
    this.addDebris(this.x[i]!, this.y[i]!, cost * CHUNK_RADIUS_PER_POINT);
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
      // Ran into debris: it blows up there.
      if (this.debrisCount > 0 && this.debrisAt(this.mx[m]!, this.my[m]!) >= 0) {
        this.detonate(this.mx[m]!, this.my[m]!, m);
        this.removeMissile(m);
        continue;
      }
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
    this.shatter(i);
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
export function stateHash(b: Battle): number {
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
  h = Math.imul(h ^ b.debrisCount, 0x01000193);
  for (let d = 0; d < b.debrisCount; d++) {
    const w = new Uint32Array(new Float64Array([b.dx[d]!, b.dy[d]!, b.dr[d]!]).buffer);
    for (const v of w) h = Math.imul(h ^ v, 0x01000193);
    h = Math.imul(h ^ b.dalive[d]!, 0x01000193);
    h = Math.imul(h ^ b.darmed[d]!, 0x01000193);
    h = Math.imul(h ^ b.dexpire[d]!, 0x01000193);
  }
  return h >>> 0;
}
