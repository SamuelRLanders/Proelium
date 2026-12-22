import { describe, it } from "vitest";
import { makeArena } from "../sim/arena";
import { botEntry } from "../sim/bots";
import { emptyFleet, startingFleet, type Fleet } from "../sim/fleet";
import { fleetFormation, PLAYER, type ShipPlacement } from "../sim/hexSim";
import { ring, type HexCoord } from "../sim/map";
import { Rng } from "../sim/rng";
import { STARTING_STORES, World, type WorldSetup } from "../sim/world";

/**
 * How fast the world steps with many busy hexes: `npm run bench`. One tick has 33 ms of real
 * time at 1× speed (16 ms at 2×), and the worker has to fit every hex into that.
 *
 * Each world first runs WARMUP ticks (ships spread out, battles start), then STEPS steps are
 * timed. Battles that end stop costing, so a battle world is rebuilt (untimed) when its battles
 * are over.
 */
const RADIUS = 3000;
const WARMUP = 90;
const arena = makeArena(RADIUS);

/** The first `n` hexes around home, ring by ring, home excluded. */
function hexesAround(n: number): HexCoord[] {
  const out: HexCoord[] = [];
  for (let r = 1; out.length < n; r++) out.push(...ring({ q: 0, r: 0 }, r));
  return out.slice(0, n);
}

/** The player's fleet in formation at the centre of a hex, without a flagship. */
const fleetAt = (fleet: Fleet): ShipPlacement[] => fleetFormation(fleet, arena.cx, arena.cy, PLAYER, false);

function world(extra: { at: HexCoord; ships: ShipPlacement[] }[], fleet: Fleet = startingFleet()): World {
  const setup: WorldSetup = { seed: 7, radius: RADIUS, playerFleet: fleet, stores: STARTING_STORES, ships: extra };
  const w = new World(setup);
  for (let t = 0; t < WARMUP; t++) w.step();
  return w;
}

/** `hexes` hexes each holding a starting kit: harvesting, refining, recharging, no enemies. */
function economy(hexes: number): () => World {
  return () => world(hexesAround(hexes).map((at) => ({ at, ships: fleetAt(startingFleet()) })));
}

/** `hexes` hexes each with a battle of `side` fighters and rammers a side. */
function battles(hexes: number, side: number): () => World {
  return () => {
    const rng = new Rng(3);
    const fleet: Fleet = { ...emptyFleet(), fighter: Math.round(side * 0.7), rammer: side - Math.round(side * 0.7) };
    return world(hexesAround(hexes).map((at) => ({ at, ships: [...fleetAt(fleet), ...botEntry(rng, arena, fleet)] })));
  };
}

const STEPS = 300;

function stepBench(name: string, make: () => World, battle: boolean): void {
  it(name, () => {
    let w = make();
    const times: number[] = [];
    let ships = 0;
    while (times.length < STEPS) {
      if (battle && !w.hexes.some((h) => h.battle)) w = make();
      const t0 = performance.now();
      w.step();
      times.push(performance.now() - t0);
      ships = Math.max(ships, w.hexes.reduce((n, h) => n + h.ships, 0));
    }
    times.sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const p95 = times[Math.floor(times.length * 0.95)]!;
    console.log(`${name.padEnd(34)} ${String(w.hexes.length).padStart(3)} hexes ${String(ships).padStart(5)} ships   mean ${mean.toFixed(2).padStart(6)} ms   p95 ${p95.toFixed(2).padStart(6)} ms   max ${times[times.length - 1]!.toFixed(2).padStart(6)} ms`);
  }, 120_000);
}

describe("world.step()", () => {
  stepBench("starting kit, 1 hex", economy(0), false);
  stepBench("starting kits, 20 hexes", economy(20), false);
  stepBench("starting kits, 60 hexes", economy(60), false);
  stepBench("battles, 6 hexes × 100 v 100", battles(6, 100), true);
  stepBench("battle, 1 hex × 500 v 500", battles(1, 500), true);
  stepBench("battle, 1 hex × 1000 v 1000", battles(1, 1000), true);
});

/**
 * The starting kit left alone at home for 20 minutes: what the depots hold each minute and how
 * much of the home star and planets is left. For tuning the economy's pace, not timing.
 */
describe("pacing", () => {
  it("starting kit at home, idle", () => {
    const w = new World({ seed: 7, radius: RADIUS, playerFleet: startingFleet(), stores: STARTING_STORES });
    const bodies = w.bodiesAt({ q: 0, r: 0 });
    for (let min = 0; min <= 20; min++) {
      if (min > 0) for (let t = 0; t < 30 * 60; t++) w.step();
      const st = w.stores();
      const left = bodies.map((b) => `${Math.round((b.amount / b.total) * 100)}%`).join(" ");
      const home = w.summary().hexes[0]!;
      console.log(
        `${String(min).padStart(2)} min  energy ${Math.floor(st.energy).toString().padStart(5)}/${st.energyCapacity}  ` +
          `metals ${Math.floor(st.materials[0]!).toString().padStart(4)}  raw ${Math.floor(st.raw).toString().padStart(4)}  ` +
          `recharging ${home.lowCharge}  out ${home.depleted}  bodies left ${left}`,
      );
    }
  }, 120_000);
});
