import { describe, expect, it } from "vitest";
import { randomFleet } from "./ai";
import { Battle, DEBRIS_ARM_TICKS, DEBRIS_DAMAGE, DEBRIS_LIFE_TICKS, DETECTION_RANGE, ENEMY, PLAYER, stateHash, type BattleSetup, type Input, type SpawnInput } from "./battle";
import { defaultFleet, emptyFleet, fleetCost, POINT_CAP } from "./fleet";
import { Rng } from "./rng";

const setup = (over: Partial<BattleSetup> = {}): BattleSetup => ({
  seed: 42,
  width: 1200,
  height: 800,
  deployTicks: 30,
  playerFleet: defaultFleet(),
  ...over,
});

/** Places the whole default fleet in a column on the left during deployment. */
function deployInputs(): SpawnInput[] {
  const f = defaultFleet();
  const inputs: SpawnInput[] = [];
  let n = 0;
  for (const classId of ["heavyFighter", "fighter", "drone"] as const) {
    for (let k = 0; k < f[classId]; k++, n++) {
      inputs.push({ tick: n % 25, player: PLAYER, classId, x: 100 + (n % 4) * 30, y: 40 + Math.floor(n / 4) * 45 });
    }
  }
  return inputs;
}

function run(s: BattleSetup, inputs: Input[], maxTicks: number): Battle {
  const b = new Battle(s);
  for (const input of inputs) b.queue(input);
  while (b.tick < maxTicks && b.phase !== "over") b.step();
  return b;
}

describe("Battle", () => {
  it("is deterministic: same setup and inputs give identical state", () => {
    const a = run(setup(), deployInputs(), 2500);
    const b = run(setup(), deployInputs(), 2500);
    expect(stateHash(a)).toBe(stateHash(b));
    expect(a.tick).toBe(b.tick);
    expect(a.winner).toBe(b.winner);
  });

  it("produces a different battle from a different seed", () => {
    const a = run(setup({ seed: 1 }), deployInputs(), 200);
    const b = run(setup({ seed: 2 }), deployInputs(), 200);
    expect(stateHash(a)).not.toBe(stateHash(b));
  });

  it("finishes with a winner", () => {
    const b = run(setup(), deployInputs(), 30 * 180);
    expect(b.phase).toBe("over");
    expect([PLAYER, ENEMY, -1]).toContain(b.winner);
  });

  it("starts the battle once the player is ready", () => {
    const b = new Battle(setup({ deployTicks: undefined, playerFleet: { ...emptyFleet(), fighter: 1 } }));
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 300, y: 300 });
    b.queue({ kind: "ready", tick: 5, player: PLAYER });
    for (let t = 0; t < 5; t++) b.step();
    expect(b.phase).toBe("deploy");
    b.step();
    expect(b.phase).toBe("battle");
    expect(b.battleStartTick).toBe(5);
    expect(b.aliveCount[ENEMY]).toBeGreaterThan(0);
    expect(b.inputLog.map((i) => i.kind ?? "spawn")).toEqual(["spawn", "ready"]);
  });

  it("waits for ready as long as it takes when there is no deployment limit", () => {
    const b = new Battle(setup({ deployTicks: undefined, playerFleet: { ...emptyFleet(), fighter: 1 } }));
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 300, y: 300 });
    for (let t = 0; t < 3000; t++) b.step();
    expect(b.phase).toBe("deploy");
    expect(b.battleStartTick).toBe(-1);
  });

  it("ignores ready while the player still has ships to place", () => {
    const b = new Battle(setup({ deployTicks: undefined, playerFleet: { ...emptyFleet(), fighter: 2 } }));
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 300, y: 300 });
    b.queue({ kind: "ready", tick: 1, player: PLAYER });
    for (let t = 0; t < 5; t++) b.step();
    expect(b.phase).toBe("deploy");
    b.queue({ tick: 5, player: PLAYER, classId: "fighter", x: 340, y: 300 });
    b.queue({ kind: "ready", tick: 5, player: PLAYER });
    b.step();
    expect(b.phase).toBe("battle");
    expect(b.inputLog.map((i) => i.kind ?? "spawn")).toEqual(["spawn", "spawn", "ready"]);
  });

  it("replays an early start exactly from the input log", () => {
    const inputs: Input[] = [...deployInputs(), { kind: "ready", tick: 26, player: PLAYER }];
    const a = run(setup({ deployTicks: 600 }), inputs, 1500);
    const b = run(setup({ deployTicks: 600 }), a.inputLog, 1500);
    expect(a.battleStartTick).toBe(26);
    expect(stateHash(b)).toBe(stateHash(a));
  });

  it("ignores ready after deployment", () => {
    const b = new Battle(setup());
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 300, y: 300 });
    for (let t = 0; t < 40; t++) b.step();
    b.queue({ kind: "ready", tick: b.tick, player: PLAYER });
    b.step();
    expect(b.inputLog.every((i) => i.kind !== "ready")).toBe(true);
    expect(b.battleStartTick).toBe(30);
  });

  it("keeps ships stationary during deployment", () => {
    const b = new Battle(setup());
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 300, y: 300 });
    for (let t = 0; t < 20; t++) b.step();
    expect([b.x[0], b.y[0]]).toEqual([300, 300]);
  });

  it("places three independent drones per drone group", () => {
    const b = new Battle(setup());
    b.queue({ tick: 0, player: PLAYER, classId: "drone", x: 300, y: 300 });
    b.step();
    expect(b.count).toBe(3);
    expect(b.aliveCount[PLAYER]).toBe(3);
    expect(b.stock[PLAYER].drone).toBe(defaultFleet().drone - 1);
  });

  it("rejects placements beyond the player's stock", () => {
    const b = new Battle(setup({ playerFleet: { ...emptyFleet(), drone: 0, fighter: 1, heavyFighter: 0 } }));
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 100, y: 100 });
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 120, y: 100 });
    b.queue({ tick: 0, player: PLAYER, classId: "heavyFighter", x: 140, y: 100 });
    b.step();
    expect(b.count).toBe(1);
    expect(b.inputLog).toHaveLength(1);
  });

  it("spawns the hidden enemy fleet only when deployment ends", () => {
    const b = new Battle(setup());
    b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 100, y: 100 });
    while (b.tick < 30) b.step();
    expect(b.aliveCount[ENEMY]).toBe(0);
    b.step();
    expect(b.phase === "battle" || b.phase === "over").toBe(true);
    expect(b.aliveCount[ENEMY]).toBeGreaterThan(0);
  });

  it("loses if no ships are on the board, even with unplaced stock", () => {
    const b = run(setup(), [], 100);
    expect(b.phase).toBe("over");
    expect(b.winner).toBe(ENEMY);
    expect(fleetCost(b.stock[PLAYER])).toBeGreaterThan(0);
  });

  it("lets ships be placed after the battle has started", () => {
    const b = new Battle(setup());
    b.queue({ tick: 0, player: PLAYER, classId: "heavyFighter", x: 10, y: 10 });
    while (b.tick < 31) b.step(); // deployment ended at tick 30
    expect(b.phase).toBe("battle");
    const before = b.count;
    b.queue({ tick: b.tick, player: PLAYER, classId: "fighter", x: 20, y: 20 });
    b.step();
    expect(b.count).toBe(before + 1);
  });

  it("finds the same nearest enemy as a brute-force search", () => {
    const b = new Battle(setup());
    b.queue({ tick: 0, player: PLAYER, classId: "heavyFighter", x: 600, y: 400 });
    while (b.tick < 31) b.step(); // enemy deployed, grid built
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

  it("missiles fly, then splash-damage every enemy near the impact", () => {
    // One missile boat vs a tight clump of enemy drones placed by hand (enemy stock is empty until deploy).
    const b = new Battle(setup({ deployTicks: 0, playerFleet: { ...emptyFleet(), missileBoat: 1 } }));
    b.stock[ENEMY].drone = 3;
    b.queue({ tick: 0, player: PLAYER, classId: "missileBoat", x: 100, y: 400 });
    b.queue({ tick: 0, player: ENEMY, classId: "drone", x: 300, y: 400 });
    b.queue({ tick: 0, player: ENEMY, classId: "drone", x: 300, y: 420 });
    b.queue({ tick: 0, player: ENEMY, classId: "drone", x: 1150, y: 50 });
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
    const inputs: SpawnInput[] = Object.entries(fleet).flatMap(([classId, n], c) =>
      Array.from({ length: n }, (_, k) => ({ tick: 0, player: PLAYER, classId: classId as SpawnInput["classId"], x: 80 + c * 40, y: 100 + k * 60 })),
    );
    const a = run(setup({ playerFleet: fleet }), inputs, 3000);
    const b = run(setup({ playerFleet: fleet }), inputs, 3000);
    expect(a.phase).toBe("over");
    expect(stateHash(a)).toBe(stateHash(b));
  });

  it("only sees enemies within detection range, on a big sparse map too", () => {
    const b = new Battle(setup({ width: 7200, height: 4500 }));
    const spots = [[50, 50], [7150, 4450], [3600, 2250], [1000, 3000], [5000, 800]];
    for (const [x, y] of spots) b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: x!, y: y! });
    b.stock[PLAYER].fighter += spots.length;
    while (b.tick < 31) b.step();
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
    expect(seen + unseen).toBeGreaterThan(spots.length);
  });

  describe("movement", () => {
    /**
     * One player fighter, and one enemy fighter in the far corner. Without `enemy`, that ship is
     * taken off the board but still counted, so the battle runs on with the player alone.
     */
    function lone(x: number, y: number, enemy = false): Battle {
      const b = new Battle(setup({ width: 4000, height: 4000, deployTicks: 0, playerFleet: { ...emptyFleet(), fighter: 1 } }));
      b.stock[ENEMY].fighter = 1;
      b.queue({ tick: 0, player: PLAYER, classId: "fighter", x, y });
      b.queue({ tick: 0, player: ENEMY, classId: "fighter", x: 3990, y: 10 });
      b.step();
      // Don't let the generated enemy fleet interfere: keep only the hand-placed ship.
      for (let i = enemy ? 2 : 1; i < b.count; i++) b.alive[i] = 0;
      b.aliveCount[ENEMY] = 1;
      return b;
    }

    it("heads for the map center when it sees no enemy, then circles it", () => {
      const b = lone(500, 3500);
      for (let t = 0; t < 30 * 40; t++) b.step();
      expect(b.target[0]).toBe(-1);
      // Over the next 20 s it keeps moving around the center without closing in on it.
      let minD = Infinity, maxD = 0, minSpeed = Infinity;
      const angles = new Set<number>();
      for (let t = 0; t < 30 * 20; t++) {
        b.step();
        const d = Math.hypot(b.x[0]! - 2000, b.y[0]! - 2000);
        minD = Math.min(minD, d);
        maxD = Math.max(maxD, d);
        minSpeed = Math.min(minSpeed, Math.hypot(b.vx[0]!, b.vy[0]!));
        angles.add(Math.floor((Math.atan2(b.y[0]! - 2000, b.x[0]! - 2000) / Math.PI + 1) * 4)); // octant
      }
      expect(minD).toBeGreaterThan(150);
      expect(maxD).toBeLessThan(450);
      expect(minSpeed).toBeGreaterThan(1);
      expect(angles.size).toBe(8); // went all the way round
    });

    it("follows the target point, and goes back to the center when it's cleared", () => {
      const b = lone(500, 3500);
      b.queue({ kind: "target", tick: b.tick, player: PLAYER, x: 600, y: 2400 });
      for (let t = 0; t < 30 * 20; t++) b.step();
      expect(Math.hypot(b.x[0]! - 600, b.y[0]! - 2400)).toBeLessThan(450);
      b.queue({ kind: "clearTarget", tick: b.tick, player: PLAYER });
      for (let t = 0; t < 30 * 30; t++) b.step();
      expect(Math.hypot(b.x[0]! - 2000, b.y[0]! - 2000)).toBeLessThan(450);
      expect(b.inputLog.map((i) => i.kind ?? "spawn")).toEqual(["spawn", "spawn", "target", "clearTarget"]);
    });

    it("attacks an enemy it can see instead of going to the target", () => {
      const b = lone(3900, 300, true);
      b.queue({ kind: "target", tick: b.tick, player: PLAYER, x: 200, y: 3800 });
      for (let t = 0; t < 30 * 20 && b.phase !== "over"; t++) b.step();
      expect(b.phase).toBe("over"); // it went for the enemy in sight and settled it
    });

    it("ignores target points during deployment", () => {
      const b = new Battle(setup({ deployTicks: undefined }));
      b.queue({ kind: "target", tick: 0, player: PLAYER, x: 100, y: 100 });
      b.step();
      expect(b.hasTarget[PLAYER]).toBe(false);
      expect(b.inputLog).toHaveLength(0);
    });
  });

  describe("yielding", () => {
    it("ends the battle at once with the other side winning, and replays", () => {
      const inputs: Input[] = [...deployInputs(), { kind: "yield", tick: 200, player: PLAYER }];
      const a = run(setup(), inputs, 3000);
      expect(a.phase).toBe("over");
      expect(a.winner).toBe(ENEMY);
      expect(a.yielded).toBe(PLAYER);
      expect(a.tick).toBe(201);
      expect(a.aliveCount[PLAYER]).toBeGreaterThan(0);
      const b = run(setup(), a.inputLog, 3000);
      expect(stateHash(b)).toBe(stateHash(a));
    });

    it("can't yield during deployment", () => {
      const b = new Battle(setup({ deployTicks: undefined }));
      b.queue({ kind: "yield", tick: 0, player: PLAYER });
      b.step();
      expect(b.phase).toBe("deploy");
      expect(b.yielded).toBe(-1);
    });
  });

  describe("removing placed ships", () => {
    const fleet = { ...emptyFleet(), drone: 2, fighter: 2 };

    it("takes back the nearest group and returns it to stock", () => {
      const b = new Battle(setup({ deployTicks: undefined, playerFleet: fleet }));
      b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 100, y: 100 });
      b.queue({ tick: 0, player: PLAYER, classId: "drone", x: 300, y: 300 });
      b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 500, y: 500 });
      b.step();
      expect(b.count).toBe(5);
      b.queue({ kind: "remove", tick: b.tick, player: PLAYER, x: 302, y: 301, radius: 10 });
      b.step();
      // The whole drone bundle went, and the ships after it moved down.
      expect(b.count).toBe(2);
      expect(b.aliveCount[PLAYER]).toBe(2);
      expect(b.stock[PLAYER].drone).toBe(2);
      expect([b.x[1], b.y[1]]).toEqual([500, 500]);
      expect(b.rosterVersion).toBe(1);
    });

    it("does nothing when no ship is within the radius", () => {
      const b = new Battle(setup({ deployTicks: undefined, playerFleet: fleet }));
      b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 100, y: 100 });
      b.queue({ kind: "remove", tick: 0, player: PLAYER, x: 200, y: 200, radius: 20 });
      b.step();
      expect(b.count).toBe(1);
      expect(b.inputLog).toHaveLength(1);
    });

    it("can't remove ships once the battle has started", () => {
      const b = new Battle(setup({ playerFleet: fleet }));
      b.queue({ tick: 0, player: PLAYER, classId: "fighter", x: 100, y: 100 });
      while (b.tick < 31) b.step();
      const alive = b.aliveCount[PLAYER];
      b.queue({ kind: "remove", tick: b.tick, player: PLAYER, x: b.x[0]!, y: b.y[0]!, radius: 50 });
      b.step();
      expect(b.aliveCount[PLAYER]).toBe(alive);
      expect(b.inputLog.some((i) => i.kind === "remove")).toBe(false);
    });

    it("can place a removed group again, and replays exactly", () => {
      const inputs: Input[] = [
        { tick: 0, player: PLAYER, classId: "drone", x: 100, y: 100 },
        { tick: 0, player: PLAYER, classId: "drone", x: 140, y: 100 },
        { tick: 0, player: PLAYER, classId: "fighter", x: 180, y: 100 },
        { tick: 0, player: PLAYER, classId: "fighter", x: 220, y: 100 },
        { kind: "remove", tick: 3, player: PLAYER, x: 100, y: 100, radius: 10 },
        { kind: "ready", tick: 4, player: PLAYER }, // ignored: a drone bundle is back in stock
        { tick: 6, player: PLAYER, classId: "drone", x: 100, y: 600 },
        { kind: "ready", tick: 7, player: PLAYER },
      ];
      const a = run(setup({ deployTicks: undefined, playerFleet: fleet }), inputs, 1200);
      expect(a.battleStartTick).toBe(7);
      const b = run(setup({ deployTicks: undefined, playerFleet: fleet }), a.inputLog, 1200);
      expect(stateHash(b)).toBe(stateHash(a));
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

  describe("debris", () => {
    /** A battle already in its battle phase, with one player ship of each given class placed far from the enemy. */
    function battleWith(classes: SpawnInput["classId"][]): Battle {
      const fleet = { ...emptyFleet() };
      for (const c of classes) fleet[c]++;
      const b = new Battle(setup({ width: 12000, height: 7500, deployTicks: 1, playerFleet: fleet }));
      classes.forEach((classId, k) => b.queue({ tick: 0, player: PLAYER, classId, x: 300, y: 300 + k * 400 }));
      b.step();
      b.step(); // battle phase: enemy deployed, grids built
      expect(b.phase).toBe("battle");
      return b;
    }

    it("leaves more debris from bigger ships", () => {
      const pieces = (classId: SpawnInput["classId"]) => {
        const b = battleWith([classId]);
        const before = b.debrisCount;
        b.hp[0] = 0.5;
        // Kill it through the normal damage path.
        (b as unknown as { damage(t: number, n: number): void }).damage(0, 1);
        expect(b.alive[0]).toBe(0);
        return b.debrisCount - before;
      };
      const drone = pieces("drone");
      const fighter = pieces("fighter");
      const frigate = pieces("frigate");
      expect(drone).toBeGreaterThanOrEqual(1);
      expect(fighter).toBeGreaterThan(drone);
      expect(frigate).toBeGreaterThan(fighter);
    });

    it("damages a ship that hits it, destroying the piece", () => {
      const b = battleWith(["heavyFighter"]);
      const hp = b.hp[0]!;
      b.addDebris(b.x[0]!, b.y[0]!, 3);
      const d = b.debrisCount - 1;
      b.darmed[d] = b.tick; // armed right away, so the ship can't slip clear first
      b.step();
      b.step();
      expect(b.dalive[d]).toBe(0);
      expect(b.alive[0]).toBe(1); // a heavy fighter survives
      expect(b.hp[0]).toBe(hp - DEBRIS_DAMAGE);
    });

    it("destroys small ships that hit it", () => {
      const b = battleWith(["interceptor"]);
      b.addDebris(b.x[0]!, b.y[0]!, 2);
      b.darmed[b.debrisCount - 1] = b.tick;
      b.step();
      b.step();
      expect(b.alive[0]).toBe(0);
    });

    it("is harmless for a moment after it appears", () => {
      const b = battleWith(["interceptor"]);
      b.addDebris(b.x[0]!, b.y[0]!, 2);
      for (let t = 0; t < DEBRIS_ARM_TICKS - 1; t++) b.step();
      expect(b.alive[0]).toBe(1);
    });

    it("disappears after its lifetime", () => {
      const b = battleWith(["heavyFighter"]);
      b.addDebris(3000, 3000, 4);
      const d = b.debrisCount - 1;
      let expiredAt = -1;
      for (let t = 0; t < DEBRIS_LIFE_TICKS + 5; t++) {
        b.step();
        if (b.debrisExpired.includes(d)) expiredAt = b.tick;
      }
      expect(b.dalive[d]).toBe(0);
      expect(expiredAt).toBe(b.dexpire[d]! + 1);
      expect(b.debrisRemoved).not.toContain(d);
    });

    it("is steered around by ships flying toward it", () => {
      // Wait until the ship is moving, then drop debris right in its path.
      const flyAt = (steer: boolean) => {
        const b = battleWith(["heavyFighter"]);
        if (!steer) (b as unknown as { avoidDebris: () => Float64Array }).avoidDebris = () => new Float64Array(2);
        for (let t = 0; t < 30; t++) b.step();
        const sp = Math.sqrt(b.vx[0]! ** 2 + b.vy[0]! ** 2);
        expect(sp).toBeGreaterThan(0);
        b.addDebris(b.x[0]! + (b.vx[0]! / sp) * 70, b.y[0]! + (b.vy[0]! / sp) * 70, 4);
        const d = b.debrisCount - 1;
        b.darmed[d] = b.tick;
        for (let t = 0; t < 60; t++) b.step();
        return b.dalive[d] === 1;
      };
      expect(flyAt(false)).toBe(false); // flying straight, it would hit
      expect(flyAt(true)).toBe(true);
    });

    it("stays deterministic", () => {
      const a = run(setup(), deployInputs(), 2500);
      const c = run(setup(), deployInputs(), 2500);
      expect(a.debrisCount).toBeGreaterThan(0);
      expect(stateHash(a)).toBe(stateHash(c));
    });
  });
});
