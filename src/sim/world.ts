import { EDGE_NORMALS, makeArena } from "./arena";
import { emptyFleet, parseFleet, type Fleet } from "./fleet";
import { CLASS_INDEX, fleetFormation, HexSim, PLAYER, type Input, type ShipPlacement } from "./hexSim";
import { coordKey, edgeToward, hexSeed, neighbor, type HexCoord } from "./map";
import type { Programs } from "./programs";
import { ShipRegistry } from "./registry";
import { FLEET_CLASS_IDS, type FleetClassId } from "./shipClasses";

export type { HexCoord } from "./map";

/**
 * The world sim: owns the global tick, the ship registry and the arena of every hex that has
 * ships in it, on an endless hex map (map.ts). It routes each scheduled input to the world or to
 * one hex, and carries ships across edges: a ship that leaves a hex enters the neighbour beyond
 * that edge, whose arena starts being simulated if it wasn't. A hex with no ships left stops
 * being simulated.
 *
 * Deterministic like the hexes: each step applies the world's own inputs for the tick, steps
 * every hex in a fixed order (the order they started being simulated), then moves the ships that
 * left a hex into their new ones, in that same order. A replay is the setup plus `inputLog`.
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

/** Inputs the world handles itself, addressed `to: "world"`. */
export type WorldCommand = SteerCommand | MoveCommand | RecallCommand;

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
}

/** The hex the player starts in. */
export const HOME: HexCoord = { q: 0, r: 0 };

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

  private readonly byKey = new Map<string, HexSim>();
  /** How many times each hex has started being simulated (for its seed). */
  private readonly visits = new Map<string, number>();
  private nextHexId = 0;
  private readonly programs: Programs | undefined;
  private pending: ScheduledInput[] = [];

  constructor(setup: WorldSetup) {
    this.seed = setup.seed >>> 0;
    this.radius = setup.radius;
    this.programs = setup.programs;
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
  }

  /** The arena of the hex at `at`, or undefined if that hex isn't simulated (no ships in it). */
  hexAt(at: HexCoord): HexSim | undefined {
    return this.byKey.get(coordKey(at));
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
        this.hexAt(input.to)?.queue(input);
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

    this.tick++;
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
      case "recall": {
        const hex = this.hexAt(c.from);
        if (!hex) return false;
        let any = false;
        for (let i = 0; i < hex.count; i++) if (hex.alive[i] && hex.team[i] === p && hex.sendToEdge(i, -1)) any = true;
        return any;
      }
      default:
        return false;
    }
  }

  /** Sends ships from one hex to a neighbouring one (see MoveCommand). Returns whether any were sent. */
  private move(p: 0 | 1, from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]): boolean {
    const hex = from && dest ? this.hexAt(from) : undefined;
    const edge = hex ? edgeToward(from, dest) : -1;
    if (!hex || edge < 0) return false;
    const a = hex.arena;
    const [nx, ny] = EDGE_NORMALS[edge]!;
    let any = false;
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
      for (const { i } of pick.slice(0, want)) if (hex.sendToEdge(i, edge)) any = true;
    }
    return any;
  }

  /** Starts simulating the hex at `at` from `tick`, with these ships placed in it. */
  private openHex(at: HexCoord, tick: number, ships: ShipPlacement[]): HexSim {
    const key = coordKey(at);
    const visit = this.visits.get(key) ?? 0;
    this.visits.set(key, visit + 1);
    const hex = new HexSim(
      { seed: hexSeed(this.seed, at, visit), radius: this.radius, startTick: tick, ships, programs: this.programs },
      this.registry,
      this.nextHexId++,
    );
    this.byKey.set(key, hex);
    this.hexes.push(hex);
    this.coords.push({ q: at.q, r: at.r });
    return hex;
  }
}
