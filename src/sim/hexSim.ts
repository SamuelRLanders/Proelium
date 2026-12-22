import { confinePoint, EDGE_NORMALS, inArena, makeArena, spiral, type Arena } from "./arena";
import { MATERIAL_COUNT, METALS, ORGANICS, PLANET, RADIOACTIVES, STAR, VOLATILES, type Body } from "./bodies";
import { MAX_SHIPS, TICK_RATE } from "./constants";
import type { Fleet } from "./fleet";
import { SpatialGrid } from "./grid";
import {
  ACTIONS, CLASS_DEFAULT_PROGRAMS, compileProgram, CONDITIONS, DEFAULT_PROGRAM, parsePrograms, type CompiledProgram, type Programs,
} from "./programs";
import { ShipRegistry } from "./registry";
import { Rng } from "./rng";
import { FLEET_CLASS_IDS, SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClassId } from "./shipClasses";

/**
 * The simulation of one hex: an independent arena (a hexagon, see arena.ts) with its own ships,
 * spatial grid and local coordinates. Hexes never interact directly; the world sim (world.ts)
 * owns them, steps each one on the shared global tick, and carries ships across edges: a ship
 * that reaches the edge it was sent to (or the flagship, steered into an edge) leaves the hex and
 * shows up in `departures`, and the world hands it to the neighbour's `arrive`.
 *
 * A battle is simply both sides having ships here. Nothing ends when one side is gone: the hex
 * keeps running as long as the world keeps it.
 *
 * Deterministic: given the same setup, the same inputs at the same ticks and the same arrivals,
 * every run produces bit-identical state. Only +, -, *, /, sqrt and floor are used on floats;
 * all randomness comes from the seeded Rng.
 *
 * Ships are stored struct-of-arrays. The slot of a ship that dies or leaves is reused by the next
 * ship to arrive, so a slot is only a ship's place here; across hexes and over time ships are
 * known by global id (`gid`).
 *
 * Movement: each ship only sees enemies within DETECTION_RANGE, and acts on its class's program
 * (programs.ts). The default: attack the enemy it sees (the one its player marked, if in sight,
 * else the nearest); with none in sight fly to its side's waypoint, or else to the map center,
 * and circle it there. A ship sent to an edge flies there instead, firing at whatever comes in
 * range. A flagship is flown by its player (steer inputs): it goes where it's steered, or holds
 * still, and only picks its own targets to fire at.
 */

export const PLAYER = 0;
export const ENEMY = 1;

export interface HexSetup {
  seed: number;
  /** Arena size: centre to vertex, world units. */
  radius: number;
  /** Global tick the hex starts at, so a hex created mid-game runs on the shared clock. Default 0. */
  startTick?: number;
  /** Ships placed at the start (see `fleetFormation`). */
  ships?: ShipPlacement[];
  /** Behavior programs for some ship classes; the rest run DEFAULT_PROGRAM. */
  programs?: Programs;
  /** The stars and planets here (shared with the world, which keeps them between visits). */
  bodies?: Body[];
}

export interface ShipPlacement {
  team: number;
  classId: ShipClassId;
  x: number;
  y: number;
}

/** A ship on its way out of a hex, with everything it takes along to the next one. */
export interface ShipState {
  gid: number;
  team: number;
  /** Index into SHIP_CLASS_IDS. */
  cls: number;
  /** Where it left, in the old hex's coordinates. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  hx: number;
  hy: number;
  hp: number;
  cooldown: number;
  /** Solar energy it carries (depots). */
  energy: number;
  charge: number;
  /** It was on its way to recharge (see the lowCharge condition). */
  recharging: boolean;
  /** Material depots: the raw mix it holds (per material), the body it came from (-1: none), and refined stock. */
  raw: number[];
  rawSource: number;
  stock: number[];
  /** The edge it left through (index into EDGE_NORMALS). */
  edge: number;
  /** It was its side's flagship. */
  flagship: boolean;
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
 * Marks an enemy ship, named by its global id: every one of the player's ships that sees it
 * attacks it ahead of anything else. The mark lasts until it's cleared or the ship is gone.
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

/** Sets the material the player's refineries in this hex turn raw mixes into (an index into MATERIALS). */
export interface RefineInput {
  kind: "refine";
  tick: number;
  player: number;
  material: number;
}

export type Input = WaypointInput | ClearWaypointInput | MarkInput | ClearMarkInput | SteerInput | RefineInput;

const RAM = 0, LASER = 1, UNARMED = 2;

/** Program codes (see programs.ts). */
const IF_ENEMY = CONDITIONS.indexOf("enemyInSight");
const IF_WAYPOINT = CONDITIONS.indexOf("hasWaypoint");
const IF_ALWAYS = CONDITIONS.indexOf("always");
const DO_ATTACK = ACTIONS.indexOf("attack");
const DO_ORBIT_WAYPOINT = ACTIONS.indexOf("orbitWaypoint");
const DO_ORBIT_CENTER = ACTIONS.indexOf("orbitCenter");
const DO_HARVEST = ACTIONS.indexOf("harvest");
const DO_RECHARGE = ACTIONS.indexOf("recharge");
const DO_STATION = ACTIONS.indexOf("station");
/** Ships holding station sit on rings around the waypoint: the first this far out, then every STATION_SPREAD. */
const STATION_RADIUS = 90;
const STATION_SPREAD = 70;
const IF_LOW_CHARGE = CONDITIONS.indexOf("lowCharge");
/** No rule matched: hold still. */
const DO_NOTHING = -1;

/** Per-class constants converted to per-tick units. */
interface ClassStats {
  radius: number;
  health: number;
  speed: number;
  steer: number;
  attack: typeof RAM | typeof LASER | typeof UNARMED;
  damage: number;
  /** Rams only: damage the rammer takes per hit. */
  selfDamage: number;
  range: number;
  rangeSq: number;
  /** Ticks between shots, or between rams. */
  cooldown: number;
  /** Harvesters: energy collected from a star per tick (0: not a solar harvester). */
  solarRate: number;
  /** Harvesters: raw material pulled from a planet per tick (0: not a material harvester). */
  planetRate: number;
  /** Material depots: raw plus refined material it holds at most (0: not a material depot). */
  materialCapacity: number;
  /** Refineries: raw material refined per tick (0: not a refinery). */
  refineRate: number;
  /** Solar depots: energy it holds at most (0: not a depot). */
  energyCapacity: number;
  /** Charge when full (0: needs none, like the flagship). */
  chargeCap: number;
  /** Docks: ships charged at once (0: not a dock), charge given to each per tick, energy per unit of charge. */
  berths: number;
  dockRate: number;
  energyPerCharge: number;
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
    attack: a.kind === "ram" ? RAM : a.kind === "laser" ? LASER : UNARMED,
    damage: a.kind === "none" ? 0 : a.damage,
    selfDamage: a.kind === "ram" ? a.selfDamage : 0,
    range,
    rangeSq: range * range,
    cooldown: a.kind === "none" ? 1 : Math.max(1, Math.round(a.cooldown * TICK_RATE)),
    solarRate: c.harvest?.from === "star" ? c.harvest.rate / TICK_RATE : 0,
    planetRate: c.harvest?.from === "planet" ? c.harvest.rate / TICK_RATE : 0,
    materialCapacity: c.storage?.of === "materials" ? c.storage.capacity : 0,
    refineRate: (c.refine?.rate ?? 0) / TICK_RATE,
    energyCapacity: c.storage?.of === "energy" ? c.storage.capacity : 0,
    chargeCap: c.charge ?? 0,
    berths: c.dock?.berths ?? 0,
    dockRate: (c.dock?.rate ?? 0) / TICK_RATE,
    energyPerCharge: c.dock?.energyPerCharge ?? 0,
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
/** Harvesters circle their body this far beyond its surface (plus a per-ship offset), and collect within HARVEST_REACH of it. */
const HARVEST_ORBIT = 50;
const HARVEST_SPREAD = 20;
const HARVEST_REACH = 150;
/**
 * Charge: a ship loses BASE_DRAIN charge a second (its capacity is in seconds of this), times
 * BATTLE_DRAIN while it sees an enemy, times 1 + (its network's size) / NETWORK_SCALE for
 * coordinating with the rest of its network. A depot also loses up to FULL_DEPOT_DRAIN more a
 * second the fuller it is. Below LOW_CHARGE of its capacity a ship wants to recharge (if its side
 * has a dock here) until it's full. At zero it's depleted: it drifts, slowing by DEPLETED_DRAG a
 * tick, drops out of its network, and loses DEPLETED_DAMAGE of its health a second.
 */
const BASE_DRAIN = 1 / TICK_RATE;
const BATTLE_DRAIN = 2.5;
const NETWORK_SCALE = 200;
const FULL_DEPOT_DRAIN = 1 / TICK_RATE;
const LOW_CHARGE = 0.3;
const DEPLETED_DRAG = 0.995;
const DEPLETED_DAMAGE = 0.01 / TICK_RATE;
/** Only this many charging docks per side work in a hex (the first ones, by slot). */
export const MAX_DOCKS = 4;
/**
 * A ship recharging waits at one of six berth spots round its dock, DOCK_BERTH beyond the dock's
 * hull (which one by slot), slowing down within ARRIVE_SLOWDOWN of it; it charges within
 * DOCK_REACH of the hull.
 */
const DOCK_BERTH = 30;
const DOCK_REACH = 60;
const ARRIVE_SLOWDOWN = 120;
/**
 * Materials: radioactives decay, losing RADIOACTIVE_DECAY of what's there a tick (a half-life of
 * about ten minutes); organics in a depot that has charge grow by ORGANIC_GROWTH a tick (doubling
 * in about twenty minutes) while there's room. A material depot holding volatiles explodes when
 * destroyed: everything within BLAST_BASE + BLAST_SCALE * sqrt(volatiles) takes up to
 * BLAST_DAMAGE_BASE + BLAST_DAMAGE_SCALE * volatiles (at most BLAST_DAMAGE_MAX), less with distance.
 */
const RADIOACTIVE_DECAY = 0.693 / (600 * TICK_RATE);
const ORGANIC_GROWTH = 0.693 / (1200 * TICK_RATE);
const BLAST_BASE = 40;
const BLAST_SCALE = 2;
const BLAST_DAMAGE_BASE = 20;
const BLAST_DAMAGE_SCALE = 0.1;
const BLAST_DAMAGE_MAX = 150;
/** Distance between neighbouring cells of a fleet formation (and of the bot fleets' entry rows). */
export const FORMATION_SPACING = 30;
/** A ship sent to an edge aims this far past it, so it arrives at speed rather than easing in. */
const EXIT_OVERSHOOT = 40;
/** A ship sent to an edge stays this far (beyond its hull) from the edge's ends, clear of the corners. */
const EXIT_CORNER_CLEARANCE = 10;
/** An arriving ship starts this far (beyond its hull) inside the edge it came in through. */
const ARRIVAL_CLEARANCE = 2;
/**
 * The flagship leaves through an edge it touches when it's steered into it at least this steeply
 * (cosine of the angle from the edge's normal; 0.25 is about 75 degrees), not when it skims along it.
 */
const FLAGSHIP_EXIT_COS = 0.25;

/**
 * A side's flagship at (cx, cy) with its fleet in a hexagonal formation around it, largest hulls
 * innermost. Without `flagship`, the formation is just the fleet.
 */
export function fleetFormation(fleet: Fleet, cx: number, cy: number, team = PLAYER, flagship = true): ShipPlacement[] {
  const order = [...FLEET_CLASS_IDS].sort((p, q) => SHIP_CLASSES[q].radius - SHIP_CLASSES[p].radius);
  const classes: ShipClassId[] = flagship ? ["flagship"] : [];
  for (const id of order) for (let k = 0; k < fleet[id]; k++) classes.push(id);
  const cells = spiral(classes.length, FORMATION_SPACING);
  return classes.map((classId, k) => ({ team, classId, x: cx + cells[k * 2]!, y: cy + cells[k * 2 + 1]! }));
}

/**
 * Everything a hex needs to carry on exactly where it was (see HexSim.save): its ships' arrays up
 * to `count`, its RNG state, orders and pending inputs. Not its bodies, which the world keeps.
 */
export interface HexSave {
  hexId: number;
  startTick: number;
  tick: number;
  rng: [number, number, number, number];
  flagship: [number, number];
  aliveCount: [number, number];
  count: number;
  free: number[];
  pending: Input[];
  refineTarget: [number, number];
  hasWaypoint: [boolean, boolean];
  waypointX: [number, number];
  waypointY: [number, number];
  mark: [number, number];
  steerX: [number, number];
  steerY: [number, number];
  /** Per-ship arrays, by field name, each cut to `count` slots (`count` × MATERIAL_COUNT for raw and stock). */
  ships: Record<(typeof SAVED_ARRAYS)[number], Float64Array | Int32Array | Uint8Array | Int8Array>;
}

/** The per-ship arrays a save holds. Everything else per ship is rebuilt each step. */
const SAVED_ARRAYS = [
  "x", "y", "vx", "vy", "hx", "hy", "hp", "cooldown", "target", "retarget", "team", "cls", "alive", "gid",
  "exitEdge", "energy", "charge", "recharging", "raw", "rawSource", "stock", "chargedAt",
] as const;

export class HexSim {
  readonly arena: Arena;
  /** Bounding box of the arena. */
  readonly width: number;
  readonly height: number;
  /** Global tick this hex started at. */
  readonly startTick: number;

  /** The global tick this hex will run next. */
  tick: number;
  /** Each side's flagship slot, or -1 (none here, or destroyed). */
  readonly flagship: [number, number] = [-1, -1];

  /** Ships currently alive in the hex, per player. */
  readonly aliveCount: [number, number] = [0, 0];

  /** Slots in use so far (some may be free again: check `alive`). */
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
  /** The edge each ship has been sent to (it leaves the hex there), or -1. */
  readonly exitEdge = new Int8Array(MAX_SHIPS);
  /** Solar energy each ship holds (depots). */
  readonly energy = new Float64Array(MAX_SHIPS);
  /** Each ship's charge (see BASE_DRAIN). */
  readonly charge = new Float64Array(MAX_SHIPS);
  /** 1 while a ship wants to recharge: from when it falls below LOW_CHARGE until it's full. */
  readonly recharging = new Uint8Array(MAX_SHIPS);
  /** Material depots: the raw mix each holds (MATERIAL_COUNT per slot), and the body it came from (-1: none). */
  readonly raw = new Float64Array(MAX_SHIPS * MATERIAL_COUNT);
  readonly rawSource = new Int32Array(MAX_SHIPS).fill(-1);
  /** Material depots: refined stock (MATERIAL_COUNT per slot). */
  readonly stock = new Float64Array(MAX_SHIPS * MATERIAL_COUNT);
  /** The material each side's refineries here turn raw mixes into. */
  readonly refineTarget: [number, number] = [METALS, METALS];

  /**
   * Each side's network size, for drain: the world sets it every step (all the ships connected to
   * the flagship, or for a cut-off hex its own). -1: count this hex's ships.
   */
  readonly network: [number, number] = [-1, -1];
  /**
   * Where docks get their energy: the world sets this to draw from every depot in contact. It
   * returns how much it gave (maybe less than asked). By default, a side's own depots here.
   */
  drawEnergy: (p: 0 | 1, amount: number) => number = (p, amount) => this.drawOwnEnergy(p, amount);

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
   * Events from the last step: laser [shooter, target] slot pairs, destroyed ships as
   * [x, y, class, team] quadruples, and ram hits as [x, y] pairs (where the two hulls met).
   */
  readonly shots: number[] = [];
  readonly deaths: number[] = [];
  readonly rams: number[] = [];
  /** Exploding depots in the last step, as [x, y, radius] triples. */
  readonly blasts: number[] = [];
  /** Ships that left the hex in the last step, in the order they left. */
  readonly departures: ShipState[] = [];

  /** Every input applied so far, in order. Setup + this list (+ arrivals) is a full replay. */
  readonly inputLog: Input[] = [];

  /** The stars and planets in this hex. */
  readonly bodies: Body[];

  /** Seeded randomness for this hex (nothing draws from it yet). */
  readonly rng: Rng;
  private readonly grid: SpatialGrid;
  private pending: Input[] = [];
  /** Each class's compiled program, by class index. */
  private readonly programs: CompiledProgram[];
  /** Freed slots, reused last-freed first. */
  private readonly free: number[] = [];
  /** Ships that reached their edge during this step, as [slot, edge] pairs. */
  private readonly exits: number[] = [];
  /** Each side's solar depots here, in slot order (rebuilt every step). */
  private readonly solarDepots: [number[], number[]] = [[], []];
  /** Each side's material depots and refineries here, in slot order (rebuilt every step). */
  private readonly materialDepots: [number[], number[]] = [[], []];
  private readonly refineries: [number[], number[]] = [[], []];
  /** Each side's working charging docks here (at most MAX_DOCKS), in slot order (rebuilt every step). */
  private readonly docks: [number[], number[]] = [[], []];
  /** Each side's ships with charge that aren't depleted, counted at the start of the step. */
  private readonly charged: [number, number] = [0, 0];
  /** The tick each ship was last charged by a dock (one dock per ship per tick). */
  private readonly chargedAt = new Int32Array(MAX_SHIPS).fill(-1);

  /**
   * `registry` is the world's ship registry, where this hex's ships get their global ids, and
   * `hexId` is this hex's permanent id in the world. A standalone hex (tests) gets its own registry.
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
    this.bodies = setup.bodies ?? [];
    this.grid = new SpatialGrid(this.width, this.height, GRID_CELL, MAX_SHIPS);
    this.target.fill(-1);
    this.exitEdge.fill(-1);
    const programs = parsePrograms(setup.programs);
    this.programs = SHIP_CLASS_IDS.map((id) =>
      compileProgram((id === "flagship" ? null : programs[id] ?? CLASS_DEFAULT_PROGRAMS[id]) ?? DEFAULT_PROGRAM),
    );
    for (const p of setup.ships ?? []) this.spawn(p.team, p.classId, p.x, p.y);
  }

  /**
   * The hex's state between steps, as plain data (copies, not views). A hex made with the same
   * radius, programs and bodies that then `load`s this steps on exactly as this one would.
   */
  save(): HexSave {
    const ships = {} as HexSave["ships"];
    for (const name of SAVED_ARRAYS) {
      const arr = this[name];
      const per = name === "raw" || name === "stock" ? MATERIAL_COUNT : 1;
      ships[name] = arr.slice(0, this.count * per);
    }
    const pair = <T>(a: readonly [T, T]): [T, T] => [a[0], a[1]];
    return {
      hexId: this.hexId,
      startTick: this.startTick,
      tick: this.tick,
      rng: this.rng.getState(),
      flagship: pair(this.flagship),
      aliveCount: pair(this.aliveCount),
      count: this.count,
      free: [...this.free],
      pending: this.pending.map((input) => ({ ...input })),
      refineTarget: pair(this.refineTarget),
      hasWaypoint: pair(this.hasWaypoint),
      waypointX: pair(this.waypointX),
      waypointY: pair(this.waypointY),
      mark: pair(this.mark),
      steerX: pair(this.steerX),
      steerY: pair(this.steerY),
      ships,
    };
  }

  /** Puts back a state from `save` (see there). Only on a hex just made, with no ships. */
  load(s: HexSave): void {
    if (this.count !== 0) throw new Error("load() needs an empty hex");
    if (!(s.count >= 0 && s.count <= MAX_SHIPS)) throw new Error(`bad ship count ${s.count}`);
    for (const name of SAVED_ARRAYS) {
      const per = name === "raw" || name === "stock" ? MATERIAL_COUNT : 1;
      const src = s.ships[name];
      if (!src || src.length !== s.count * per) throw new Error(`bad saved array ${name}`);
      this[name].set(src);
    }
    this.tick = s.tick;
    this.rng.setState(s.rng);
    this.count = s.count;
    this.free.push(...s.free);
    this.pending = s.pending.map((input) => ({ ...input }));
    for (const p of [0, 1] as const) {
      this.flagship[p] = s.flagship[p];
      this.aliveCount[p] = s.aliveCount[p];
      this.refineTarget[p] = s.refineTarget[p];
      this.hasWaypoint[p] = s.hasWaypoint[p];
      this.waypointX[p] = s.waypointX[p];
      this.waypointY[p] = s.waypointY[p];
      this.mark[p] = s.mark[p];
      this.steerX[p] = s.steerX[p];
      this.steerY[p] = s.steerY[p];
    }
  }

  /** Both sides have ships here. */
  get battle(): boolean {
    return this.aliveCount[PLAYER] > 0 && this.aliveCount[ENEMY] > 0;
  }

  /** Ships alive here, both sides. */
  get ships(): number {
    return this.aliveCount[PLAYER] + this.aliveCount[ENEMY];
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
    this.blasts.length = 0;
    this.departures.length = 0;

    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      if (this.apply(input)) this.inputLog.push(input);
    }

    this.grid.build(this.x, this.y, this.alive, this.count);
    for (const p of [PLAYER, ENEMY] as const) {
      this.solarDepots[p].length = 0;
      this.materialDepots[p].length = 0;
      this.refineries[p].length = 0;
      this.docks[p].length = 0;
      this.charged[p] = 0;
    }
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i]) continue;
      const s = CLASS_STATS[this.cls[i]!]!, team = this.team[i] as 0 | 1;
      if (s.energyCapacity > 0) this.solarDepots[team].push(i);
      if (s.materialCapacity > 0) this.materialDepots[team].push(i);
      if (s.refineRate > 0) this.refineries[team].push(i);
      if (s.berths > 0 && this.charge[i]! > 0 && this.docks[team].length < MAX_DOCKS) this.docks[team].push(i);
      if (s.chargeCap > 0 && this.charge[i]! > 0) this.charged[team]++;
    }
    for (let i = 0; i < this.count; i++) if (this.alive[i]) this.updateShip(i);

    this.chargeAtDocks();
    this.processMaterials();

    // Ships that reached their edge this tick leave (unless something destroyed them first).
    for (let k = 0; k < this.exits.length; k += 2) {
      const i = this.exits[k]!;
      if (this.alive[i]) this.leave(i, this.exits[k + 1]!);
    }
    this.exits.length = 0;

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
      case "steer":
        return this.setSteer(p, input.dx, input.dy);
      case "refine":
        if (!Number.isInteger(input.material) || input.material < 0 || input.material >= MATERIAL_COUNT) return false;
        if (this.refineTarget[p] === input.material) return false;
        this.refineTarget[p] = input.material;
        return true;
      default:
        return false;
    }
  }

  /** Sets a player's flagship steering (see SteerInput). Returns whether it changed. */
  setSteer(p: 0 | 1, dx: number, dy: number): boolean {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    const l = Math.sqrt(dx * dx + dy * dy);
    const sx = l > 1e-9 ? dx / l : 0, sy = l > 1e-9 ? dy / l : 0;
    if (sx === this.steerX[p] && sy === this.steerY[p]) return false;
    this.steerX[p] = sx;
    this.steerY[p] = sy;
    return true;
  }

  /**
   * Adds a new ship of a class at (x, y), moved inside the arena if it's outside, with a new
   * global id. A flagship becomes its side's flagship. Returns its slot, or -1 if the hex is full.
   */
  spawn(team: number, classId: ShipClassId, x: number, y: number): number {
    const i = this.allocSlot();
    if (i < 0) return -1;
    const c = CLASS_INDEX[classId];
    const pt = this.pointBuf;
    pt[0] = x;
    pt[1] = y;
    confinePoint(this.arena, pt);
    this.place(i, team, c, pt[0]!, pt[1]!);
    // Face the centre until the ship starts moving.
    const dx = this.arena.cx - this.x[i]!, dy = this.arena.cy - this.y[i]!;
    const d = Math.sqrt(dx * dx + dy * dy);
    this.hx[i] = d > 1e-6 ? dx / d : 1;
    this.hy[i] = d > 1e-6 ? dy / d : 0;
    const s = CLASS_STATS[c]!;
    this.hp[i] = s.health;
    this.cooldown[i] = s.attack === LASER ? i % s.cooldown : 0; // stagger first shots
    this.gid[i] = this.registry.issue(this.hexId, i);
    if (c === CLASS_INDEX.flagship) this.flagship[team as 0 | 1] = i;
    return i;
  }

  /**
   * A ship that left a neighbouring hex comes in through the matching edge here: where it crossed,
   * moving as it was, with its health, cooldown and global id. Returns its slot, or -1 if the hex
   * is full (the ship is then lost, and its id released).
   */
  arrive(s: ShipState): number {
    const i = this.allocSlot();
    if (i < 0) {
      this.registry.release(s.gid);
      return -1;
    }
    // Neighbouring arenas tile the plane: the neighbour beyond edge k sits 2 apothems along its normal.
    const [nx, ny] = EDGE_NORMALS[s.edge]!;
    const off = this.arena.apothem * 2;
    const pt = this.pointBuf;
    pt[0] = s.x - nx * off;
    pt[1] = s.y - ny * off;
    confinePoint(this.arena, pt, CLASS_STATS[s.cls]!.radius + ARRIVAL_CLEARANCE);
    this.place(i, s.team, s.cls, pt[0]!, pt[1]!);
    this.vx[i] = s.vx;
    this.vy[i] = s.vy;
    this.hx[i] = s.hx;
    this.hy[i] = s.hy;
    this.hp[i] = s.hp;
    this.cooldown[i] = s.cooldown;
    this.energy[i] = s.energy;
    this.charge[i] = s.charge;
    this.recharging[i] = s.recharging ? 1 : 0;
    for (let k = 0; k < MATERIAL_COUNT; k++) {
      this.raw[i * MATERIAL_COUNT + k] = s.raw[k] ?? 0;
      this.stock[i * MATERIAL_COUNT + k] = s.stock[k] ?? 0;
    }
    this.rawSource[i] = s.rawSource;
    this.gid[i] = s.gid;
    this.registry.move(s.gid, this.hexId, i);
    if (s.flagship) this.flagship[s.team as 0 | 1] = i;
    return i;
  }

  /**
   * Sends ship i to edge `edge` (it leaves the hex there), or with -1 cancels that. Returns whether
   * anything changed. A flagship can't be sent: it's flown out.
   */
  sendToEdge(i: number, edge: number): boolean {
    if (i < 0 || i >= this.count || !this.alive[i] || this.flagship[this.team[i] as 0 | 1] === i) return false;
    if (!Number.isInteger(edge) || edge < -1 || edge > 5 || this.exitEdge[i] === edge) return false;
    this.exitEdge[i] = edge;
    return true;
  }

  private readonly pointBuf = [0, 0];

  private allocSlot(): number {
    if (this.free.length > 0) return this.free.pop()!;
    return this.count < MAX_SHIPS ? this.count++ : -1;
  }

  /** Fills slot i with a living ship of class c at (x, y), at rest, with no target or orders. */
  private place(i: number, team: number, c: number, x: number, y: number): void {
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = 0;
    this.vy[i] = 0;
    this.target[i] = -1;
    this.retarget[i] = 0;
    this.exitEdge[i] = -1;
    this.energy[i] = 0;
    this.charge[i] = CLASS_STATS[c]!.chargeCap;
    this.recharging[i] = 0;
    this.raw.fill(0, i * MATERIAL_COUNT, (i + 1) * MATERIAL_COUNT);
    this.stock.fill(0, i * MATERIAL_COUNT, (i + 1) * MATERIAL_COUNT);
    this.rawSource[i] = -1;
    this.team[i] = team;
    this.cls[i] = c;
    this.alive[i] = 1;
    this.aliveCount[team as 0 | 1]++;
  }

  /** Takes ship i off the board and frees its slot (it died, or left). */
  private vacate(i: number): void {
    this.alive[i] = 0;
    const team = this.team[i] as 0 | 1;
    this.aliveCount[team]--;
    if (this.flagship[team] === i) this.flagship[team] = -1;
    const other = team === PLAYER ? ENEMY : PLAYER;
    if (this.mark[other] === i) this.mark[other] = -1;
    this.exitEdge[i] = -1;
    this.free.push(i);
  }

  /** Ship i leaves the hex through `edge`: recorded in `departures` for the world to carry on. */
  private leave(i: number, edge: number): void {
    const team = this.team[i] as 0 | 1;
    this.departures.push({
      gid: this.gid[i]!,
      team,
      cls: this.cls[i]!,
      x: this.x[i]!,
      y: this.y[i]!,
      vx: this.vx[i]!,
      vy: this.vy[i]!,
      hx: this.hx[i]!,
      hy: this.hy[i]!,
      hp: this.hp[i]!,
      cooldown: this.cooldown[i]!,
      energy: this.energy[i]!,
      charge: this.charge[i]!,
      recharging: this.recharging[i] === 1,
      raw: Array.from(this.raw.subarray(i * MATERIAL_COUNT, (i + 1) * MATERIAL_COUNT)),
      rawSource: this.rawSource[i]!,
      stock: Array.from(this.stock.subarray(i * MATERIAL_COUNT, (i + 1) * MATERIAL_COUNT)),
      edge,
      flagship: this.flagship[team] === i,
    });
    this.vacate(i);
  }

  private updateShip(i: number): void {
    const s = CLASS_STATS[this.cls[i]!]!;
    const x = this.x, y = this.y;

    // Targeting: the enemy its player marked, whenever it's in sight. Otherwise keep the current
    // target while it's alive and in sight, and re-search for the nearest visible enemy every few
    // ticks. A ship with nothing in sight also waits for its next search rather than searching
    // every tick. (A target's slot may have been reused since: an ally there is no target.)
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
      lost = !this.alive[t] || this.team[t] === team || ex * ex + ey * ey > DETECTION_RANGE_SQ;
    }
    if (!marked && (lost || --this.retarget[i]! <= 0)) {
      t = this.nearestEnemy(i);
      this.target[i] = t;
      this.retarget[i] = RETARGET_TICKS + (i % RETARGET_TICKS);
    }

    if (this.cooldown[i]! > 0) this.cooldown[i]!--;

    // Charge drains; at zero the ship is depleted and only drifts.
    if (s.chargeCap > 0) {
      let drain = BASE_DRAIN * (t >= 0 ? BATTLE_DRAIN : 1) * (1 + this.networkSize(team) / NETWORK_SCALE);
      drain += FULL_DEPOT_DRAIN * this.fullness(i, s);
      const c = Math.max(0, this.charge[i]! - drain);
      this.charge[i] = c;
      if (this.docks[team].length === 0) this.recharging[i] = 0;
      else if (c < s.chargeCap * LOW_CHARGE) this.recharging[i] = 1;
      if (c <= 0) {
        this.drift(i, s);
        return;
      }
    }

    // A flagship is flown by its player: it goes where it's steered and fires at whatever it sees
    // in range. A ship sent to an edge flies there, firing the same way.
    const piloted = this.flagship[team] === i;
    const exit = this.exitEdge[i]!;
    let dvx = 0, dvy = 0;
    if (piloted) {
      dvx = this.steerX[team] * s.speed;
      dvy = this.steerY[team] * s.speed;
      this.fireInPassing(i, t, marked, s);
    } else if (exit >= 0) {
      const a = this.arena;
      const [nx, ny] = EDGE_NORMALS[exit]!;
      // Head for the nearest point of the edge, clear of its corners, and a little past it.
      const mx = a.cx + nx * a.apothem, my = a.cy + ny * a.apothem;
      const half = a.radius / 2 - s.radius - EXIT_CORNER_CLEARANCE;
      const along = clamp((x[i]! - mx) * -ny + (y[i]! - my) * nx, -half, half);
      const dx = mx - ny * along + nx * EXIT_OVERSHOOT - x[i]!;
      const dy = my + nx * along + ny * EXIT_OVERSHOOT - y[i]!;
      const d = Math.sqrt(dx * dx + dy * dy);
      dvx = d > 1e-9 ? (dx / d) * s.speed : nx * s.speed;
      dvy = d > 1e-9 ? (dy / d) * s.speed : ny * s.speed;
      this.fireInPassing(i, t, marked, s);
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
        // Head for the side's waypoint (or the map center) and circle it.
        const way = act === DO_ORBIT_WAYPOINT && this.hasWaypoint[team];
        const gx = way ? this.waypointX[team] : this.arena.cx;
        const gy = way ? this.waypointY[team] : this.arena.cy;
        const v = this.orbit(i, gx, gy, ORBIT_RADIUS + (i % 4) * ORBIT_SPREAD, s);
        dvx = v[0]!;
        dvy = v[1]!;
      } else if (act === DO_STATION) {
        // A spot of its own on one of three rings round the waypoint (or the centre).
        const way = this.hasWaypoint[team];
        const [nx, ny] = EDGE_NORMALS[i % 6]!;
        const r = STATION_RADIUS + (Math.floor(i / 6) % 3) * STATION_SPREAD;
        const v = this.seek(i, (way ? this.waypointX[team] : this.arena.cx) + nx * r, (way ? this.waypointY[team] : this.arena.cy) + ny * r, s);
        dvx = v[0]!;
        dvy = v[1]!;
      } else if (act === DO_RECHARGE) {
        const d = this.nearestDock(i, team);
        if (d >= 0 && d !== i) {
          const [nx, ny] = EDGE_NORMALS[i % 6]!;
          const off = CLASS_STATS[this.cls[d]!]!.radius + DOCK_BERTH;
          const v = this.seek(i, x[d]! + nx * off, y[d]! + ny * off, s);
          dvx = v[0]!;
          dvy = v[1]!;
        }
        // A dock low on charge charges itself where it is.
      } else if (act === DO_HARVEST) {
        const b = s.solarRate > 0 ? this.nearestBody(i, STAR) : s.planetRate > 0 ? this.nearestBody(i, PLANET) : null;
        const v = b
          ? this.orbit(i, b.x, b.y, b.radius + HARVEST_ORBIT + (i % 3) * HARVEST_SPREAD, s)
          : this.orbit(i, this.arena.cx, this.arena.cy, ORBIT_RADIUS + (i % 4) * ORBIT_SPREAD, s);
        dvx = v[0]!;
        dvy = v[1]!;
        if (b && s.solarRate > 0) this.collectSolar(i, team, b, s);
        else if (b) this.collectMaterial(i, team, b, s);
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

    // Steer velocity toward desired velocity, cap speed, move, stay in the arena (or leave it).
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
    const crossed = this.confine(i, piloted);
    if (crossed >= 0) this.exits.push(i, crossed);
    vx = this.vx[i]!;
    vy = this.vy[i]!;
    const sp = Math.sqrt(vx * vx + vy * vy);
    if (sp > 0.05) {
      this.hx[i] = vx / sp;
      this.hy[i] = vy / sp;
    }
  }

  /**
   * A laser ship that isn't attacking (the flagship, or a ship heading for an edge) fires at its
   * target when it's in range. If the target is the mark but out of range, it shoots the nearest
   * enemy meanwhile.
   */
  private fireInPassing(i: number, t: number, marked: boolean, s: ClassStats): void {
    if (t < 0 || s.attack !== LASER || this.cooldown[i] !== 0) return;
    const x = this.x, y = this.y;
    let f = t;
    let dx = x[f]! - x[i]!, dy = y[f]! - y[i]!;
    if (marked && dx * dx + dy * dy > s.rangeSq) {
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

  /** A side's network size for drain (see `network`). */
  private networkSize(team: 0 | 1): number {
    return this.network[team] >= 0 ? this.network[team] : this.charged[team];
  }

  /** A depleted ship drifts, slowing, and loses health; it can still leave through an edge it was sent to. */
  private drift(i: number, s: ClassStats): void {
    this.damage(i, s.health * DEPLETED_DAMAGE);
    if (!this.alive[i]) return;
    this.vx[i]! *= DEPLETED_DRAG;
    this.vy[i]! *= DEPLETED_DRAG;
    this.x[i]! += this.vx[i]!;
    this.y[i]! += this.vy[i]!;
    const crossed = this.confine(i, false);
    if (crossed >= 0) this.exits.push(i, crossed);
  }

  /** The nearest working charging dock of a side (the first, on a tie), or -1. */
  private nearestDock(i: number, team: 0 | 1): number {
    let best = -1, bestD2 = Infinity;
    for (const d of this.docks[team]) {
      if (!this.alive[d]) continue;
      const dx = this.x[d]! - this.x[i]!, dy = this.y[d]! - this.y[i]!;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        best = d;
        bestD2 = d2;
      }
    }
    return best;
  }

  /**
   * Each working dock charges up to its berths of its side's ships that want to recharge and are
   * close enough, lowest charge first, paying energy through `drawEnergy`. If it gets less
   * energy than it asked for, every ship gets the same share less charge.
   */
  private chargeAtDocks(): void {
    for (const p of [PLAYER, ENEMY] as const) {
      for (const d of this.docks[p]) {
        if (!this.alive[d]) continue;
        const ds = CLASS_STATS[this.cls[d]!]!;
        const reach = ds.radius + DOCK_REACH;
        const near: number[] = [];
        for (let j = 0; j < this.count; j++) {
          if (!this.alive[j] || this.team[j] !== p || !this.recharging[j] || this.chargedAt[j] === this.tick) continue;
          const dx = this.x[j]! - this.x[d]!, dy = this.y[j]! - this.y[d]!;
          if (dx * dx + dy * dy <= reach * reach) near.push(j);
        }
        if (near.length === 0) continue;
        near.sort((a, b) => this.charge[a]! - this.charge[b]! || a - b);
        const served = near.slice(0, ds.berths);
        let want = 0;
        for (const j of served) want += Math.min(ds.dockRate, CLASS_STATS[this.cls[j]!]!.chargeCap - this.charge[j]!);
        const energy = want * ds.energyPerCharge;
        const got = energy > 0 ? this.drawEnergy(p, energy) : 0;
        const share = energy > 0 ? got / energy : 0;
        for (const j of served) {
          const cap = CLASS_STATS[this.cls[j]!]!.chargeCap;
          this.chargedAt[j] = this.tick;
          this.charge[j] = Math.min(cap, this.charge[j]! + Math.min(ds.dockRate, cap - this.charge[j]!) * share);
          if (this.charge[j]! >= cap) this.recharging[j] = 0;
        }
      }
    }
  }

  /** Takes up to `amount` energy from a side's own solar depots here, in slot order. Returns how much it took. */
  drawOwnEnergy(p: 0 | 1, amount: number): number {
    let left = amount;
    for (const d of this.solarDepots[p]) {
      if (left <= 0) break;
      if (!this.alive[d]) continue;
      const take = Math.min(left, this.energy[d]!);
      this.energy[d]! -= take;
      left -= take;
    }
    return amount - left;
  }

  private readonly orbitOut = [0, 0];

  /**
   * The velocity that takes ship i to an orbit of radius `orbit` around (gx, gy) and round it,
   * clockwise on screen (y down), so orbits don't cross head-on. Returns a shared buffer.
   */
  private orbit(i: number, gx: number, gy: number, orbit: number, s: ClassStats): number[] {
    const dx = gx - this.x[i]!, dy = gy - this.y[i]!;
    const d = Math.sqrt(dx * dx + dy * dy);
    const ux = d > 1e-9 ? dx / d : 1, uy = d > 1e-9 ? dy / d : 0;
    // radial is 1 far outside the orbit (fly straight in), -1 well inside (fly out), 0 on it.
    const radial = clamp((d - orbit) / ORBIT_BAND, -1, 1);
    const out = radial < 0 ? -radial : radial;
    const wx = ux * radial + uy * (1 - out);
    const wy = uy * radial - ux * (1 - out);
    const wl = Math.sqrt(wx * wx + wy * wy);
    const sp = s.speed * (ORBIT_SPEED + (1 - ORBIT_SPEED) * out);
    this.orbitOut[0] = (wx / wl) * sp;
    this.orbitOut[1] = (wy / wl) * sp;
    return this.orbitOut;
  }

  /** The velocity that takes ship i to (gx, gy), slowing to a stop as it gets there. Returns a shared buffer. */
  private seek(i: number, gx: number, gy: number, s: ClassStats): number[] {
    const dx = gx - this.x[i]!, dy = gy - this.y[i]!;
    const d = Math.sqrt(dx * dx + dy * dy);
    const sp = d > 1e-9 ? (s.speed * Math.min(1, d / ARRIVE_SLOWDOWN)) / d : 0;
    this.orbitOut[0] = dx * sp;
    this.orbitOut[1] = dy * sp;
    return this.orbitOut;
  }

  /** How full a depot is, 0 to 1 (0 for anything else). */
  private fullness(i: number, s: ClassStats): number {
    if (s.energyCapacity > 0) return this.energy[i]! / s.energyCapacity;
    if (s.materialCapacity > 0) return this.held(i) / s.materialCapacity;
    return 0;
  }

  /** Material in depot i, raw and refined together. */
  held(i: number): number {
    let sum = 0;
    for (let k = i * MATERIAL_COUNT; k < (i + 1) * MATERIAL_COUNT; k++) sum += this.raw[k]! + this.stock[k]!;
    return sum;
  }

  /** Raw material in depot i. */
  rawHeld(i: number): number {
    let sum = 0;
    for (let k = i * MATERIAL_COUNT; k < (i + 1) * MATERIAL_COUNT; k++) sum += this.raw[k]!;
    return sum;
  }

  /** The nearest body of a kind here with something left (the first such, on a tie), or null. */
  private nearestBody(i: number, kind: number): Body | null {
    let best: Body | null = null, bestD2 = Infinity;
    for (const b of this.bodies) {
      if (b.kind !== kind || b.amount <= 0) continue;
      const dx = b.x - this.x[i]!, dy = b.y - this.y[i]!;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        best = b;
        bestD2 = d2;
      }
    }
    return best;
  }

  /**
   * Solar harvester i, close enough to star b, collects this tick's energy into its side's solar
   * depots here (the first with room first). What doesn't fit stays in the star.
   */
  private collectSolar(i: number, team: 0 | 1, b: Body, s: ClassStats): void {
    const dx = b.x - this.x[i]!, dy = b.y - this.y[i]!;
    const reach = b.radius + HARVEST_REACH;
    if (dx * dx + dy * dy > reach * reach) return;
    let left = Math.min(s.solarRate, b.amount);
    for (const d of this.solarDepots[team]) {
      if (left <= 0) break;
      if (!this.alive[d]) continue;
      const put = Math.min(left, CLASS_STATS[this.cls[d]!]!.energyCapacity - this.energy[d]!);
      if (put <= 0) continue;
      this.energy[d]! += put;
      left -= put;
      b.amount -= put;
    }
    if (b.amount < 0) b.amount = 0; // rounding
  }

  /**
   * Material harvester i, close enough to planet b, pulls this tick's raw mix into one of its
   * side's material depots here: the first already holding b's mix with room, else the first with
   * no raw mix and room. With neither, it collects nothing.
   */
  private collectMaterial(i: number, team: 0 | 1, b: Body, s: ClassStats): void {
    const dx = b.x - this.x[i]!, dy = b.y - this.y[i]!;
    const reach = b.radius + HARVEST_REACH;
    if (dx * dx + dy * dy > reach * reach) return;
    let depot = -1;
    for (const pass of [0, 1]) {
      for (const d of this.materialDepots[team]) {
        if (!this.alive[d] || this.rawSource[d] !== (pass === 0 ? b.id : -1)) continue;
        if (CLASS_STATS[this.cls[d]!]!.materialCapacity - this.held(d) > 0) {
          depot = d;
          break;
        }
      }
      if (depot >= 0) break;
    }
    if (depot < 0) return;
    const room = CLASS_STATS[this.cls[depot]!]!.materialCapacity - this.held(depot);
    const take = Math.min(s.planetRate, b.amount, room);
    if (take <= 0) return;
    this.rawSource[depot] = b.id;
    for (let k = 0; k < MATERIAL_COUNT; k++) this.raw[depot * MATERIAL_COUNT + k]! += take * b.mix[k]!;
    b.amount -= take;
    if (b.amount < 0) b.amount = 0; // rounding
  }

  /**
   * Refineries turn raw mixes into stock of their side's chosen material, each taking from the
   * first depot with raw material left: of what it takes, only the chosen material's share is
   * kept. Then radioactives decay and organics grow (in depots with charge).
   */
  private processMaterials(): void {
    for (const p of [PLAYER, ENEMY] as const) {
      const target = this.refineTarget[p];
      for (const r of this.refineries[p]) {
        if (!this.alive[r] || this.charge[r]! <= 0) continue;
        let left = CLASS_STATS[this.cls[r]!]!.refineRate;
        for (const d of this.materialDepots[p]) {
          if (left <= 0) break;
          if (!this.alive[d]) continue;
          const total = this.rawHeld(d);
          if (total <= 0) continue;
          const take = Math.min(left, total);
          const o = d * MATERIAL_COUNT;
          const kept = (take * this.raw[o + target]!) / total;
          if (take >= total) this.raw.fill(0, o, o + MATERIAL_COUNT);
          else for (let k = 0; k < MATERIAL_COUNT; k++) this.raw[o + k]! -= (take * this.raw[o + k]!) / total;
          this.stock[o + target]! += kept;
          left -= take;
          if (this.rawHeld(d) <= 0) {
            this.raw.fill(0, o, o + MATERIAL_COUNT);
            this.rawSource[d] = -1;
          }
        }
      }
      for (const d of this.materialDepots[p]) {
        if (!this.alive[d]) continue;
        const o = d * MATERIAL_COUNT;
        this.raw[o + RADIOACTIVES]! *= 1 - RADIOACTIVE_DECAY;
        this.stock[o + RADIOACTIVES]! *= 1 - RADIOACTIVE_DECAY;
        if (this.charge[d]! > 0) {
          const room = CLASS_STATS[this.cls[d]!]!.materialCapacity - this.held(d);
          const organics = this.raw[o + ORGANICS]! + this.stock[o + ORGANICS]!;
          const grow = Math.min(room, organics * ORGANIC_GROWTH);
          if (grow > 0 && organics > 0) {
            this.raw[o + ORGANICS]! += (grow * this.raw[o + ORGANICS]!) / organics;
            this.stock[o + ORGANICS]! += (grow * this.stock[o + ORGANICS]!) / organics;
          }
        }
      }
    }
  }

  /** The action of the first rule in ship i's program whose condition holds (t: the enemy it sees, or -1). */
  private decide(i: number, t: number, team: 0 | 1): number {
    const prog = this.programs[this.cls[i]!]!;
    for (let k = 0; k < prog.length; k += 2) {
      const c = prog[k]!;
      if (
        c === IF_ALWAYS ||
        (c === IF_ENEMY && t >= 0) ||
        (c === IF_WAYPOINT && this.hasWaypoint[team]) ||
        (c === IF_LOW_CHARGE && this.recharging[i] === 1)
      ) {
        return prog[k + 1]!;
      }
    }
    return DO_NOTHING;
  }

  /**
   * Keeps ship i in the arena: pushed back in across any edge it crossed, losing its speed into
   * that edge. Returns the edge it leaves through instead (the one it was sent to, or for the
   * flagship one it's steered into), or -1.
   */
  private confine(i: number, piloted: boolean): number {
    const a = this.arena;
    if (inArena(a, this.x[i]!, this.y[i]!)) return -1;
    const team = this.team[i] as 0 | 1;
    let crossed = -1;
    for (let pass = 0; pass < 2; pass++) {
      let any = false;
      for (let k = 0; k < 6; k++) {
        const [nx, ny] = EDGE_NORMALS[k]!;
        const d = (this.x[i]! - a.cx) * nx + (this.y[i]! - a.cy) * ny - a.apothem;
        if (d <= 0) continue;
        any = true;
        if (
          crossed < 0 &&
          (this.exitEdge[i] === k || (piloted && this.steerX[team] * nx + this.steerY[team] * ny >= FLAGSHIP_EXIT_COS))
        ) {
          crossed = k;
        }
        this.x[i]! -= nx * d;
        this.y[i]! -= ny * d;
        const vn = this.vx[i]! * nx + this.vy[i]! * ny;
        if (vn > 0 && crossed !== k) {
          this.vx[i]! -= nx * vn;
          this.vy[i]! -= ny * vn;
        }
      }
      if (!any) break;
    }
    return crossed;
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
    this.deaths.push(this.x[i]!, this.y[i]!, this.cls[i]!, this.team[i]!);
    this.registry.release(this.gid[i]!);
    const volatiles = this.raw[i * MATERIAL_COUNT + VOLATILES]! + this.stock[i * MATERIAL_COUNT + VOLATILES]!;
    this.vacate(i);
    if (volatiles > 0) this.explode(this.x[i]!, this.y[i]!, volatiles);
  }

  /** A depot's volatiles go up at (x, y): every ship in range, either side, takes damage, less further out (see BLAST_BASE). */
  private explode(x: number, y: number, volatiles: number): void {
    const r = BLAST_BASE + BLAST_SCALE * Math.sqrt(volatiles);
    const dmg = Math.min(BLAST_DAMAGE_MAX, BLAST_DAMAGE_BASE + BLAST_DAMAGE_SCALE * volatiles);
    this.blasts.push(x, y, r);
    // Collect first, then damage: a chain of exploding depots mustn't change who this blast hits.
    const hit: number[] = [];
    for (let j = 0; j < this.count; j++) {
      if (!this.alive[j]) continue;
      const dx = this.x[j]! - x, dy = this.y[j]! - y;
      if (dx * dx + dy * dy <= r * r) hit.push(j);
    }
    for (const j of hit) {
      const dx = this.x[j]! - x, dy = this.y[j]! - y;
      this.damage(j, dmg * (1 - Math.sqrt(dx * dx + dy * dy) / r));
    }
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
  mix(b.energy);
  mix(b.charge);
  for (const arr of [b.raw, b.stock]) {
    const words = new Uint32Array(arr.buffer, 0, b.count * MATERIAL_COUNT * 2);
    for (let k = 0; k < words.length; k++) h = Math.imul(h ^ words[k]!, 0x01000193);
  }
  for (let i = 0; i < b.count; i++) h = Math.imul(h ^ b.rawSource[i]!, 0x01000193);
  h = Math.imul(h ^ b.refineTarget[0] ^ (b.refineTarget[1] << 4), 0x01000193);
  for (let i = 0; i < b.count; i++) h = Math.imul(h ^ b.alive[i]! ^ (b.gid[i]! << 1) ^ ((b.exitEdge[i]! + 1) << 24), 0x01000193);
  for (const p of [0, 1] as const) {
    h = Math.imul(h ^ (b.hasWaypoint[p] ? 1 : 0), 0x01000193);
    const w = new Uint32Array(new Float64Array([b.waypointX[p], b.waypointY[p], b.steerX[p], b.steerY[p], b.mark[p]]).buffer);
    for (const v of w) h = Math.imul(h ^ v, 0x01000193);
  }
  return h >>> 0;
}
