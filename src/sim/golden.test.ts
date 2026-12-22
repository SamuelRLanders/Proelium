import { describe, expect, it } from "vitest";
import { HexSim, PLAYER, stateHash, type HexSetup, type Input } from "./hexSim";
import { World } from "./world";
import { defaultFleet, emptyFleet, type Fleet } from "./fleet";
import { Rng } from "./rng";
import { SHIP_CLASS_IDS } from "./shipClasses";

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

const MAX_TICKS = 30 * 180;

/**
 * Places the whole fleet at seeded random spots on the left third, takes the first group back
 * and places it again, readies up, then sets, moves and clears a target point.
 */
function scenario(name: string, seed: number, fleet: Fleet, extra: Input[] = []): Scenario {
  const width = 3000, height = 2000;
  const rng = new Rng(seed ^ 0x5eed);
  const inputs: Input[] = [];
  let n = 0;
  for (const classId of SHIP_CLASS_IDS) {
    for (let k = 0; k < fleet[classId]; k++, n++) {
      inputs.push({ tick: n % 4, player: PLAYER, classId, x: 50 + rng.next() * 900, y: 50 + rng.next() * 1900 });
    }
  }
  const first = inputs[0] as Extract<Input, { classId: string }>;
  inputs.push({ kind: "remove", tick: 5, player: PLAYER, x: first.x, y: first.y, radius: 10 });
  inputs.push({ tick: 6, player: PLAYER, classId: first.classId, x: 500, y: 1000 });
  inputs.push({ kind: "ready", tick: 8, player: PLAYER });
  inputs.push({ kind: "target", tick: 40, player: PLAYER, x: 2000, y: 600 });
  inputs.push({ kind: "target", tick: 80, player: PLAYER, x: 1800, y: 1500 });
  inputs.push({ kind: "clearTarget", tick: 110, player: PLAYER });
  inputs.push(...extra);
  return { name, setup: { seed, width, height, playerFleet: fleet }, inputs };
}

const allClasses: Fleet = { ...emptyFleet(), drone: 4, interceptor: 4, fighter: 4, heavyFighter: 3, missileBoat: 3, frigate: 2 };

const SCENARIOS: Scenario[] = [
  scenario("default fleet, seed 1", 1, defaultFleet()),
  scenario("default fleet, seed 7", 7, defaultFleet()),
  scenario("default fleet, seed 42", 42, defaultFleet()),
  scenario("every class, seed 3", 3, allClasses),
  scenario("every class, seed 99", 99, allClasses),
  scenario("yield, seed 5", 5, defaultFleet(), [{ kind: "yield", tick: 120, player: PLAYER }]),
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
  const kinds = new Set(world.inputLog.map((i) => i.kind ?? "spawn"));
  const result = { hash: fullHash(b), tick: b.tick, winner: b.winner, battleStart: b.battleStartTick, applied: world.inputLog.length, kinds: [...kinds].sort().join(",") };
  return { result, log: world.inputLog };
}

const ALL = "clearTarget,ready,remove,spawn,target";
const GOLDEN: Record<string, ReturnType<typeof play>["result"]> = {
  "default fleet, seed 1": { hash: 3983398128, tick: 331, winner: 1, battleStart: 8, applied: 46, kinds: ALL },
  "default fleet, seed 7": { hash: 1962375838, tick: 242, winner: 1, battleStart: 8, applied: 46, kinds: ALL },
  "default fleet, seed 42": { hash: 1984715757, tick: 403, winner: 1, battleStart: 8, applied: 46, kinds: ALL },
  "every class, seed 3": { hash: 3575591567, tick: 363, winner: 1, battleStart: 8, applied: 26, kinds: ALL },
  "every class, seed 99": { hash: 848125138, tick: 244, winner: 1, battleStart: 8, applied: 26, kinds: ALL },
  "yield, seed 5": { hash: 2191116855, tick: 121, winner: 1, battleStart: 8, applied: 47, kinds: `${ALL},yield` },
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
