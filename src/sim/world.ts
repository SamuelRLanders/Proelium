import { EDGE_NORMALS, makeArena } from "./arena";
import { generateBodies, MATERIAL_COUNT, MATERIALS, type Body, type Material } from "./bodies";
import { TICK_RATE } from "./constants";
import { botEntry, botFleet } from "./bots";
import { emptyFleet, parseFleet, type Fleet } from "./fleet";
import { CLASS_INDEX, fleetFormation, HexSim, MAX_DOCKS, PLAYER, type HexSave, type Input, type ShipPlacement } from "./hexSim";
import { coordKey, edgeToward, hexSeed, neighbor, ring, type HexCoord } from "./map";
import type { Programs } from "./programs";
import { ShipRegistry } from "./registry";
import { Rng } from "./rng";
import { clonePlain, SAVE_VERSION } from "./save";
import { FLEET_CLASS_IDS, SHIP_CLASS_IDS, SHIP_CLASSES, type FleetClassId } from "./shipClasses";

export type { HexCoord } from "./map";

/**
 * The world sim: owns the global tick, the ship registry and the arena of every hex that has
 * ships in it, on an endless hex map (map.ts). It routes each scheduled input to the world or to
 * one hex, and carries ships across edges: a ship that leaves a hex enters the neighbour beyond
 * that edge, whose arena starts being simulated if it wasn't. A hex with no ships left stops
 * being simulated.
 *
 * Connection: a hex where the player has ships is connected if a chain of such hexes, each next
 * to the last, links it to the flagship's hex. Ships in other hexes are cut off: the player can't
 * order them (inputs and moves for their hex are ignored) and they keep doing what they were doing.
 * While the flagship is gone, nothing is connected.
 *
 * Phases: the phase advances when none of the player's connected ships (flagship included) is in
 * any hex they held when the phase began; then the hexes they hold become the new phase's. So the
 * player has to move their whole territory on. (Bot fleets will arrive at each phase change.)
 *
 * Flagship recovery: once the player's flagship has been gone RECOVERY_TICKS, a RecoverCommand
 * brings a new one back in any hex where they still have ships. If they have none anywhere, it
 * recovers by itself, alone, in the nearest hex with no ships, counting from where it fell.
 *
 * Deterministic like the hexes: each step applies the world's own inputs for the tick, steps
 * every hex in a fixed order (the order they started being simulated), then moves the ships that
 * left a hex into their new ones, in that same order, then updates connection and the phase. A
 * replay is the setup plus `inputLog`.
 */

/** An input for one hex's arena: a hex input plus the hex it goes to. Applied at `tick`. */
export type HexInput = Input & { to: HexCoord };

/** Steers the player's flagship, wherever it is (see SteerInput). */
export interface SteerCommand {
  to: "world";
  kind: "steer";
  tick: number;
  player: number;
  dx: number;
  dy: number;
}

/**
 * Orders ships in hex `from` to the neighbouring hex `dest`: they fly to the edge facing it and
 * cross. `ships` says how many of each class go (the ones nearest that edge go first; asking for
 * more than there are sends them all); null sends every ship there but the flagship, which is
 * flown, not ordered. Ships already on their way elsewhere can be redirected this way.
 */
export interface MoveCommand {
  to: "world";
  kind: "move";
  tick: number;
  player: number;
  from: HexCoord;
  dest: HexCoord;
  ships: Partial<Record<FleetClassId, number>> | null;
}

/** Cancels every move ordered for the player's ships in hex `from`: they stay. */
export interface RecallCommand {
  to: "world";
  kind: "recall";
  tick: number;
  player: number;
  from: HexCoord;
}

/**
 * Brings the player's lost flagship back at the centre of hex `at`, where they must still have
 * ships. Only once it has been gone RECOVERY_TICKS.
 */
export interface RecoverCommand {
  to: "world";
  kind: "recover";
  tick: number;
  player: number;
  at: HexCoord;
}

/**
 * Builds a ship of class `classId` next to the player's flagship, paid for (BuildCost in
 * shipClasses.ts) from the depots connected to it. Refused if they can't afford it, if the class
 * isn't unlocked yet, or for a charging dock when the hex already has MAX_DOCKS.
 */
export interface BuildCommand {
  to: "world";
  kind: "build";
  tick: number;
  player: number;
  classId: FleetClassId;
}

/**
 * Debug: drops a random bot fleet worth `points` into hex `at`, flying in through one of its
 * edges. Bots aren't in play yet (DESIGN.md); this is for trying battles.
 */
export interface DebugBotsCommand {
  to: "world";
  kind: "debugBots";
  tick: number;
  player: number;
  at: HexCoord;
  points: number;
}

/** Inputs the world handles itself, addressed `to: "world"`. */
export type WorldCommand = SteerCommand | MoveCommand | RecallCommand | RecoverCommand | BuildCommand | DebugBotsCommand;

/** Every input the sim takes, each scheduled for a tick and addressed to the world or a hex. */
export type ScheduledInput = WorldCommand | HexInput;

export interface WorldSetup {
  seed: number;
  /** Every arena's size: centre to vertex, world units. */
  radius: number;
  /** The player's fleet, in formation around their flagship at the centre of hex (0, 0). */
  playerFleet: Fleet;
  /** Behavior programs for some ship classes, in every hex. */
  programs?: Programs;
  /** More ships placed at the start, per hex (tests; later, bot fleets). */
  ships?: { at: HexCoord; ships: ShipPlacement[] }[];
  /** Resources the player starts with, in their depots at home (as much as fits). */
  stores?: Cost;
  /** Energy a move costs per unit of ship mass; MOVE_ENERGY unless set (tests set 0 for free moves). */
  moveEnergy?: number;
}

/**
 * A game saved between two ticks (see World.save): everything needed to carry on exactly. Not the
 * input log: after loading, `inputLog` holds the inputs since, so a replay of the loaded game is
 * this save plus that log.
 */
export interface WorldSave {
  version: number;
  seed: number;
  radius: number;
  programs?: Programs;
  moveEnergy: number;
  tick: number;
  steer: [[number, number], [number, number]];
  phase: number;
  phaseStartTick: number;
  phaseHexes: HexCoord[];
  flagshipLostTick: number;
  flagshipAt: HexCoord;
  unlocked: [FleetClassId[], FleetClassId[]];
  built: [number, number];
  visits: [string, number][];
  /** Every hex generated so far, in the order generated, with its bodies as they are now. */
  contents: { at: HexCoord; bodies: Body[] }[];
  nextBodyId: number;
  nextHexId: number;
  pending: ScheduledInput[];
  registry: { count: number; hexes: Int32Array; slots: Int32Array };
  /** Every simulated hex, in step order, with the drain network the world last gave it. */
  hexes: { at: HexCoord; network: [number, number]; hex: HexSave }[];
}

/** An amount of resources: energy and refined materials. */
export type Cost = { energy?: number } & Partial<Record<Material, number>>;

/** What a new game starts with in its depots (see DESIGN.md: Milestone 3, starting kit). */
export const STARTING_STORES: Cost = { energy: 1000, metals: 300 };

/** Energy a move costs per unit of mass of each ship sent (a fighter is 1, a depot 4). */
export const MOVE_ENERGY = 5;

/** Classes that can't be built until discovered (DESIGN.md: Milestone 3, rammers). */
export const LOCKED_AT_START: readonly FleetClassId[] = ["rammer"];

/** The hex the player starts in. */
export const HOME: HexCoord = { q: 0, r: 0 };

/** How long a destroyed flagship takes before it can recover: 10 s. */
export const RECOVERY_TICKS = 10 * TICK_RATE;

/** What the player knows about one hex where they have ships (see World.summary). */
export interface HexSummary {
  at: HexCoord;
  /** Connected to the flagship. A cut-off hex shows only that the player's ships are there. */
  connected: boolean;
  /** How many of the player's ships of each class are here (classes with none left out; not the flagship); null when cut off. */
  ships: Partial<Record<FleetClassId, number>> | null;
  /** Solar energy in the player's depots here; null when cut off. */
  energy: number | null;
  /** Refined stock of each material (MATERIALS order) and raw mix (all together) in the player's depots here; null when cut off. */
  materials: number[] | null;
  raw: number | null;
  /** The material the player's refineries here make (an index into MATERIALS), or null if they have none here (or it's cut off). */
  refineTarget: number | null;
  /** The player's ships here that want to recharge, and those out of charge (drifting); null when cut off. */
  lowCharge: number | null;
  depleted: number | null;
  /** How many of the player's ships here are on their way out through each edge (0-5); null when cut off. */
  outbound: number[] | null;
  /** Enemy ships here; null when cut off. */
  enemies: number | null;
  /** A battle is on here (only known when connected). */
  battle: boolean;
  /** The flagship is here. */
  flagship: boolean;
}

/** What's in a hex the player has been to: its bodies as they are now. */
export interface KnownHex {
  at: HexCoord;
  bodies: Pick<Body, "id" | "kind" | "type" | "amount" | "total" | "mix">[];
}

/** The player's view of the world, for the HUD and the map. */
export interface WorldSummary {
  tick: number;
  phase: number;
  /** Every hex where the player has ships, in step order. */
  hexes: HexSummary[];
  /** The hexes held when the phase began: the phase advances once none of them is connected. */
  phaseHexes: HexCoord[];
  /** While the flagship is lost: ticks until it can recover (0: now). -1 while it's alive. */
  recoverIn: number;
  /** Every hex the player has been to, with what's in it. */
  known: KnownHex[];
  /** What the player can spend: everything in depots in contact with the flagship. */
  stores: Stores;
  /** Every class that can be built, with why it can't be built now (see `cantBuild`), or null if it can. */
  build: Partial<Record<FleetClassId, string | null>>;
  /** Energy a move costs per unit of ship mass. */
  moveEnergy: number;
}

/** Resources in depots. */
export interface Stores {
  energy: number;
  /** How much energy those depots could hold. */
  energyCapacity: number;
  /** Refined stock of each material (MATERIALS order): what can be spent. */
  materials: number[];
  /** Raw mix waiting to be refined, all materials together. */
  raw: number;
  /** How much material (raw and refined together) those depots could hold. */
  materialCapacity: number;
}

/** How much energy a ship of class index `cls` can hold (0 unless it's a solar depot). */
function energyCapacity(cls: number): number {
  const s = SHIP_CLASSES[SHIP_CLASS_IDS[cls]!]!.storage;
  return s?.of === "energy" ? s.capacity : 0;
}

/** How much material a ship of class index `cls` can hold (0 unless it's a material depot). */
function materialCapacity(cls: number): number {
  const s = SHIP_CLASSES[SHIP_CLASS_IDS[cls]!]!.storage;
  return s?.of === "materials" ? s.capacity : 0;
}

export class World {
  /** The next tick to run, shared by every hex. */
  tick = 0;
  readonly seed: number;
  readonly radius: number;
  readonly registry = new ShipRegistry();
  /** The arena of every simulated hex, in the order they're stepped. */
  readonly hexes: HexSim[] = [];
  /** Each simulated hex's map position, matching `hexes`. */
  readonly coords: HexCoord[] = [];
  /** Every input applied so far, in the order applied. Setup + this list is a full replay. */
  readonly inputLog: ScheduledInput[] = [];
  /** Each player's flagship steering, kept here so it carries over when the flagship changes hex. */
  readonly steer: [[number, number], [number, number]] = [[0, 0], [0, 0]];
  /** The current phase, from 1. */
  phase = 1;
  /** Tick the current phase began. */
  phaseStartTick = 0;
  /** The hexes the player held (with connected ships) when the current phase began. */
  phaseHexes: HexCoord[] = [];
  /** The tick the player's flagship was destroyed, or -1 while they have one. */
  flagshipLostTick = -1;
  /** The hex the player's flagship was last in (where it fell, while it's lost). */
  flagshipAt: HexCoord = HOME;
  /** Energy a move costs per unit of mass (see MOVE_ENERGY). */
  readonly moveEnergy: number;
  /** The classes each side can build. */
  readonly unlocked: [Set<FleetClassId>, Set<FleetClassId>];
  /** How many ships each side has built, for spreading them around the flagship. */
  private built: [number, number] = [0, 0];

  /** Keys of the hexes whose player ships are connected to the flagship. */
  private connected = new Set<string>();

  private readonly byKey = new Map<string, HexSim>();
  /** How many times each hex has started being simulated (for its seed). */
  private readonly visits = new Map<string, number>();
  /** The bodies of every hex generated so far, by coordinate key, kept as harvesting leaves them. */
  private readonly contents = new Map<string, { at: HexCoord; bodies: Body[] }>();
  private nextBodyId = 0;
  private nextHexId = 0;
  private readonly programs: Programs | undefined;
  private pending: ScheduledInput[] = [];

  /** A new game from `setup`; or, with `save` (see World.load), the saved game, and `setup` only gives seed, radius, programs and move cost. */
  constructor(setup: WorldSetup, save?: WorldSave) {
    this.seed = setup.seed >>> 0;
    this.radius = setup.radius;
    this.programs = setup.programs;
    this.moveEnergy = Math.max(0, setup.moveEnergy ?? MOVE_ENERGY);
    const buildable = () => new Set(FLEET_CLASS_IDS.filter((id) => SHIP_CLASSES[id].buildCost && !LOCKED_AT_START.includes(id)));
    this.unlocked = [buildable(), buildable()];
    if (save) {
      this.restore(save);
      return;
    }
    const arena = makeArena(this.radius);
    const fleet = parseFleet(setup.playerFleet) ?? emptyFleet();
    const placed = new Map<string, { at: HexCoord; ships: ShipPlacement[] }>();
    placed.set(coordKey(HOME), { at: HOME, ships: fleetFormation(fleet, arena.cx, arena.cy) });
    for (const { at, ships } of setup.ships ?? []) {
      const entry = placed.get(coordKey(at)) ?? { at: { q: at.q, r: at.r }, ships: [] };
      entry.ships.push(...ships);
      placed.set(coordKey(at), entry);
    }
    for (const { at, ships } of placed.values()) this.openHex(at, this.tick, ships);
    this.fill(this.hexAt(HOME)!, PLAYER, setup.stores ?? {});
    this.trackFlagship();
    this.updateConnection();
    this.phaseHexes = this.heldHexes();
  }

  /** The game as it is between ticks, to carry on later with World.load. Copies: the world can keep running. */
  save(): WorldSave {
    const at = (c: HexCoord) => ({ q: c.q, r: c.r });
    return {
      version: SAVE_VERSION,
      seed: this.seed,
      radius: this.radius,
      ...(this.programs ? { programs: clonePlain(this.programs) } : {}),
      moveEnergy: this.moveEnergy,
      tick: this.tick,
      steer: [[...this.steer[0]], [...this.steer[1]]],
      phase: this.phase,
      phaseStartTick: this.phaseStartTick,
      phaseHexes: this.phaseHexes.map(at),
      flagshipLostTick: this.flagshipLostTick,
      flagshipAt: at(this.flagshipAt),
      unlocked: [[...this.unlocked[0]], [...this.unlocked[1]]],
      built: [...this.built],
      visits: [...this.visits.entries()],
      contents: [...this.contents.values()].map((c) => ({ at: at(c.at), bodies: clonePlain(c.bodies) })),
      nextBodyId: this.nextBodyId,
      nextHexId: this.nextHexId,
      pending: clonePlain(this.pending),
      registry: this.registry.save(),
      hexes: this.hexes.map((hex, h) => ({ at: at(this.coords[h]!), network: [...hex.network], hex: hex.save() })),
    };
  }

  /** The game `save` holds, ready to step on from where it was. Throws if it isn't a save this version can read. */
  static load(save: WorldSave): World {
    if (!save || typeof save !== "object" || save.version !== SAVE_VERSION) {
      throw new Error(`can't read this save (version ${save?.version}, expected ${SAVE_VERSION})`);
    }
    return new World({ seed: save.seed, radius: save.radius, playerFleet: emptyFleet(), programs: save.programs, moveEnergy: save.moveEnergy }, save);
  }

  private restore(s: WorldSave): void {
    this.tick = s.tick;
    for (const p of [0, 1] as const) {
      this.steer[p][0] = s.steer[p][0];
      this.steer[p][1] = s.steer[p][1];
      this.unlocked[p].clear();
      for (const id of s.unlocked[p]) if (FLEET_CLASS_IDS.includes(id)) this.unlocked[p].add(id);
      this.built[p] = s.built[p];
    }
    this.phase = s.phase;
    this.phaseStartTick = s.phaseStartTick;
    this.phaseHexes = s.phaseHexes.map((at) => ({ q: at.q, r: at.r }));
    this.flagshipLostTick = s.flagshipLostTick;
    this.flagshipAt = { q: s.flagshipAt.q, r: s.flagshipAt.r };
    for (const [key, n] of s.visits) this.visits.set(key, n);
    for (const c of s.contents) this.contents.set(coordKey(c.at), { at: { q: c.at.q, r: c.at.r }, bodies: clonePlain(c.bodies) });
    this.nextBodyId = s.nextBodyId;
    this.nextHexId = s.nextHexId;
    this.pending = clonePlain(s.pending);
    this.registry.load(s.registry);
    for (const { at, network, hex: hs } of s.hexes) {
      const hex = new HexSim(
        { seed: 0, radius: this.radius, startTick: hs.startTick, programs: this.programs, bodies: this.bodiesAt(at) },
        this.registry,
        hs.hexId,
      );
      hex.load(hs);
      hex.network[0] = network[0];
      hex.network[1] = network[1];
      this.attach(hex, at);
    }
    this.updateConnection();
  }

  /** Puts resources into a side's depots in a hex, the first with room first; what doesn't fit is lost. */
  private fill(hex: HexSim, p: 0 | 1, stores: Cost): void {
    let energy = Math.max(0, Number(stores.energy) || 0);
    const materials = MATERIALS.map((m) => Math.max(0, Number(stores[m]) || 0));
    for (let i = 0; i < hex.count; i++) {
      if (!hex.alive[i] || hex.team[i] !== p) continue;
      const put = Math.min(energy, energyCapacity(hex.cls[i]!) - hex.energy[i]!);
      if (put > 0) {
        hex.energy[i]! += put;
        energy -= put;
      }
      for (let k = 0; k < MATERIAL_COUNT; k++) {
        const room = materialCapacity(hex.cls[i]!) - hex.held(i);
        const m = Math.min(materials[k]!, room);
        if (m <= 0) continue;
        hex.stock[i * MATERIAL_COUNT + k]! += m;
        materials[k]! -= m;
      }
    }
  }

  /**
   * The hexes whose depots a player can draw on from hex `at`: every connected hex if `at` is
   * connected, else only `at` itself (cut-off stores can't be spent elsewhere). In step order.
   */
  private pool(p: 0 | 1, at: HexCoord): HexSim[] {
    if (this.isConnected(at)) return this.hexes.filter((h, k) => this.connected.has(coordKey(this.coords[k]!)) && h.aliveCount[p] > 0);
    const hex = this.hexAt(at);
    return hex ? [hex] : [];
  }

  /** What's in a list of hexes' depots of one side. */
  private storesIn(p: 0 | 1, hexes: HexSim[]): Stores {
    const out: Stores = { energy: 0, energyCapacity: 0, materials: MATERIALS.map(() => 0), raw: 0, materialCapacity: 0 };
    for (const hex of hexes) {
      for (let i = 0; i < hex.count; i++) {
        if (!hex.alive[i] || hex.team[i] !== p) continue;
        out.energy += hex.energy[i]!;
        out.energyCapacity += energyCapacity(hex.cls[i]!);
        const cap = materialCapacity(hex.cls[i]!);
        if (cap <= 0) continue;
        out.materialCapacity += cap;
        out.raw += hex.rawHeld(i);
        for (let k = 0; k < MATERIAL_COUNT; k++) out.materials[k]! += hex.stock[i * MATERIAL_COUNT + k]!;
      }
    }
    return out;
  }

  /** What a player can spend: everything in their depots connected to the flagship (nothing while it's lost). */
  stores(p: 0 | 1 = PLAYER): Stores {
    const f = this.flagshipHex(p);
    return this.storesIn(p, f ? this.pool(p, this.coordOf(f)) : []);
  }

  /** Whether the depots hex `at` can draw on (see `pool`) hold at least `cost`. */
  canAfford(p: 0 | 1, at: HexCoord, cost: Cost): boolean {
    const have = this.storesIn(p, this.pool(p, at));
    if (!(have.energy >= (cost.energy ?? 0))) return false;
    return MATERIALS.every((m, k) => have.materials[k]! >= (cost[m] ?? 0));
  }

  /**
   * Takes `cost` from the depots hex `at` can draw on (see `pool`), in step order and then slot
   * order. If they don't hold all of it, takes nothing and returns false.
   */
  spend(p: 0 | 1, at: HexCoord, cost: Cost): boolean {
    const amounts = [cost.energy ?? 0, ...MATERIALS.map((m) => cost[m] ?? 0)];
    if (amounts.some((a) => !(a >= 0)) || !this.canAfford(p, at, cost)) return false;
    let energy = amounts[0]!;
    const materials = amounts.slice(1);
    for (const hex of this.pool(p, at)) {
      for (let i = 0; i < hex.count; i++) {
        if (!hex.alive[i] || hex.team[i] !== p) continue;
        const take = Math.min(energy, hex.energy[i]!);
        hex.energy[i]! -= take;
        energy -= take;
        for (let k = 0; k < MATERIAL_COUNT; k++) {
          const o = i * MATERIAL_COUNT + k;
          const m = Math.min(materials[k]!, hex.stock[o]!);
          hex.stock[o]! -= m;
          materials[k]! -= m;
        }
      }
    }
    return true;
  }

  /** Takes `amount` energy from the depots hex `at` can draw on (see `spend`). */
  spendEnergy(p: 0 | 1, at: HexCoord, amount: number): boolean {
    return this.spend(p, at, { energy: amount });
  }

  /** Whether the player's ships in hex `at` are connected to the flagship (see the class comment). */
  isConnected(at: HexCoord): boolean {
    return this.connected.has(coordKey(at));
  }

  /** The hexes where the player has connected ships, in step order. */
  heldHexes(): HexCoord[] {
    return this.coords.filter((at) => this.connected.has(coordKey(at))).map((at) => ({ q: at.q, r: at.r }));
  }

  /** The arena of the hex at `at`, or undefined if that hex isn't simulated (no ships in it). */
  hexAt(at: HexCoord): HexSim | undefined {
    return this.byKey.get(coordKey(at));
  }

  /**
   * The stars and planets of the hex at `at`, generated the first time anyone asks (from the world
   * seed and the coordinates, so the order doesn't matter), then kept as harvesting leaves them.
   */
  bodiesAt(at: HexCoord): Body[] {
    const key = coordKey(at);
    let entry = this.contents.get(key);
    if (!entry) {
      const bodies = generateBodies(this.seed, at, this.radius, at.q === HOME.q && at.r === HOME.r);
      for (const b of bodies) b.id = this.nextBodyId++;
      entry = { at: { q: at.q, r: at.r }, bodies };
      this.contents.set(key, entry);
    }
    return entry.bodies;
  }

  /** The bodies of the hex at `at` if it has been generated (visited), else undefined. */
  knownBodies(at: HexCoord): Body[] | undefined {
    return this.contents.get(coordKey(at))?.bodies;
  }

  /** Where the hex with this arena is. */
  coordOf(hex: HexSim): HexCoord {
    return this.coords[this.hexes.indexOf(hex)]!;
  }

  /** The hex the player's flagship is in, or undefined while it has none. */
  flagshipHex(player = PLAYER): HexSim | undefined {
    return this.hexes.find((h) => h.flagship[player as 0 | 1] >= 0);
  }

  /**
   * Schedules an input. Inputs for the same tick apply in the order they were queued (world
   * inputs before hex inputs). One for a hex that isn't simulated when its tick comes is dropped.
   */
  queue(input: ScheduledInput): void {
    if (input.tick < this.tick) throw new Error(`input for past tick ${input.tick} (now ${this.tick})`);
    let i = this.pending.length;
    while (i > 0 && this.pending[i - 1]!.tick > input.tick) i--;
    this.pending.splice(i, 0, input);
  }

  step(): void {
    // Apply this tick's world commands, and hand hex inputs to their hexes. Each hex applies its
    // own when it steps, so a hex input never takes effect before the world inputs of the same tick.
    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      if (input.to === "world") {
        if (this.command(input)) this.inputLog.push(input);
      } else {
        // Cut-off hexes take no orders.
        if (this.isConnected(input.to)) this.hexAt(input.to)?.queue(input);
      }
    }

    for (const hex of this.hexes) {
      const logged = hex.inputLog.length;
      hex.step();
      // The hex logs the inputs that changed something: these are the world's own objects.
      for (let k = logged; k < hex.inputLog.length; k++) this.inputLog.push(hex.inputLog[k] as HexInput);
    }

    // Ships that left a hex enter the neighbour beyond the edge they crossed. Hexes opened here
    // are stepped from the next tick, after the ones already running.
    const count = this.hexes.length;
    for (let h = 0; h < count; h++) {
      const from = this.coords[h]!;
      for (const ship of this.hexes[h]!.departures) {
        const at = neighbor(from, ship.edge);
        const dest = this.hexAt(at) ?? this.openHex(at, this.tick + 1, []);
        dest.arrive(ship);
        if (ship.flagship) dest.setSteer(ship.team as 0 | 1, ...this.steer[ship.team as 0 | 1]!);
      }
    }

    // Hexes left empty stop being simulated.
    for (let h = this.hexes.length - 1; h >= 0; h--) {
      if (this.hexes[h]!.ships > 0) continue;
      this.byKey.delete(coordKey(this.coords[h]!));
      this.hexes.splice(h, 1);
      this.coords.splice(h, 1);
    }

    this.trackFlagship();
    this.autoRecover();
    this.updateConnection();
    this.updateNetworks();
    this.checkPhase();
    this.tick++;
  }

  /**
   * Sets each hex's player network size for drain: every charged ship connected to the flagship
   * is one network; a cut-off hex is a network of its own.
   */
  private updateNetworks(): void {
    const counts = this.hexes.map((hex) => {
      let n = 0;
      for (let i = 0; i < hex.count; i++) if (hex.alive[i] && hex.team[i] === PLAYER && hex.charge[i]! > 0) n++;
      return n;
    });
    let linked = 0;
    for (let h = 0; h < this.hexes.length; h++) if (this.connected.has(coordKey(this.coords[h]!))) linked += counts[h]!;
    for (let h = 0; h < this.hexes.length; h++) {
      this.hexes[h]!.network[PLAYER] = this.connected.has(coordKey(this.coords[h]!)) ? linked : counts[h]!;
    }
  }

  /**
   * Gives a dock in hex `at` up to `amount` energy from the depots it can draw on (see `pool`),
   * in step order. Returns how much it gave. Other sides use their own depots in the hex.
   */
  private drawEnergy(p: 0 | 1, at: HexCoord, amount: number): number {
    if (p !== PLAYER) return this.hexAt(at)?.drawOwnEnergy(p, amount) ?? 0;
    let left = amount;
    for (const hex of this.pool(p, at)) {
      if (left <= 0) break;
      left -= hex.drawOwnEnergy(p, left);
    }
    return amount - left;
  }

  /** The player's view of the world (see WorldSummary). */
  summary(p: 0 | 1 = PLAYER): WorldSummary {
    const hexes: HexSummary[] = [];
    for (let h = 0; h < this.hexes.length; h++) {
      const hex = this.hexes[h]!;
      if (hex.aliveCount[p] === 0) continue;
      const at = this.coords[h]!;
      const connected = this.isConnected(at);
      let ships: Partial<Record<FleetClassId, number>> | null = null;
      let outbound: number[] | null = null;
      let energy: number | null = null;
      let lowCharge: number | null = null, depleted: number | null = null;
      let materials: number[] | null = null, raw: number | null = null;
      if (connected) {
        const st = this.storesIn(p, [hex]);
        materials = st.materials;
        raw = st.raw;
        ships = {};
        outbound = [0, 0, 0, 0, 0, 0];
        energy = 0;
        lowCharge = 0;
        depleted = 0;
        for (let i = 0; i < hex.count; i++) {
          if (!hex.alive[i] || hex.team[i] !== p) continue;
          const id = SHIP_CLASS_IDS[hex.cls[i]!]!;
          if (id !== "flagship") ships[id] = (ships[id] ?? 0) + 1;
          if (hex.exitEdge[i]! >= 0) outbound[hex.exitEdge[i]!]!++;
          energy += hex.energy[i]!;
          if (SHIP_CLASSES[id].charge) {
            if (hex.charge[i]! <= 0) depleted++;
            else if (hex.recharging[i]) lowCharge++;
          }
        }
      }
      hexes.push({
        at: { q: at.q, r: at.r },
        connected,
        ships,
        energy,
        materials,
        raw,
        refineTarget: connected && (ships?.refinery ?? 0) > 0 ? hex.refineTarget[p] : null,
        lowCharge,
        depleted,
        outbound,
        enemies: connected ? hex.aliveCount[1 - p]! : null,
        battle: connected && hex.battle,
        flagship: hex.flagship[p] >= 0,
      });
    }
    const lost = p === PLAYER ? this.flagshipLostTick : -1;
    return {
      tick: this.tick,
      phase: this.phase,
      hexes,
      phaseHexes: this.phaseHexes.map((at) => ({ q: at.q, r: at.r })),
      recoverIn: lost < 0 ? -1 : Math.max(0, lost + RECOVERY_TICKS - this.tick),
      stores: this.stores(p),
      build: Object.fromEntries(FLEET_CLASS_IDS.filter((id) => SHIP_CLASSES[id].buildCost).map((id) => [id, this.cantBuild(p, id)])),
      moveEnergy: this.moveEnergy,
      known: [...this.contents.values()].map(({ at, bodies }) => ({
        at: { q: at.q, r: at.r },
        bodies: bodies.map(({ id, kind, type, amount, total, mix }) => ({ id, kind, type, amount, total, mix: [...mix] })),
      })),
    };
  }

  /** Notes where the player's flagship is, and when it's lost. */
  private trackFlagship(): void {
    const hex = this.flagshipHex(PLAYER);
    if (hex) {
      this.flagshipAt = this.coordOf(hex);
      this.flagshipLostTick = -1;
    } else if (this.flagshipLostTick < 0) {
      this.flagshipLostTick = this.tick;
    }
  }

  /** Whether the player's lost flagship has waited long enough to recover. */
  private canRecover(): boolean {
    return this.flagshipLostTick >= 0 && this.tick >= this.flagshipLostTick + RECOVERY_TICKS;
  }

  /** With no ships left anywhere, the player's flagship recovers alone in the nearest empty hex. */
  private autoRecover(): void {
    if (!this.canRecover() || this.hexes.some((h) => h.aliveCount[PLAYER] > 0)) return;
    for (let n = 0; ; n++) {
      const at = ring(this.flagshipAt, n).find((c) => !this.hexAt(c));
      if (!at) continue;
      const a = makeArena(this.radius);
      this.openHex(at, this.tick + 1, [{ team: PLAYER, classId: "flagship", x: a.cx, y: a.cy }]);
      this.trackFlagship();
      return;
    }
  }

  /** Works out which hexes are connected: a flood fill over the player's hexes from the flagship's. */
  private updateConnection(p: 0 | 1 = PLAYER): void {
    const connected = new Set<string>();
    const start = this.flagshipHex(p);
    if (start) {
      const queue = [this.coordOf(start)];
      connected.add(coordKey(queue[0]!));
      while (queue.length > 0) {
        const at = queue.shift()!;
        for (let k = 0; k < 6; k++) {
          const n = neighbor(at, k);
          const key = coordKey(n);
          if (connected.has(key) || (this.byKey.get(key)?.aliveCount[p] ?? 0) === 0) continue;
          connected.add(key);
          queue.push(n);
        }
      }
    }
    this.connected = connected;
  }

  /** Advances the phase once no connected ship is left in a hex held when it began. */
  private checkPhase(): void {
    if (!this.flagshipHex()) return; // nothing is connected while the flagship is gone
    for (const at of this.phaseHexes) if (this.isConnected(at)) return;
    this.phase++;
    this.phaseStartTick = this.tick + 1;
    this.phaseHexes = this.heldHexes();
  }

  /** Applies a world command. Returns whether it changed anything (only those are logged). */
  private command(c: WorldCommand): boolean {
    const p = c.player;
    if (p !== 0 && p !== 1) return false;
    switch (c.kind) {
      case "steer": {
        if (!Number.isFinite(c.dx) || !Number.isFinite(c.dy)) return false;
        const l = Math.sqrt(c.dx * c.dx + c.dy * c.dy);
        const sx = l > 1e-9 ? c.dx / l : 0, sy = l > 1e-9 ? c.dy / l : 0;
        const s = this.steer[p];
        if (s[0] === sx && s[1] === sy) return false;
        s[0] = sx;
        s[1] = sy;
        this.flagshipHex(p)?.setSteer(p, sx, sy);
        return true;
      }
      case "move":
        return this.move(p, c.from, c.dest, c.ships);
      case "recover": {
        if (p !== PLAYER || !this.canRecover() || !c.at) return false;
        const hex = this.hexAt(c.at);
        if (!hex || hex.aliveCount[p] === 0) return false;
        if (hex.spawn(p, "flagship", hex.arena.cx, hex.arena.cy) < 0) return false;
        hex.setSteer(p, ...this.steer[p]);
        this.trackFlagship();
        return true;
      }
      case "build":
        return this.build(p, c.classId);
      case "debugBots": {
        if (!c.at || !Number.isFinite(c.points) || c.points <= 0) return false;
        const rng = new Rng(hexSeed(this.seed ^ 0x2545f491, c.at, this.tick));
        const ships = botEntry(rng, makeArena(this.radius), botFleet(rng, Math.min(c.points, 500)));
        const hex = this.hexAt(c.at);
        if (!hex) {
          this.openHex(c.at, this.tick + 1, ships);
          return true;
        }
        let any = false;
        for (const s of ships) if (hex.spawn(s.team, s.classId, s.x, s.y) >= 0) any = true;
        return any;
      }
      case "recall": {
        const hex = this.isConnected(c.from) ? this.hexAt(c.from) : undefined;
        if (!hex) return false;
        let any = false;
        for (let i = 0; i < hex.count; i++) if (hex.alive[i] && hex.team[i] === p && hex.sendToEdge(i, -1)) any = true;
        return any;
      }
      default:
        return false;
    }
  }

  /** Why the player can't build a ship of this class now, or null if they can (see BuildCommand). */
  cantBuild(p: 0 | 1, id: FleetClassId): string | null {
    const cost = SHIP_CLASSES[id]?.buildCost;
    if (!cost) return "can't be built";
    if (!this.unlocked[p].has(id)) return "not discovered";
    const hex = this.flagshipHex(p);
    if (!hex) return "no flagship";
    if (id === "chargingDock" && this.countIn(hex, p, id) >= MAX_DOCKS) return `at most ${MAX_DOCKS} per hex`;
    if (!this.canAfford(p, this.coordOf(hex), cost)) return "can't afford";
    return null;
  }

  /** Builds a ship next to the flagship (see BuildCommand). Returns whether it was built. */
  private build(p: 0 | 1, id: FleetClassId): boolean {
    if (typeof id !== "string" || !FLEET_CLASS_IDS.includes(id) || this.cantBuild(p, id) !== null) return false;
    const hex = this.flagshipHex(p)!;
    const f = hex.flagship[p];
    // Around the flagship, each new ship a sixth of a turn on from the last, separation does the rest.
    const k = this.built[p]++;
    const [nx, ny] = EDGE_NORMALS[k % 6]!;
    const d = SHIP_CLASSES.flagship.radius + SHIP_CLASSES[id].radius + 20 + 15 * (Math.floor(k / 6) % 4);
    if (hex.spawn(p, id, hex.x[f]! + nx * d, hex.y[f]! + ny * d) < 0) {
      this.built[p]--;
      return false;
    }
    this.spend(p, this.coordOf(hex), SHIP_CLASSES[id].buildCost!);
    return true;
  }

  private countIn(hex: HexSim, p: 0 | 1, id: FleetClassId): number {
    const c = CLASS_INDEX[id];
    let n = 0;
    for (let i = 0; i < hex.count; i++) if (hex.alive[i] && hex.team[i] === p && hex.cls[i] === c) n++;
    return n;
  }

  /**
   * Sends ships from one hex to a neighbouring one (see MoveCommand), paying MOVE_ENERGY per unit
   * of mass for each ship that wasn't already moving (redirected ones have paid). If the depots
   * the hex draws on can't pay for them all, none go. Returns whether any were sent.
   */
  private move(p: 0 | 1, from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]): boolean {
    const picks = this.movePicks(p, from, dest, ships);
    if (!picks) return false;
    const { hex, edge, slots } = picks;
    const cost = this.moveEnergy * slots.reduce((sum, i) => sum + (hex.exitEdge[i]! < 0 ? SHIP_CLASSES[SHIP_CLASS_IDS[hex.cls[i]!]!].mass : 0), 0);
    if (cost > 0 && !this.spend(p, from, { energy: cost })) return false;
    let any = false;
    for (const i of slots) if (hex.sendToEdge(i, edge)) any = true;
    return any;
  }

  /** What a move would cost in energy (see `move`), or 0 if it would send nothing. */
  moveCost(p: 0 | 1, from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]): number {
    const picks = this.movePicks(p, from, dest, ships);
    if (!picks) return 0;
    const { hex, slots } = picks;
    return this.moveEnergy * slots.reduce((sum, i) => sum + (hex.exitEdge[i]! < 0 ? SHIP_CLASSES[SHIP_CLASS_IDS[hex.cls[i]!]!].mass : 0), 0);
  }

  /** The ships a move would send: per class, the ones nearest the edge not already headed for it. */
  private movePicks(p: 0 | 1, from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]): { hex: HexSim; edge: number; slots: number[] } | undefined {
    const hex = from && dest && this.isConnected(from) ? this.hexAt(from) : undefined;
    const edge = hex ? edgeToward(from, dest) : -1;
    if (!hex || edge < 0) return undefined;
    const a = hex.arena;
    const [nx, ny] = EDGE_NORMALS[edge]!;
    const slots: number[] = [];
    for (const id of FLEET_CLASS_IDS) {
      const raw = ships === null ? Infinity : ships?.[id] ?? 0;
      const want = typeof raw === "number" && raw > 0 ? Math.floor(raw) : 0;
      if (want <= 0) continue;
      // This class's ships here, not already headed for that edge, nearest to it first.
      const c = CLASS_INDEX[id];
      const pick: { i: number; d: number }[] = [];
      for (let i = 0; i < hex.count; i++) {
        if (!hex.alive[i] || hex.team[i] !== p || hex.cls[i] !== c || hex.exitEdge[i] === edge) continue;
        pick.push({ i, d: a.apothem - ((hex.x[i]! - a.cx) * nx + (hex.y[i]! - a.cy) * ny) });
      }
      pick.sort((u, v) => u.d - v.d || u.i - v.i);
      for (const { i } of pick.slice(0, want)) slots.push(i);
    }
    return slots.length > 0 ? { hex, edge, slots } : undefined;
  }

  /** Starts simulating the hex at `at` from `tick`, with these ships placed in it. */
  private openHex(at: HexCoord, tick: number, ships: ShipPlacement[]): HexSim {
    const key = coordKey(at);
    const visit = this.visits.get(key) ?? 0;
    this.visits.set(key, visit + 1);
    const hex = new HexSim(
      { seed: hexSeed(this.seed, at, visit), radius: this.radius, startTick: tick, ships, programs: this.programs, bodies: this.bodiesAt(at) },
      this.registry,
      this.nextHexId++,
    );
    this.attach(hex, at);
    return hex;
  }

  /** Adds a hex's arena to the ones stepped, last. */
  private attach(hex: HexSim, at: HexCoord): void {
    const coord = { q: at.q, r: at.r };
    hex.drawEnergy = (p, amount) => this.drawEnergy(p, coord, amount);
    this.byKey.set(coordKey(at), hex);
    this.hexes.push(hex);
    this.coords.push({ q: at.q, r: at.r });
  }
}
