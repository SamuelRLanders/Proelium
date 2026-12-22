import { describe, expect, it } from "vitest";
import { STAR } from "./bodies";
import { emptyFleet, startingFleet } from "./fleet";
import { CLASS_INDEX, PLAYER, type HexSim } from "./hexSim";
import { HOME, STARTING_STORES, World, type WorldSetup } from "./world";

const EAST = { q: 1, r: 0 };

/** The home hex at full size, with the starting kit. */
const kit = (over: Partial<WorldSetup> = {}): WorldSetup => ({
  seed: 21, radius: 3000, playerFleet: startingFleet(), stores: STARTING_STORES, ...over,
});

const slotsOf = (h: HexSim, id: keyof typeof CLASS_INDEX) =>
  Array.from({ length: h.count }, (_, i) => i).filter((i) => h.alive[i] && h.cls[i] === CLASS_INDEX[id]);
const energyIn = (h: HexSim) => slotsOf(h, "solarDepot").reduce((s, i) => s + h.energy[i]!, 0);

function steps(w: World, n: number): void {
  for (let t = 0; t < n; t++) w.step();
}

describe("solar energy", () => {
  it("starts with energy in the home depot", () => {
    const w = new World(kit());
    expect(energyIn(w.hexAt(HOME)!)).toBe(1000);
    expect(w.stores()).toEqual({ energy: 1000, energyCapacity: 2000 });
    expect(w.summary().stores).toEqual({ energy: 1000, energyCapacity: 2000 });
  });

  it("harvests a star into the depot, taking from the star exactly what it stores", () => {
    const w = new World(kit());
    const home = w.hexAt(HOME)!;
    const star = home.bodies.find((b) => b.kind === STAR)!;
    steps(w, 30 * 60);
    const gained = energyIn(home) - 1000;
    expect(gained).toBeGreaterThan(150); // 4 a second, once it's close enough
    expect(gained).toBeLessThanOrEqual(4 * 60 + 1e-9);
    expect(star.total - star.amount).toBeCloseTo(gained, 6);
  });

  it("stops collecting when the depots are full", () => {
    const w = new World(kit({ stores: { energy: 1990 } }));
    const home = w.hexAt(HOME)!;
    const star = home.bodies.find((b) => b.kind === STAR)!;
    steps(w, 30 * 60);
    expect(energyIn(home)).toBe(2000);
    expect(star.total - star.amount).toBeCloseTo(10, 6);
  });

  it("collects nothing where there's no star", () => {
    // Find a seed whose hex east of home has no star, and start a harvester and depot there.
    let seed = 0;
    while (new World({ seed, radius: 3000, playerFleet: emptyFleet() }).bodiesAt(EAST).some((b) => b.kind === STAR)) seed++;
    const w = new World({
      seed, radius: 3000, playerFleet: emptyFleet(),
      ships: [{ at: EAST, ships: [{ team: PLAYER, classId: "solarHarvester", x: 2500, y: 3000 }, { team: PLAYER, classId: "solarDepot", x: 2600, y: 3000 }] }],
    });
    steps(w, 30 * 30);
    expect(energyIn(w.hexAt(EAST)!)).toBe(0);
  });

  it("carries a depot's energy into the next hex", () => {
    const w = new World(kit({ radius: 600, playerFleet: { ...emptyFleet(), solarDepot: 1 } }));
    w.queue({ to: "world", kind: "move", tick: 0, player: PLAYER, from: HOME, dest: EAST, ships: { solarDepot: 1 } });
    for (let t = 0; t < 30 * 120 && !w.hexAt(EAST); t++) w.step();
    const east = w.hexAt(EAST)!;
    expect(slotsOf(east, "solarDepot")).toHaveLength(1);
    expect(energyIn(east)).toBe(1000);
    // It's still in contact (home and east are next to each other), so it still counts.
    expect(w.stores().energy).toBe(1000);
  });

  it("spends from every connected depot, or from a cut-off hex's own, and never more than there is", () => {
    const depotAt = (x: number) => ({ team: PLAYER, classId: "solarDepot" as const, x, y: 520 });
    const w = new World({
      seed: 3, radius: 600, playerFleet: { ...emptyFleet(), solarDepot: 1 }, stores: { energy: 500 },
      ships: [{ at: EAST, ships: [depotAt(400)] }, { at: { q: 3, r: 0 }, ships: [depotAt(400)] }],
    });
    w.hexAt(EAST)!.energy[0] = 300;
    const far = w.hexAt({ q: 3, r: 0 })!;
    far.energy[0] = 200;
    expect(w.stores()).toEqual({ energy: 800, energyCapacity: 4000 });
    expect(w.spendEnergy(PLAYER, EAST, 900)).toBe(false);
    expect(w.stores().energy).toBe(800);
    expect(w.spendEnergy(PLAYER, EAST, 600)).toBe(true); // home's 500 first, then 100 from east
    expect(energyIn(w.hexAt(HOME)!)).toBe(0);
    expect(energyIn(w.hexAt(EAST)!)).toBe(200);
    // The far hex is cut off: it draws on its own depot only.
    expect(w.spendEnergy(PLAYER, { q: 3, r: 0 }, 250)).toBe(false);
    expect(w.spendEnergy(PLAYER, { q: 3, r: 0 }, 150)).toBe(true);
    expect(far.energy[0]).toBe(50);
  });
});
