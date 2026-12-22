import { describe, expect, it } from "vitest";
import { PLANET, STAR, type Body } from "./bodies";
import { emptyFleet, startingFleet } from "./fleet";
import { CLASS_INDEX, ENEMY, HexSim, MAX_DOCKS, PLAYER } from "./hexSim";
import { SHIP_CLASSES, type FleetClassId } from "./shipClasses";
import { HOME, MOVE_ENERGY, STARTING_STORES, World, type ScheduledInput, type WorldSetup } from "./world";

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
    expect(w.stores()).toMatchObject({ energy: 1000, energyCapacity: 2000, materials: [300, 0, 0, 0, 0], raw: 0, materialCapacity: 1000 });
    expect(w.summary().stores).toEqual(w.stores());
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
    // The move cost MOVE_ENERGY per unit of the depot's mass, paid from the depot itself.
    expect(energyIn(east)).toBe(1000 - MOVE_ENERGY * SHIP_CLASSES.solarDepot.mass);
    // It's still in contact (home and east are next to each other), so it still counts.
    expect(w.stores().energy).toBe(energyIn(east));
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
    expect(w.stores()).toMatchObject({ energy: 800, energyCapacity: 4000 });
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

describe("materials", () => {
  const M = 5;
  const planet = (id: number, x: number, y: number, mix: number[], amount = 1000): Body =>
    ({ id, kind: PLANET, type: 0, x, y, radius: 30, amount, total: amount, mix });
  const ship = (classId: "materialHarvester" | "materialDepot" | "refinery" | "fighter", x: number, y: number, team = PLAYER) =>
    ({ team, classId, x, y });
  const rawOf = (h: HexSim, i: number) => Array.from(h.raw.subarray(i * M, i * M + M));
  const stockOf = (h: HexSim, i: number) => Array.from(h.stock.subarray(i * M, i * M + M));
  const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);

  it("pulls a planet's raw mix into a depot, taking from the planet exactly what it stores", () => {
    const p = planet(7, 1000, 1000, [0.5, 0.4, 0, 0, 0.1]); // stable materials only (radioactives decay, organics grow)
    const hex = new HexSim({ seed: 1, radius: 3000, bodies: [p], ships: [ship("materialHarvester", 1100, 1000), ship("materialDepot", 1300, 1300)] });
    for (let t = 0; t < 30 * 30; t++) hex.step();
    const raw = rawOf(hex, 1);
    expect(sum(raw)).toBeGreaterThan(40); // 2 a second
    expect(sum(raw)).toBeCloseTo(p.total - p.amount, 9);
    expect(raw[0]! / sum(raw)).toBeCloseTo(0.5, 9);
    expect(hex.rawSource[1]).toBe(7);
  });

  it("keeps each source's mix in its own depot, and stops when there's no depot for it", () => {
    const a = planet(1, 1600, 2500, [1, 0, 0, 0, 0]), b = planet(2, 3600, 2500, [0, 1, 0, 0, 0]);
    const hex = new HexSim({
      seed: 1, radius: 3000, bodies: [a, b],
      ships: [ship("materialHarvester", 1700, 2500), ship("materialHarvester", 3500, 2500), ship("materialDepot", 2600, 3500), ship("materialDepot", 2600, 3700)],
    });
    for (let t = 0; t < 30 * 20; t++) hex.step();
    expect(new Set([hex.rawSource[2], hex.rawSource[3]])).toEqual(new Set([1, 2]));
    for (const d of [2, 3]) expect(rawOf(hex, d).filter((v) => v > 0)).toHaveLength(1); // never mixed

    // A third planet has nowhere to go: both depots hold another source's mix.
    const c = planet(3, 1000, 4000, [0, 0, 1, 0, 0]);
    const solo = new HexSim({ seed: 1, radius: 3000, bodies: [c], ships: [ship("materialHarvester", 1100, 4000), ship("materialDepot", 3000, 1500)] });
    solo.raw[1 * M + 0] = 10;
    solo.rawSource[1] = 99;
    for (let t = 0; t < 30 * 20; t++) solo.step();
    expect(c.amount).toBe(c.total);
  });

  it("refines a depot's raw mix into the chosen material, losing the rest", () => {
    const hex = new HexSim({ seed: 1, radius: 3000, ships: [ship("refinery", 1000, 1000), ship("materialDepot", 1200, 1000)] });
    hex.raw.set([60, 20, 0, 0, 20], 1 * M); // stable materials only
    hex.rawSource[1] = 4;
    hex.queue({ kind: "refine", tick: 0, player: PLAYER, material: 1 });
    for (let t = 0; t < 30 * 10; t++) hex.step(); // 3 a second: 30 of the 100 refined
    expect(sum(rawOf(hex, 1))).toBeCloseTo(70, 6);
    expect(stockOf(hex, 1)[1]).toBeCloseTo(30 * 0.2, 6);
    for (let t = 0; t < 30 * 30; t++) hex.step();
    expect(sum(rawOf(hex, 1))).toBe(0);
    expect(stockOf(hex, 1)[1]).toBeCloseTo(20, 6);
    expect(hex.rawSource[1]).toBe(-1); // ready for a new source
    expect(hex.inputLog).toHaveLength(1);
  });

  it("decays radioactives, and grows organics only in a depot with charge", () => {
    const hex = new HexSim({ seed: 1, radius: 3000, ships: [ship("materialDepot", 1000, 1000), ship("materialDepot", 1500, 1000)] });
    hex.stock[0 * M + 2] = 100;
    hex.stock[0 * M + 3] = 100;
    hex.stock[1 * M + 3] = 100;
    hex.charge[1] = 0; // out of charge
    for (let t = 0; t < 30 * 60; t++) hex.step();
    expect(stockOf(hex, 0)[2]).toBeCloseTo(100 * Math.pow(1 - 0.693 / 18000, 1800), 6); // about 93
    expect(stockOf(hex, 0)[3]).toBeGreaterThan(103);
    expect(stockOf(hex, 1)[3]).toBe(100);
  });

  it("blows up a depot holding volatiles when it's destroyed, hurting ships near it on both sides", () => {
    const hex = new HexSim({
      seed: 1, radius: 3000,
      ships: [ship("materialDepot", 1000, 1000), ship("fighter", 1040, 1000), ship("fighter", 1000, 1060, ENEMY), ship("fighter", 1500, 1500)],
    });
    hex.stock[0 * M + 1] = 500;
    hex.hp[0] = 1;
    let blasts = 0;
    for (let t = 0; t < 60 && blasts === 0; t++) {
      hex.step();
      blasts = hex.blasts.length / 3;
    }
    expect(blasts).toBe(1);
    expect(hex.alive[0]).toBe(0);
    // 70 damage at the centre, out to about 85: both nearby fighters are gone, the far one untouched.
    expect(hex.alive[1]).toBe(0);
    expect(hex.alive[2]).toBe(0);
    expect(hex.hp[3]).toBe(20);
  });

  it("starts with metals, carries materials between hexes, and spends them", () => {
    const w = new World(kit({ radius: 600, playerFleet: { ...emptyFleet(), materialDepot: 1 }, moveEnergy: 0 }));
    expect(w.stores().materials).toEqual([300, 0, 0, 0, 0]);
    w.queue({ to: "world", kind: "move", tick: 0, player: PLAYER, from: HOME, dest: EAST, ships: { materialDepot: 1 } });
    for (let t = 0; t < 30 * 120 && !w.hexAt(EAST); t++) w.step();
    expect(slotsOf(w.hexAt(EAST)!, "materialDepot")).toHaveLength(1);
    expect(w.stores().materials[0]).toBe(300);
    expect(w.spend(PLAYER, HOME, { metals: 400 })).toBe(false);
    expect(w.spend(PLAYER, HOME, { metals: 100, energy: 2000 })).toBe(false); // there's no energy
    expect(w.spend(PLAYER, HOME, { metals: 100 })).toBe(true);
    expect(w.stores().materials[0]).toBe(200);
  });
});

describe("the starting kit", () => {
  it("keeps itself charged at home for ten minutes, left alone", () => {
    // Docks and depots hold still, so slow ships can reach a berth before they run out.
    const w = new World(kit({ seed: 7 }));
    const home = w.hexAt(HOME)!;
    const start = home.aliveCount[PLAYER];
    let worst = 0;
    for (let t = 0; t < 30 * 600; t++) {
      w.step();
      if (t % 30 === 0) worst = Math.max(worst, w.summary().hexes[0]!.depleted ?? 0);
    }
    expect(worst).toBe(0);
    expect(home.aliveCount[PLAYER]).toBe(start);
    expect(w.stores().energy).toBeGreaterThan(500);
  });
});

describe("spending", () => {
  const build = (tick: number, classId: FleetClassId): ScheduledInput => ({ to: "world", kind: "build", tick, player: PLAYER, classId });
  const move = (tick: number, ships: Record<string, number> | null): ScheduledInput =>
    ({ to: "world", kind: "move", tick, player: PLAYER, from: HOME, dest: EAST, ships });

  it("builds a ship next to the flagship and pays for it", () => {
    const w = new World(kit());
    const home = w.hexAt(HOME)!;
    const before = w.stores();
    w.queue(build(0, "fighter"));
    w.step();
    expect(w.inputLog).toHaveLength(1);
    const fighters = slotsOf(home, "fighter");
    expect(fighters).toHaveLength(7);
    const cost = SHIP_CLASSES.fighter.buildCost!;
    const after = w.stores();
    expect(after.energy).toBeCloseTo(before.energy - cost.energy!, 0); // the harvester adds a little meanwhile
    expect(after.materials[0]).toBeCloseTo(before.materials[0]! - cost.metals!, 6);
    // Close to the flagship, at full charge.
    const f = home.flagship[PLAYER];
    const n = fighters[fighters.length - 1]!;
    const d = Math.sqrt((home.x[n]! - home.x[f]!) ** 2 + (home.y[n]! - home.y[f]!) ** 2);
    expect(d).toBeLessThan(80);
    expect(home.charge[n]).toBeGreaterThan(SHIP_CLASSES.fighter.charge! - 1);
  });

  it("refuses what isn't discovered, can't be afforded, or would be one dock too many", () => {
    const w = new World(kit({ stores: { energy: 1000, metals: 70 } }));
    expect(w.cantBuild(PLAYER, "rammer")).toBe("not discovered");
    expect(w.cantBuild(PLAYER, "refinery")).toBeNull();
    w.queue(build(0, "rammer"));
    w.queue(build(0, "refinery")); // 70 metals: all there is
    w.queue(build(0, "fighter")); // nothing left to pay with
    w.step();
    expect(w.inputLog.map((i) => (i as { classId: string }).classId)).toEqual(["refinery"]);
    expect(w.cantBuild(PLAYER, "fighter")).toBe("can't afford");

    const rich = new World(kit({ stores: { energy: 2000, metals: 1000 } }));
    for (let k = 0; k < 3; k++) rich.queue(build(0, "chargingDock"));
    rich.step();
    expect(slotsOf(rich.hexAt(HOME)!, "chargingDock")).toHaveLength(MAX_DOCKS);
    expect(rich.cantBuild(PLAYER, "chargingDock")).toBe(`at most ${MAX_DOCKS} per hex`);
  });

  it("charges energy for each ship moved, weighted by mass, and refuses moves it can't pay for", () => {
    const w = new World(kit({ stores: { energy: 50, metals: 0 } }));
    expect(w.moveCost(PLAYER, HOME, EAST, { fighter: 4 })).toBe(4 * MOVE_ENERGY);
    expect(w.moveCost(PLAYER, HOME, EAST, null)).toBe(MOVE_ENERGY * (6 + 3 + 4 + 3 + 3 + 4 + 3 + 4));
    w.queue(move(0, { fighter: 4 }));
    w.queue(move(0, { refinery: 1, materialDepot: 1 })); // 40 energy, but only 30 left: refused
    w.step();
    expect(w.inputLog).toHaveLength(1);
    expect(w.stores().energy).toBeCloseTo(50 - 4 * MOVE_ENERGY, 0);
    // Redirecting ships already on their way costs nothing more: of all six fighters, two pay.
    expect(w.moveCost(PLAYER, HOME, { q: 0, r: -1 }, { fighter: 6 })).toBe(2 * MOVE_ENERGY);
  });

  it("drops a bot fleet into a hex for debugging", () => {
    const w = new World(kit({ radius: 600 }));
    w.queue({ to: "world", kind: "debugBots", tick: 0, player: PLAYER, at: EAST, points: 40 });
    w.step();
    w.step();
    const east = w.hexAt(EAST)!;
    expect(east.aliveCount[ENEMY]).toBeGreaterThan(0);
    expect(east.aliveCount[PLAYER]).toBe(0);
  });
});
