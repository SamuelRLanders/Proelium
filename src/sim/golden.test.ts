import { describe, expect, it } from "vitest";
import { makeArena } from "./arena";
import { botEntry, botFleet } from "./bots";
import { defaultFleet, emptyFleet, fleetCost, startingFleet, type Fleet } from "./fleet";
import { PLAYER, stateHash, type HexSim } from "./hexSim";
import { coordKey } from "./map";
import { Rng } from "./rng";
import { decodeSave, encodeSave } from "./save";
import { HOME, STARTING_STORES, World, type ScheduledInput, type WorldSave, type WorldSetup } from "./world";

/**
 * Golden replays: fixed scenarios whose end state is recorded here. Refactors that must not
 * change behavior (renames, new bookkeeping, input routing) have to leave every value unchanged.
 * If a deliberate gameplay change breaks them, re-record the values in the same commit.
 */

interface Scenario {
  name: string;
  setup: WorldSetup;
  inputs: ScheduledInput[];
  /** Run until the battle at home is over (one side gone), or for exactly MAX_TICKS. */
  untilBattleEnds: boolean;
}

const MAX_TICKS = 30 * 240;
const RADIUS = 1600;

const steer = (tick: number, dx: number, dy: number): ScheduledInput => ({ to: "world", kind: "steer", tick, player: PLAYER, dx, dy });

/**
 * A bot fleet worth as much as the player's flies in at home (bots aren't in play, but their
 * code sets up the fight). The player sets, moves and clears a waypoint, marks an enemy ship
 * (global id 50, one of the bot's) and later clears the mark (if it's still alive), and flies
 * the flagship one way, then another, then stops it.
 */
function battle(name: string, seed: number, fleet: Fleet): Scenario {
  const rng = new Rng(seed);
  const ships = botEntry(rng, makeArena(RADIUS), botFleet(rng, fleetCost(fleet)));
  const inputs: ScheduledInput[] = [
    { to: HOME, kind: "waypoint", tick: 20, player: PLAYER, x: 600, y: 900 },
    { to: HOME, kind: "waypoint", tick: 200, player: PLAYER, x: 2000, y: 2500 },
    { to: HOME, kind: "clearWaypoint", tick: 360, player: PLAYER },
    { to: HOME, kind: "mark", tick: 120, player: PLAYER, gid: 50 },
    { to: HOME, kind: "clearMark", tick: 300, player: PLAYER },
    steer(10, 1000, 0),
    steer(100, -707, 707),
    steer(190, 0, 0),
  ];
  return { name, setup: { seed, radius: RADIUS, playerFleet: fleet, ships: [{ at: HOME, ships }] }, inputs, untilBattleEnds: true };
}

/** No enemies: the flagship flies east into the next hex, north-west into another, then back home. */
function voyage(name: string, seed: number, fleet: Fleet): Scenario {
  const inputs = [steer(0, 1, 0), steer(450, -1, -1.7), steer(900, -1, 1), steer(1300, 1, 0), steer(1500, 0, 0)];
  return { name, setup: { seed, radius: 1000, playerFleet: fleet }, inputs, untilBattleEnds: false };
}

/** No enemies: 12 fighters move east, the rammers north-east and 6 fighters north-west; then the flagship follows east. */
function moves(name: string, seed: number): Scenario {
  const move = (tick: number, dest: { q: number; r: number }, ships: Record<string, number> | null): ScheduledInput =>
    ({ to: "world", kind: "move", tick, player: PLAYER, from: HOME, dest, ships });
  const inputs: ScheduledInput[] = [
    move(0, { q: 1, r: 0 }, { fighter: 12 }),
    move(15, { q: 1, r: -1 }, { rammer: 99 }),
    move(30, { q: 0, r: -1 }, { fighter: 6 }),
    steer(400, 1, 0),
    steer(900, 0, 0),
  ];
  return { name, setup: { seed, radius: 1000, playerFleet: defaultFleet(), moveEnergy: 0 }, inputs, untilBattleEnds: false };
}

/**
 * The starting kit at full size for four minutes: the harvesters fill the depots, the refinery
 * makes metals, fighters run low and recharge at the docks; the player sets a waypoint away from the docks and clears it.
 */
function kit(name: string, seed: number): Scenario {
  const inputs: ScheduledInput[] = [
    { to: HOME, kind: "waypoint", tick: 300, player: PLAYER, x: 1200, y: 1500 },
    { to: HOME, kind: "clearWaypoint", tick: 4000, player: PLAYER },
  ];
  return { name, setup: { seed, radius: 3000, playerFleet: startingFleet(), stores: STARTING_STORES }, inputs, untilBattleEnds: false };
}

const allClasses: Fleet = { ...emptyFleet(), fighter: 15, rammer: 12 };

const SCENARIOS: Scenario[] = [
  battle("default fleet, seed 1", 1, defaultFleet()),
  battle("default fleet, seed 7", 7, defaultFleet()),
  battle("default fleet, seed 42", 42, defaultFleet()),
  battle("fighters and rammers, seed 3", 3, allClasses),
  battle("fighters and rammers, seed 99", 99, allClasses),
  voyage("voyage, seed 11", 11, defaultFleet()),
  moves("moves, seed 13", 13),
  kit("starting kit, seed 17", 17),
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

/** Plays a scenario; with `saveAt`, saves the game at that tick and carries on from the save, loaded back from its file text. */
function play(s: Scenario, inputs: ScheduledInput[], saveAt = -1) {
  let world = new World(s.setup);
  for (const input of inputs) world.queue(input);
  const visited = new Set<string>();
  while (world.tick < MAX_TICKS && (!s.untilBattleEnds || world.hexAt(HOME)?.battle)) {
    if (world.tick === saveAt) world = World.load(decodeSave(encodeSave(world.save())) as WorldSave);
    world.step();
    for (const at of world.coords) visited.add(coordKey(at));
  }
  let hash = 0x811c9dc5;
  for (const h of world.hexes) hash = Math.imul(hash ^ fullHash(h), 0x01000193);
  const kinds = new Set(world.inputLog.map((i) => i.kind));
  const result = {
    hash: hash >>> 0,
    tick: world.tick,
    hexes: world.coords.map(coordKey).join(" "),
    visited: [...visited].join(" "),
    alive: world.hexes.map((h) => h.aliveCount.join("/")).join(" "),
    applied: world.inputLog.length,
    kinds: [...kinds].sort().join(","),
  };
  return { result, log: world.inputLog };
}

// The flagship was destroyed before the later orders, so nothing could take them.
const NO_FLAGSHIP = "mark,steer,waypoint";
const NO_CLEAR = "clearWaypoint,mark,steer,waypoint"; // the marked ship was destroyed before the clear
const HOME_ONLY = { hexes: "0,0", visited: "0,0" };
const GOLDEN: Record<string, ReturnType<typeof play>["result"]> = {
  "default fleet, seed 1": { hash: 4086945226, tick: 684, ...HOME_ONLY, alive: "0/13", applied: 7, kinds: NO_CLEAR },
  "default fleet, seed 7": { hash: 507924043, tick: 502, ...HOME_ONLY, alive: "20/0", applied: 6, kinds: NO_FLAGSHIP },
  "default fleet, seed 42": { hash: 3027809617, tick: 696, ...HOME_ONLY, alive: "0/11", applied: 7, kinds: NO_CLEAR },
  "fighters and rammers, seed 3": { hash: 1555357504, tick: 672, ...HOME_ONLY, alive: "0/11", applied: 7, kinds: NO_CLEAR },
  // The player is wiped out; their flagship recovers alone in the empty hex next door.
  "fighters and rammers, seed 99": { hash: 2165437073, tick: 607, hexes: "0,0 0,-1", visited: "0,0 0,-1", alive: "0/3 1/0", applied: 6, kinds: NO_FLAGSHIP },
  // No docks: the rammers that went north-east ran out of charge and died there (the hex was then dropped).
  "moves, seed 13": {
    hash: 3055471977, tick: 7200, hexes: "0,0 0,-1 1,0", visited: "0,0 1,-1 0,-1 1,0", alive: "12/0 6/0 13/0", applied: 5, kinds: "move,steer",
  },
  // No docks: the rammers ran out of charge first.
  "voyage, seed 11": { hash: 4116993355, tick: 7200, hexes: "0,0", visited: "0,0 1,0 1,-1", alive: "31/0", applied: 5, kinds: "steer" },
  "starting kit, seed 17": { hash: 4244688902, tick: 7200, ...HOME_ONLY, alive: "14/0", applied: 2, kinds: "clearWaypoint,waypoint" },
};

describe("golden replays", () => {
  for (const s of SCENARIOS) {
    it(s.name, () => {
      const { result, log } = play(s, s.inputs);
      expect(result).toEqual(GOLDEN[s.name]);
      // The world's input log replays it exactly.
      expect(play(s, log).result).toEqual(result);
      // Saved halfway and loaded back, it ends the same (the log then only holds what came after).
      const { hash, tick, hexes, alive } = play(s, s.inputs, Math.floor(result.tick / 2)).result;
      expect({ hash, tick, hexes, alive }).toEqual({ hash: result.hash, tick: result.tick, hexes: result.hexes, alive: result.alive });
    });
  }
});
