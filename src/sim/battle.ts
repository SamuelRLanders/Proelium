import { randomDeployment, randomFleet } from "./ai";
import { MAX_SHIPS, TICK_RATE } from "./constants";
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
 * is a stable id for the renderer.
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
  tick: number;
  player: number;
  classId: ShipClassId;
  x: number;
  y: number;
}

/** Per-class constants converted to per-tick units. */
interface ClassStats {
  radius: number;
  health: number;
  speed: number;
  steer: number;
  ram: boolean;
  damage: number;
  range: number;
  rangeSq: number;
  cooldown: number;
  groupSize: number;
}

const CLASS_STATS: ClassStats[] = SHIP_CLASS_IDS.map((id) => {
  const c = SHIP_CLASSES[id];
  const a = c.attack;
  const range = a.kind === "laser" ? a.range : 0;
  return {
    radius: c.radius,
    health: c.health,
    speed: c.speed / TICK_RATE,
    steer: Math.min(1, c.agility / TICK_RATE),
    ram: a.kind === "ram",
    damage: a.damage,
    range,
    rangeSq: range * range,
    cooldown: a.kind === "laser" ? Math.max(1, Math.round(a.cooldown * TICK_RATE)) : 0,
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
const GRID_CELL = 48;

export class Battle {
  readonly width: number;
  readonly height: number;
  readonly deployTicks: number;

  tick = 0;
  phase: Phase = "deploy";
  /** Set when phase is "over": the winning player, or -1 for a draw. */
  winner = -1;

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

  /** Events from the last step: [shooter, target] pairs, and destroyed ship indices. */
  readonly shots: number[] = [];
  readonly deaths: number[] = [];

  /** Every input applied so far, in order. Setup + this list is a full replay. */
  readonly inputLog: SpawnInput[] = [];

  private readonly rng: Rng;
  private readonly grid: SpatialGrid;
  private pending: SpawnInput[] = [];

  constructor(setup: BattleSetup) {
    this.width = setup.width;
    this.height = setup.height;
    this.deployTicks = setup.deployTicks;
    this.rng = new Rng(setup.seed);
    this.stock = [parseFleet(setup.playerFleet) ?? emptyFleet(), emptyFleet()];
    this.grid = new SpatialGrid(this.width, this.height, GRID_CELL, MAX_SHIPS);
    this.target.fill(-1);
  }

  /** Schedules an input. Inputs for the same tick apply in the order they were queued. */
  queue(input: SpawnInput): void {
    if (input.tick < this.tick) throw new Error(`input for past tick ${input.tick} (now ${this.tick})`);
    let i = this.pending.length;
    while (i > 0 && this.pending[i - 1]!.tick > input.tick) i--;
    this.pending.splice(i, 0, input);
  }

  step(): void {
    this.shots.length = 0;
    this.deaths.length = 0;
    if (this.phase === "over") return;

    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      if (this.spawn(input.player, input.classId, input.x, input.y)) this.inputLog.push(input);
    }

    if (this.phase === "deploy" && this.tick >= this.deployTicks) {
      this.deployEnemy();
      this.phase = "battle";
    }

    if (this.phase === "battle") {
      this.grid.build(this.x, this.y, this.alive, this.count);
      for (let i = 0; i < this.count; i++) if (this.alive[i]) this.updateShip(i);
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

      if (s.ram) {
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
          this.shots.push(i, t);
          this.damage(t, s.damage);
        }
      }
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

  /** Nearest living enemy of ship i, or -1. Expanding ring search over the grid. */
  nearestEnemy(i: number): number {
    const g = this.grid;
    const px = this.x[i]!, py = this.y[i]!;
    const team = this.team[i];
    const cx = g.cellX(px), cy = g.cellY(py);
    let best = -1;
    let bestD2 = Infinity;
    const maxRing = Math.max(g.cols, g.rows);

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

    for (let r = 0; r <= maxRing; r++) {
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
      if (best >= 0 && bestD2 <= reach * reach) break;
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
  for (let i = 0; i < b.count; i++) h = Math.imul(h ^ b.alive[i]!, 0x01000193);
  return h >>> 0;
}
