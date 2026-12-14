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
 * Ships are stored struct-of-arrays. Slots are appended and never reused, so a ship's index
 * is a stable id for the renderer. Debris works the same way.
 *
 * Debris: a destroyed ship breaks into a few static pieces, more for bigger hulls. Ships steer
 * around debris ahead of them and away from debris beside them; one that hits a piece anyway
 * destroys it and takes DEBRIS_DAMAGE, which kills small ships (drones, interceptors) but not the
 * rest. Fresh debris is harmless for DEBRIS_ARM_TICKS, so a ship dying inside a tight formation
 * doesn't instantly take its neighbours with it.
 */

export const PLAYER = 0;
export const ENEMY = 1;

export type Phase = "deploy" | "battle" | "over";

export interface BattleSetup {
  seed: number;
  /** Battlefield size in world units. */
  width: number;
  height: number;
  /** Ticks of deployment before the battle starts. */
  deployTicks: number;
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
 * A player is done deploying. Once the human player is ready, the battle starts at that tick
 * instead of waiting out the deployment clock. (The enemy AI is always ready.)
 */
export interface ReadyInput {
  kind: "ready";
  tick: number;
  player: number;
}

export type Input = SpawnInput | ReadyInput;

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
const SEPARATION_GAP = 6;

/** Damage a ship takes when it hits a piece of debris. */
export const DEBRIS_DAMAGE = 16;
/** Ticks before new debris can damage ships: time for nearby ships to move clear. */
export const DEBRIS_ARM_TICKS = TICK_RATE;
/** Debris pieces a ship leaves: 1 + floor(radius / DEBRIS_PER_RADIUS). */
const DEBRIS_PER_RADIUS = 4;
/** Ships look this many ticks of travel ahead for debris to steer around. */
const AVOID_LOOKAHEAD_TICKS = 45;
/** Extra clearance ships try to keep from debris, world units. */
const AVOID_MARGIN = 8;
/** How hard ships swerve around debris ahead, and brake for it, relative to their top speed. */
const AVOID_SWERVE = 2.5;
const AVOID_BRAKE = 0.8;
const AVOID_AGILITY = 3;
/** Largest debris radius, so collision queries know how far to look. */
const MAX_DEBRIS_RADIUS = Math.max(...SHIP_CLASS_IDS.map((id) => SHIP_CLASSES[id].radius)) * 0.75;
const GRID_CELL = 48;
/** Grid rings searched for a nearby enemy before falling back to scanning every ship. */
const NEAR_RINGS = 4;

export class Battle {
  readonly width: number;
  readonly height: number;
  readonly deployTicks: number;

  tick = 0;
  phase: Phase = "deploy";
  /** Set when phase is "over": the winning player, or -1 for a draw. */
  winner = -1;
  /** Tick the battle phase began: deployTicks, or earlier if the player readied up. */
  battleStartTick: number;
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
  /** Debris events from the last step: indices of pieces created, and of pieces destroyed. */
  readonly debrisAdded: number[] = [];
  readonly debrisRemoved: number[] = [];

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
    this.deployTicks = setup.deployTicks;
    this.battleStartTick = setup.deployTicks;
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
    if (this.phase === "over") return;

    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      if (input.kind === "ready") {
        if (this.phase === "deploy" && !this.ready[input.player as 0 | 1]) {
          this.ready[input.player as 0 | 1] = true;
          this.inputLog.push(input);
        }
      } else if (this.spawn(input.player, input.classId, input.x, input.y)) {
        this.inputLog.push(input);
      }
    }

    if (this.phase === "deploy" && (this.tick >= this.deployTicks || this.ready[PLAYER])) {
      this.deployEnemy();
      this.phase = "battle";
      this.battleStartTick = this.tick;
    }

    if (this.phase === "battle") {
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

  /** Places one group for a player if they have stock left. Returns whether it was placed. */
  spawn(player: number, classId: ShipClassId, px: number, py: number): boolean {
    const stock = this.stock[player];
    if (!stock || stock[classId] <= 0 || this.phase === "over") return false;
    const c = CLASS_INDEX[classId];
    const s = CLASS_STATS[c]!;
    if (this.count + s.groupSize > MAX_SHIPS) return false;
    stock[classId]--;
    for (let k = 0; k < s.groupSize; k++) {
      const ox = s.groupSize > 1 ? DRONE_OFFSETS[k * 2]! : 0;
      const oy = s.groupSize > 1 ? DRONE_OFFSETS[k * 2 + 1]! : 0;
      this.addShip(player, c, px + ox, py + oy);
    }
    return true;
  }

  private addShip(team: number, c: number, px: number, py: number): void {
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

    // Targeting: keep the current target, re-search for the nearest enemy every few ticks.
    let t = this.target[i]!;
    if (t < 0 || !this.alive[t] || --this.retarget[i]! <= 0) {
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
    }

    // Steer around debris ahead.
    // (Applied after steering, with extra agility: see below.)
    const avoid = this.avoidDebris(i, s, dvx, dvy);
    const avoidX = avoid[0]!, avoidY = avoid[1]!;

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

  /** Ship i hits any debris it overlaps: the piece is destroyed and the ship damaged. */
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
          const rx = this.dx[d]! - px, ry = this.dy[d]! - py;
          const hit = s.radius + this.dr[d]!;
          if (rx * rx + ry * ry >= hit * hit) continue;
          this.dalive[d] = 0;
          this.debrisRemoved.push(d);
          this.damage(i, DEBRIS_DAMAGE);
          if (!this.alive[i]) return;
        }
      }
    }
  }

  /** Adds one piece of debris. Public for tests; normally only destroyed ships create it. */
  addDebris(px: number, py: number, r: number): void {
    if (this.debrisCount >= MAX_DEBRIS) return;
    const d = this.debrisCount++;
    this.dx[d] = clamp(px, 0, this.width);
    this.dy[d] = clamp(py, 0, this.height);
    this.dr[d] = r;
    this.dalive[d] = 1;
    this.darmed[d] = this.tick + DEBRIS_ARM_TICKS;
    this.debrisAdded.push(d);
    this.debrisDirty = true;
  }

  /** Breaks a destroyed ship into debris scattered around where it was. */
  private shatter(i: number): void {
    const radius = CLASS_STATS[this.cls[i]!]!.radius;
    const pieces = 1 + Math.floor(radius / DEBRIS_PER_RADIUS);
    // Together the pieces cover about half the hull's area.
    const size = radius * Math.sqrt(0.5 / pieces);
    for (let k = 0; k < pieces; k++) {
      // Uniform point in the unit disk by rejection (no trig, so it's deterministic everywhere).
      let ox = 0, oy = 0;
      for (let tries = 0; tries < 8; tries++) {
        const ax = this.rng.range(-1, 1), ay = this.rng.range(-1, 1);
        if (ax * ax + ay * ay <= 1) {
          ox = ax;
          oy = ay;
          break;
        }
      }
      const spread = radius * 1.2;
      this.addDebris(this.x[i]! + ox * spread, this.y[i]! + oy * spread, size * this.rng.range(0.75, 1.25));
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
   * Nearest living enemy of ship i, or -1. Searches a few grid rings around the ship; if that
   * can't prove the nearest, scans every ship (cheap compared to sweeping a huge empty grid).
   */
  nearestEnemy(i: number): number {
    const g = this.grid;
    const px = this.x[i]!, py = this.y[i]!;
    const team = this.team[i];
    const cx = g.cellX(px), cy = g.cellY(py);
    let best = -1;
    let bestD2 = Infinity;

    const scan = (gx: number, gy: number) => {
      if (gx < 0 || gy < 0 || gx >= g.cols || gy >= g.rows) return;
      const cell = gy * g.cols + gx;
      for (let k = g.cellStart[cell]!; k < g.cellStart[cell + 1]!; k++) {
        const j = g.items[k]!;
        if (!this.alive[j] || this.team[j] === team) continue;
        const dx = this.x[j]! - px, dy = this.y[j]! - py;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2 || (d2 === bestD2 && j < best)) {
          bestD2 = d2;
          best = j;
        }
      }
    };

    for (let r = 0; r <= NEAR_RINGS; r++) {
      if (r === 0) scan(cx, cy);
      else {
        for (let gx = cx - r; gx <= cx + r; gx++) {
          scan(gx, cy - r);
          scan(gx, cy + r);
        }
        for (let gy = cy - r + 1; gy <= cy + r - 1; gy++) {
          scan(cx - r, gy);
          scan(cx + r, gy);
        }
      }
      // Every cell beyond ring r is at least r * cellSize away from the query point.
      const reach = r * g.cellSize;
      if (best >= 0 && bestD2 <= reach * reach) return best;
    }

    best = -1;
    bestD2 = Infinity;
    for (let j = 0; j < this.count; j++) {
      if (!this.alive[j] || this.team[j] === team) continue;
      const dx = this.x[j]! - px, dy = this.y[j]! - py;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = j;
      }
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
  h = Math.imul(h ^ b.debrisCount, 0x01000193);
  for (let d = 0; d < b.debrisCount; d++) {
    const w = new Uint32Array(new Float64Array([b.dx[d]!, b.dy[d]!, b.dr[d]!]).buffer);
    for (const v of w) h = Math.imul(h ^ v, 0x01000193);
    h = Math.imul(h ^ b.dalive[d]!, 0x01000193);
    h = Math.imul(h ^ b.darmed[d]!, 0x01000193);
  }
  return h >>> 0;
}
