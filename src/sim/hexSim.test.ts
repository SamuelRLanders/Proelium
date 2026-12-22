import { describe, expect, it } from "vitest";
import { randomFleet } from "./ai";
import { EDGE_NORMALS, inArena } from "./arena";
import { defaultFleet, emptyFleet, fleetCost, POINT_CAP, type Fleet } from "./fleet";
import { DETECTION_RANGE, ENEMY, ENEMY_ARRIVAL_TICKS, HexSim, PLAYER, stateHash, type HexSetup, type Input, type ShipPlacement } from "./hexSim";
import { NO_HEX, ShipRegistry } from "./registry";
import { Rng } from "./rng";
import { SHIP_CLASSES, SHIP_CLASS_IDS } from "./shipClasses";

const setup = (over: Partial<HexSetup> = {}): HexSetup => ({ seed: 42, radius: 1500, playerFleet: defaultFleet(), ...over });

function run(s: HexSetup, inputs: Input[], maxTicks: number): HexSim {
  const b = new HexSim(s);
  for (const input of inputs) b.queue(input);
  while (b.tick < maxTicks && b.phase !== "over") b.step();
  return b;
}

/** Ships on each team, by class. */
function fleetOf(b: HexSim, team: number): Fleet {
  const f = emptyFleet();
  for (let i = 0; i < b.count; i++) {
    if (b.team[i] === team) f[SHIP_CLASS_IDS[b.cls[i]!]!] += 1 / SHIP_CLASSES[SHIP_CLASS_IDS[b.cls[i]!]!].groupSize;
  }
  return f;
}

describe("HexSim", () => {
  it("is deterministic: same setup and inputs give identical state", () => {
    const a = run(setup(), [], 30 * 120);
    const b = run(setup(), [], 30 * 120);
    expect(stateHash(a)).toBe(stateHash(b));
    expect(a.tick).toBe(b.tick);
    expect(a.winner).toBe(b.winner);
  });

  it("produces a different battle from a different seed", () => {
    const a = run(setup({ seed: 1 }), [], 400);
    const b = run(setup({ seed: 2 }), [], 400);
    expect(stateHash(a)).not.toBe(stateHash(b));
  });

  it("finishes with a winner", () => {
    const b = run(setup(), [], 30 * 300);
    expect(b.phase).toBe("over");
    expect([PLAYER, ENEMY, -1]).toContain(b.winner);
  });

  it("starts with the player's fleet in formation around the centre, waiting for the enemy", () => {
    const b = new HexSim(setup());
    expect(b.phase).toBe("approach");
    expect(fleetOf(b, PLAYER)).toEqual(defaultFleet());
    expect(b.aliveCount[ENEMY]).toBe(0);
    const { cx, cy } = b.arena;
    for (let i = 0; i < b.count; i++) expect(Math.hypot(b.x[i]! - cx, b.y[i]! - cy)).toBeLessThan(250);
  });

  it("brings the enemy in through one edge when its arrival time comes", () => {
    const b = new HexSim(setup());
    while (b.tick < ENEMY_ARRIVAL_TICKS) b.step();
    expect(b.phase).toBe("approach");
    expect(b.aliveCount[ENEMY]).toBe(0);
    b.step();
    expect(b.phase).toBe("battle");
    expect(b.battleStartTick).toBe(ENEMY_ARRIVAL_TICKS);
    const { cx, cy, apothem } = b.arena;
    // Every enemy ship is near the same edge.
    const edgeOf = (i: number) => EDGE_NORMALS.findIndex(([nx, ny]) => (b.x[i]! - cx) * nx + (b.y[i]! - cy) * ny > apothem - 300);
    const edges = new Set<number>();
    for (let i = 0; i < b.count; i++) if (b.team[i] === ENEMY) edges.add(edgeOf(i));
    expect(edges.size).toBe(1);
    expect([...edges][0]).toBeGreaterThanOrEqual(0);
  });

  it("makes a random enemy fleet worth what the player's fleet is worth", () => {
    const b = new HexSim(setup());
    while (b.phase === "approach") b.step();
    const cost = fleetCost(fleetOf(b, ENEMY));
    expect(cost).toBeLessThanOrEqual(fleetCost(defaultFleet()));
    expect(cost).toBeGreaterThan(fleetCost(defaultFleet()) - 2);
  });

  it("uses the enemy fleet it's given", () => {
    const enemyFleet = { ...emptyFleet(), frigate: 2, interceptor: 3 };
    const b = new HexSim(setup({ enemyFleet, enemyArrivalTicks: 0 }));
    b.step();
    expect(fleetOf(b, ENEMY)).toEqual(enemyFleet);
  });

  it("keeps every ship inside the hexagon", () => {
    const b = new HexSim(setup({ radius: 900 }));
    while (b.tick < 30 * 60 && b.phase !== "over") {
      b.step();
      for (let i = 0; i < b.count; i++) if (b.alive[i]) expect(inArena(b.arena, b.x[i]!, b.y[i]!, -1e-6)).toBe(true);
    }
  });

  it("loses as soon as the enemy arrives if the player has no ships", () => {
    const b = run(setup({ playerFleet: emptyFleet() }), [], 1000);
    expect(b.phase).toBe("over");
    expect(b.winner).toBe(ENEMY);
    expect(b.tick).toBe(ENEMY_ARRIVAL_TICKS + 1);
  });

  it("runs the same when started later on the global clock, just shifted in time", () => {
    const shift = (inputs: Input[], by: number) => inputs.map((i) => ({ ...i, tick: i.tick + by }));
    const inputs: Input[] = [{ kind: "target", tick: 40, player: PLAYER, x: 600, y: 600 }];
    const a = run(setup(), inputs, 600);
    const b = run(setup({ startTick: 5000 }), shift(inputs, 5000), 5600);
    expect(b.tick).toBe(a.tick + 5000);
    expect(b.battleStartTick).toBe(a.battleStartTick + 5000);
    expect(b.count).toBe(a.count);
    expect(Array.from(b.x.subarray(0, b.count))).toEqual(Array.from(a.x.subarray(0, a.count)));
    expect(Array.from(b.hp.subarray(0, b.count))).toEqual(Array.from(a.hp.subarray(0, a.count)));
  });

  /** Ships placed by hand, around the centre of a radius-1500 arena. */
  const placed = (ships: ShipPlacement[], over: Partial<HexSetup> = {}) => new HexSim(setup({ ships, ...over }));
  const at = (team: number, classId: ShipPlacement["classId"], x: number, y: number): ShipPlacement => ({ team, classId, x, y });

  it("places hand-placed ships and starts the battle at once", () => {
    const b = placed([at(PLAYER, "fighter", 1300, 1500), at(ENEMY, "drone", 1400, 1500)]);
    expect(b.phase).toBe("battle");
    expect(b.count).toBe(4); // a drone group is three drones
    expect(b.aliveCount).toEqual([1, 3]);
  });

  it("finds the same nearest enemy as a brute-force search", () => {
    const rng = new Rng(3);
    const ships = Array.from({ length: 120 }, (_, k) => at(k % 2, "fighter", 400 + rng.next() * 1800, 600 + rng.next() * 1800));
    const b = placed(ships);
    b.step(); // grid built
    for (let i = 0; i < b.count; i++) {
      if (!b.alive[i]) continue;
      let best = -1, bestD2 = DETECTION_RANGE ** 2;
      for (let j = 0; j < b.count; j++) {
        if (!b.alive[j] || b.team[j] === b.team[i]) continue;
        const d2 = (b.x[j]! - b.x[i]!) ** 2 + (b.y[j]! - b.y[i]!) ** 2;
        if (d2 <= bestD2) { bestD2 = d2; best = j; }
      }
      const got = b.nearestEnemy(i);
      if (best < 0) expect(got).toBe(-1);
      else expect((b.x[got]! - b.x[i]!) ** 2 + (b.y[got]! - b.y[i]!) ** 2).toBe(bestD2);
    }
  });

  it("only sees enemies within detection range, on a big sparse map too", () => {
    const spots = [[3200, 600], [3200, 5800], [2400, 3000], [1000, 3000], [4500, 3000], [2600, 3100]];
    const b = placed([...spots.map(([x, y]) => at(PLAYER, "fighter", x!, y!)), at(ENEMY, "fighter", 2500, 3000), at(ENEMY, "fighter", 4600, 3100)], { radius: 3000 });
    b.step();
    let seen = 0, unseen = 0;
    for (let i = 0; i < b.count; i++) {
      if (!b.alive[i]) continue;
      let best = -1, bestD2 = DETECTION_RANGE ** 2;
      for (let j = 0; j < b.count; j++) {
        if (!b.alive[j] || b.team[j] === b.team[i]) continue;
        const d2 = (b.x[j]! - b.x[i]!) ** 2 + (b.y[j]! - b.y[i]!) ** 2;
        if (d2 <= bestD2) { bestD2 = d2; best = j; }
      }
      const got = b.nearestEnemy(i);
      if (best < 0) {
        expect(got).toBe(-1);
        unseen++;
      } else {
        expect((b.x[got]! - b.x[i]!) ** 2 + (b.y[got]! - b.y[i]!) ** 2).toBe(bestD2);
        seen++;
      }
    }
    expect(unseen).toBeGreaterThan(0);
    expect(seen).toBeGreaterThan(0);
  });

  it("missiles fly, then splash-damage every enemy near the impact", () => {
    const b = placed([at(PLAYER, "missileBoat", 1000, 1500), at(ENEMY, "drone", 1200, 1500), at(ENEMY, "drone", 1200, 1520), at(ENEMY, "drone", 2400, 600)]);
    let launched = false, blasted = false;
    let maxHit = 0;
    for (let t = 0; t < 300 && b.phase !== "over"; t++) {
      const before = b.aliveCount[ENEMY];
      b.step();
      if (b.missileCount > 0) launched = true;
      if (b.blasts.length > 0) {
        blasted = true;
        maxHit = Math.max(maxHit, before - b.aliveCount[ENEMY]);
      }
    }
    expect(launched).toBe(true);
    expect(blasted).toBe(true);
    expect(maxHit).toBeGreaterThan(1); // one missile destroyed several drones
  });

  it("runs every ship class without errors and stays deterministic", () => {
    const fleet = { ...emptyFleet(), drone: 5, interceptor: 5, fighter: 5, heavyFighter: 5, missileBoat: 5, frigate: 5 };
    const a = run(setup({ playerFleet: fleet }), [], 30 * 200);
    const b = run(setup({ playerFleet: fleet }), [], 30 * 200);
    expect(a.phase).toBe("over");
    expect(stateHash(a)).toBe(stateHash(b));
  });

  describe("movement", () => {
    /**
     * One player fighter, and one enemy fighter far off. Without `enemy`, that ship is taken off
     * the board but still counted, so the battle runs on with the player alone.
     */
    function lone(x: number, y: number, enemy = false): HexSim {
      const b = placed([at(PLAYER, "fighter", x, y), at(ENEMY, "fighter", enemy ? x + 300 : 1300, enemy ? y : 100)], { radius: 2400 });
      if (!enemy) b.alive[1] = 0;
      return b;
    }
    const C = { x: 2400 * (Math.sqrt(3) / 2), y: 2400 };

    it("heads for the centre when it sees no enemy, then circles it", () => {
      const b = lone(C.x - 1400, C.y + 1500);
      for (let t = 0; t < 30 * 40; t++) b.step();
      expect(b.target[0]).toBe(-1);
      // Over the next 20 s it keeps moving around the centre without closing in on it.
      let minD = Infinity, maxD = 0, minSpeed = Infinity;
      const angles = new Set<number>();
      for (let t = 0; t < 30 * 20; t++) {
        b.step();
        const d = Math.hypot(b.x[0]! - C.x, b.y[0]! - C.y);
        minD = Math.min(minD, d);
        maxD = Math.max(maxD, d);
        minSpeed = Math.min(minSpeed, Math.hypot(b.vx[0]!, b.vy[0]!));
        angles.add(Math.floor((Math.atan2(b.y[0]! - C.y, b.x[0]! - C.x) / Math.PI + 1) * 4)); // octant
      }
      expect(minD).toBeGreaterThan(150);
      expect(maxD).toBeLessThan(450);
      expect(minSpeed).toBeGreaterThan(1);
      expect(angles.size).toBe(8); // went all the way round
    });

    it("follows the target point, and goes back to the centre when it's cleared", () => {
      const b = lone(C.x - 1400, C.y + 1500);
      b.queue({ kind: "target", tick: b.tick, player: PLAYER, x: C.x - 1300, y: C.y + 400 });
      for (let t = 0; t < 30 * 20; t++) b.step();
      expect(Math.hypot(b.x[0]! - (C.x - 1300), b.y[0]! - (C.y + 400))).toBeLessThan(450);
      b.queue({ kind: "clearTarget", tick: b.tick, player: PLAYER });
      for (let t = 0; t < 30 * 30; t++) b.step();
      expect(Math.hypot(b.x[0]! - C.x, b.y[0]! - C.y)).toBeLessThan(450);
      expect(b.inputLog.map((i) => i.kind)).toEqual(["target", "clearTarget"]);
    });

    it("moves a target point set outside the arena onto its edge", () => {
      const b = lone(C.x, C.y);
      b.queue({ kind: "target", tick: b.tick, player: PLAYER, x: -500, y: C.y });
      b.step();
      expect(b.targetX[PLAYER]).toBeCloseTo(0, 6);
      expect(b.targetY[PLAYER]).toBeCloseTo(C.y, 6);
    });

    it("attacks an enemy it can see instead of going to the target", () => {
      const b = lone(C.x, C.y - 1500, true);
      b.queue({ kind: "target", tick: b.tick, player: PLAYER, x: C.x - 1500, y: C.y + 800 });
      for (let t = 0; t < 30 * 20 && b.phase !== "over"; t++) b.step();
      expect(b.phase).toBe("over"); // it went for the enemy in sight and settled it
    });
  });

  describe("yielding", () => {
    it("ends the battle at once with the other side winning, and replays", () => {
      const inputs: Input[] = [{ kind: "yield", tick: 150, player: PLAYER }];
      const a = run(setup(), inputs, 3000);
      expect(a.phase).toBe("over");
      expect(a.winner).toBe(ENEMY);
      expect(a.yielded).toBe(PLAYER);
      expect(a.tick).toBe(151);
      expect(a.aliveCount[PLAYER]).toBeGreaterThan(0);
      const b = run(setup(), a.inputLog, 3000);
      expect(stateHash(b)).toBe(stateHash(a));
    });

    it("can't yield before the enemy arrives", () => {
      const b = new HexSim(setup());
      b.queue({ kind: "yield", tick: 0, player: PLAYER });
      b.step();
      expect(b.phase).toBe("approach");
      expect(b.yielded).toBe(-1);
    });
  });

  describe("global ids", () => {
    /** Every live ship's id resolves to its own slot in this hex; dead ships' ids resolve to nothing. */
    function expectRegistryMatches(b: HexSim): void {
      const seen = new Set<number>();
      for (let i = 0; i < b.count; i++) {
        const id = b.gid[i]!;
        expect(seen.has(id)).toBe(false);
        seen.add(id);
        if (b.alive[i]) expect([b.registry.hexOf(id), b.registry.slotOf(id)]).toEqual([b.hexId, i]);
        else expect(b.registry.hexOf(id)).toBe(NO_HEX);
      }
    }

    it("gives every ship its own id, which the registry resolves to its slot", () => {
      const b = new HexSim(setup(), new ShipRegistry(), 3);
      while (b.tick < 30 * 60 && b.phase !== "over") {
        b.step();
        if (b.tick % 20 === 0) expectRegistryMatches(b);
      }
      expect(b.registry.count).toBe(b.count);
      expectRegistryMatches(b);
    });

    it("hands out the same ids on replay", () => {
      const a = run(setup(), [], 600);
      const b = run(setup(), a.inputLog, 600);
      expect(Array.from(b.gid.subarray(0, b.count))).toEqual(Array.from(a.gid.subarray(0, a.count)));
    });
  });

  it("generates valid random enemy fleets", () => {
    const rng = new Rng(9);
    for (let k = 0; k < 50; k++) {
      const cost = fleetCost(randomFleet(rng));
      expect(cost).toBeLessThanOrEqual(POINT_CAP);
      expect(cost).toBeGreaterThan(POINT_CAP - 2);
    }
  });
});
