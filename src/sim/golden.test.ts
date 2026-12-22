import { describe, expect, it } from "vitest";
import { HexSim, PLAYER, stateHash, type HexSetup, type Input } from "./hexSim";
import { World } from "./world";
import { defaultFleet, emptyFleet, type Fleet } from "./fleet";

/**
 * Golden replays: fixed scenarios whose end state is recorded here. Refactors that must not
 * change behavior (renames, new bookkeeping, input routing) have to leave every value unchanged.
 * If a deliberate gameplay change breaks them, re-record the values in the same commit.
 */

interface Scenario {
  name: string;
  setup: HexSetup;
  inputs: Input[];
}

const MAX_TICKS = 30 * 240;

/** The fleet starts in formation and fights the seeded bot fleet; the player sets, moves and clears a target point. */
function scenario(name: string, seed: number, fleet: Fleet, extra: Input[] = []): Scenario {
  const inputs: Input[] = [
    { kind: "target", tick: 20, player: PLAYER, x: 600, y: 900 },
    { kind: "target", tick: 300, player: PLAYER, x: 2000, y: 2500 },
    { kind: "clearTarget", tick: 600, player: PLAYER },
    ...extra,
  ];
  return { name, setup: { seed, radius: 1600, playerFleet: fleet }, inputs };
}

const allClasses: Fleet = { ...emptyFleet(), drone: 4, interceptor: 4, fighter: 4, heavyFighter: 3, missileBoat: 3, frigate: 2 };

const SCENARIOS: Scenario[] = [
  scenario("default fleet, seed 1", 1, defaultFleet()),
  scenario("default fleet, seed 7", 7, defaultFleet()),
  scenario("default fleet, seed 42", 42, defaultFleet()),
  scenario("every class, seed 3", 3, allClasses),
  scenario("every class, seed 99", 99, allClasses),
  scenario("yield, seed 5", 5, defaultFleet(), [{ kind: "yield", tick: 200, player: PLAYER }]),
];

/** stateHash plus velocity and heading, for a stricter check. */
function fullHash(b: HexSim): number {
  let h = stateHash(b);
  for (const arr of [b.vx, b.vy, b.hx, b.hy]) {
    const words = new Uint32Array(arr.buffer, 0, b.count * 2);
    for (let k = 0; k < words.length; k++) h = Math.imul(h ^ words[k]!, 0x01000193);
  }
  return h >>> 0;
}

const HOME = { q: 0, r: 0 };

/** Plays a scenario through the world sim, with its one hex at the origin. */
function play(setup: HexSetup, inputs: Input[]) {
  const world = new World({ hexes: [{ at: HOME, setup }] });
  for (const input of inputs) world.queue({ ...input, to: HOME });
  const b = world.hexes[0]!;
  while (world.tick < MAX_TICKS && b.phase !== "over") world.step();
  const kinds = new Set(world.inputLog.map((i) => i.kind));
  const result = { hash: fullHash(b), tick: b.tick, winner: b.winner, battleStart: b.battleStartTick, applied: world.inputLog.length, kinds: [...kinds].sort().join(",") };
  return { result, log: world.inputLog };
}

const T = "clearTarget,target";
const GOLDEN: Record<string, ReturnType<typeof play>["result"]> = {
  "default fleet, seed 1": { hash: 270112147, tick: 704, winner: 0, battleStart: 90, applied: 3, kinds: T },
  "default fleet, seed 7": { hash: 954512926, tick: 704, winner: 0, battleStart: 90, applied: 3, kinds: T },
  "default fleet, seed 42": { hash: 311617110, tick: 728, winner: 0, battleStart: 90, applied: 3, kinds: T },
  "every class, seed 3": { hash: 331994039, tick: 899, winner: 0, battleStart: 90, applied: 3, kinds: T },
  "every class, seed 99": { hash: 926789210, tick: 833, winner: 1, battleStart: 90, applied: 3, kinds: T },
  "yield, seed 5": { hash: 2370583672, tick: 201, winner: 1, battleStart: 90, applied: 2, kinds: "target,yield" },
};

describe("golden replays", () => {
  for (const s of SCENARIOS) {
    it(s.name, () => {
      const { result, log } = play(s.setup, s.inputs);
      expect(result).toEqual(GOLDEN[s.name]);
      // The world's input log replays it exactly.
      expect(play(s.setup, log).result).toEqual(result);
    });
  }
});
