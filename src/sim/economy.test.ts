import { describe, expect, it } from "vitest";
import { STAR } from "./bodies";
import { emptyFleet, startingFleet } from "./fleet";
import { CLASS_INDEX, ENEMY, HexSim, PLAYER } from "./hexSim";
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

describe("charge", () => {
  const fighter = (x: number, y: number, team = PLAYER) => ({ team, classId: "fighter" as const, x, y });

  it("drains a second's worth a second, a little more for a bigger network", () => {
    const w = new World({ seed: 1, radius: 3000, playerFleet: { ...emptyFleet(), fighter: 1 } });
    steps(w, 300);
    const home = w.hexAt(HOME)!;
    const [f] = slotsOf(home, "fighter");
    // One ship with charge in the network: 1 + 1/200 a second, for 10 seconds.
    expect(home.charge[f!]).toBeCloseTo(180 - 10 * 1.005, 9);
  });

  it("drains faster in a fight", () => {
    const hex = new HexSim({ seed: 1, radius: 3000, ships: [fighter(500, 500), { team: ENEMY, classId: "solarDepot", x: 600, y: 500 }] });
    hex.step();
    expect(hex.charge[0]).toBeCloseTo(180 - (2.5 * 1.005) / 30, 12);
  });

  it("drains a fuller depot faster", () => {
    const hex = new HexSim({
      seed: 1, radius: 3000, ships: [{ team: PLAYER, classId: "solarDepot", x: 500, y: 500 }, { team: PLAYER, classId: "solarDepot", x: 900, y: 500 }],
    });
    hex.energy[1] = 2000;
    for (let t = 0; t < 30; t++) hex.step();
    expect(hex.charge[0]! - hex.charge[1]!).toBeCloseTo(1, 9); // a full depot loses one more a second
  });

  it("leaves a ship with no charge drifting, taking damage until it's destroyed", () => {
    const hex = new HexSim({ seed: 1, radius: 3000, ships: [fighter(1500, 1500)] });
    for (let t = 0; t < 30 * 185; t++) hex.step();
    expect(hex.charge[0]).toBe(0);
    expect(hex.alive[0]).toBe(1);
    expect(hex.hp[0]).toBeLessThan(20);
    const speed = Math.hypot(hex.vx[0]!, hex.vy[0]!);
    for (let t = 0; t < 30; t++) hex.step();
    expect(Math.hypot(hex.vx[0]!, hex.vy[0]!)).toBeLessThan(speed); // coasting to a stop
    for (let t = 0; t < 30 * 100; t++) hex.step();
    expect(hex.alive[0]).toBe(0);
  });

  it("sends a ship low on charge to a dock, which charges it back to full with energy from a depot", () => {
    const w = new World(kit());
    const home = w.hexAt(HOME)!;
    const [f] = slotsOf(home, "fighter");
    home.charge[f!] = 20;
    const before = w.stores().energy;
    let charged = false;
    for (let t = 0; t < 30 * 60 && !charged; t++) {
      w.step();
      charged = home.charge[f!]! > 170 && home.recharging[f!] === 0;
    }
    expect(charged).toBe(true);
    // It took about 160 charge at a quarter of an energy each (the harvester has been topping up meanwhile).
    const star = home.bodies.find((b) => b.kind === STAR)!;
    const harvested = star.total - star.amount;
    expect(before + harvested - w.stores().energy).toBeGreaterThan(160 * 0.25 - 1);
  });

  it("works only the first four docks of a side in a hex", () => {
    const dock = (x: number) => ({ team: PLAYER, classId: "chargingDock" as const, x, y: 600 });
    const hex = new HexSim({
      seed: 1, radius: 3000,
      ships: [dock(600), dock(900), dock(1200), dock(1500), dock(4000), fighter(4030, 600), { team: PLAYER, classId: "solarDepot", x: 4000, y: 700 }],
    });
    hex.energy[6] = 1000;
    hex.charge[5] = 20;
    for (let t = 0; t < 60; t++) hex.step();
    expect(hex.charge[5]).toBeLessThan(20); // the fifth dock doesn't charge it
    expect(hex.recharging[5]).toBe(1); // it heads off to a working one
  });

  it("charges from depots in contact, but a cut-off dock only from its own hex", () => {
    const dockAndLowFighter = [{ team: PLAYER, classId: "chargingDock" as const, x: 500, y: 600 }, fighter(530, 600)];
    const w = new World({
      seed: 2, radius: 600, playerFleet: { ...emptyFleet(), solarDepot: 1 }, stores: { energy: 1000 },
      ships: [{ at: EAST, ships: dockAndLowFighter }, { at: { q: 3, r: 0 }, ships: dockAndLowFighter }],
    });
    const east = w.hexAt(EAST)!, far = w.hexAt({ q: 3, r: 0 })!;
    east.charge[1] = 20;
    far.charge[1] = 20;
    steps(w, 30 * 20); // 10 charge a second, less the drain
    // Home's depot paid: it charged to full, then left the berth and has been draining since.
    expect(east.charge[1]).toBeGreaterThan(170);
    expect(east.recharging[1]).toBe(0);
    expect(far.charge[1]).toBeLessThan(20); // nothing to draw on out there
    expect(w.stores().energy).toBeLessThan(1000);
  });
});
