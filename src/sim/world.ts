import { HexSim, type HexSetup, type Input } from "./hexSim";
import { ShipRegistry } from "./registry";

/**
 * The world sim: owns the global tick, the ship registry and every hex's arena, and routes each
 * scheduled input to the world or to one hex. For now it's a thin shell around the hexes it
 * starts with (one, in the prototype); the hex map, fleet moves, phases and events arrive in
 * Milestone 2 (docs/ROADMAP.md).
 *
 * Deterministic like the hexes: each step applies the world's own inputs for the tick, then
 * steps every hex in a fixed order (the order of `setup.hexes`). A replay is the setup plus
 * `inputLog`.
 */

/** A hex's position on the map, in axial coordinates. */
export interface HexCoord {
  q: number;
  r: number;
}

/** An input for one hex's arena: a hex input plus the hex it goes to. Applied at `tick`. */
export type HexInput = Input & { to: HexCoord };

/**
 * Inputs the world handles itself, addressed `to: "world"`. None yet: the first (fleet moves
 * between hexes) arrive in Milestone 2.
 */
export type WorldCommand = never;

/** Every input the sim takes, each scheduled for a tick and addressed to the world or a hex. */
export type ScheduledInput = WorldCommand | HexInput;

export interface WorldSetup {
  /** The hexes that exist at the start, each with its arena setup. Stepped in this order. */
  hexes: { at: HexCoord; setup: HexSetup }[];
}

export class World {
  /** The next tick to run, shared by every hex. */
  tick = 0;
  readonly registry = new ShipRegistry();
  /** Every hex's arena, by hex id (its index here). */
  readonly hexes: HexSim[] = [];
  /** Each hex's map position, by hex id. */
  readonly coords: HexCoord[] = [];
  /** Every input applied so far, in the order applied. Setup + this list is a full replay. */
  readonly inputLog: ScheduledInput[] = [];

  private readonly hexIds = new Map<string, number>();
  private pending: ScheduledInput[] = [];

  constructor(setup: WorldSetup) {
    for (const { at, setup: hexSetup } of setup.hexes) {
      const key = coordKey(at);
      if (this.hexIds.has(key)) throw new Error(`duplicate hex ${key}`);
      const id = this.hexes.length;
      this.hexIds.set(key, id);
      this.coords.push({ q: at.q, r: at.r });
      this.hexes.push(new HexSim({ ...hexSetup, startTick: this.tick }, this.registry, id));
    }
  }

  /** The arena of the hex at `at`, or undefined if no hex there is simulated. */
  hexAt(at: HexCoord): HexSim | undefined {
    const id = this.hexIds.get(coordKey(at));
    return id === undefined ? undefined : this.hexes[id];
  }

  /**
   * Schedules an input. Inputs for the same tick apply in the order they were queued (world
   * inputs before hex inputs). One for a hex that doesn't exist when its tick comes is dropped.
   */
  queue(input: ScheduledInput): void {
    if (input.tick < this.tick) throw new Error(`input for past tick ${input.tick} (now ${this.tick})`);
    let i = this.pending.length;
    while (i > 0 && this.pending[i - 1]!.tick > input.tick) i--;
    this.pending.splice(i, 0, input);
  }

  step(): void {
    // Route this tick's inputs. Each hex queues its own and applies them when it steps, in
    // order, so a hex input never takes effect before the world inputs of the same tick.
    while (this.pending.length > 0 && this.pending[0]!.tick === this.tick) {
      const input = this.pending.shift()!;
      this.hexAt(input.to)?.queue(input);
    }
    for (const hex of this.hexes) {
      const logged = hex.inputLog.length;
      hex.step();
      // The hex logs the inputs that changed something: these are the world's own objects.
      for (let k = logged; k < hex.inputLog.length; k++) this.inputLog.push(hex.inputLog[k] as HexInput);
    }
    this.tick++;
  }
}

function coordKey(at: HexCoord): string {
  return `${at.q},${at.r}`;
}
