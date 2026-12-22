import { describe, expect, it } from "vitest";
import { randomFleet } from "./ai";
import { EDGE_NORMALS, inArena } from "./arena";
import { defaultFleet, emptyFleet, fleetCost, POINT_CAP, type Fleet } from "./fleet";
import { DETECTION_RANGE, ENEMY, ENEMY_ARRIVAL_TICKS, HexSim, PLAYER, stateHash, type HexSetup, type Input, type ShipPlacement } from "./hexSim";
import { NO_HEX, ShipRegistry } from "./registry";
import { Rng } from "./rng";
import { SHIP_CLASS_IDS } from "./shipClasses";

const setup = (over: Partial<HexSetup> = {}): HexSetup => ({ seed: 42, radius: 1500, playerFleet: defaultFleet(), ...over });

function run(s: HexSetup, inputs: Input[], maxTicks: number): HexSim {
  const b = new HexSim(s);
  for (const input of inputs) b.queue(input);
  while (b.tick < maxTicks && b.phase !== "over") b.step();
  return b;
}

/** Ships on each team, by class (not counting flagships). */
function fleetOf(b: HexSim, team: number): Fleet {
  const f = emptyFleet();
  for (let i = 0; i < b.count; i++) {
    const id = SHIP_CLASS_IDS[b.cls[i]!]!;
    if (b.team[i] === team && id !== "flagship") f[id]++;
  }
  return f;
}

describe("HexSim", () => {
  /** Ships placed by hand, around the centre of a radius-1500 arena. */
  const placed = (ships: ShipPlacement[], over: Partial<HexSetup> = {}) => new HexSim(setup({ ships, ...over }));
  const at = (team: number, classId: ShipPlacement["classId"], x: number, y: number): ShipPlacement => ({ team, classId, x, y });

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

  it("starts with the player's flagship at the centre and the fleet in formation around it, waiting for the enemy", () => {
    const b = new HexSim(setup());
    expect(b.phase).toBe("approach");
    expect(fleetOf(b, PLAYER)).toEqual(defaultFleet());
    expect(b.aliveCount[ENEMY]).toBe(0);
    const { cx, cy } = b.arena;
    expect(b.flagship).toEqual([0, -1]); // the bot fleet has no flagship
    expect(SHIP_CLASS_IDS[b.cls[0]!]).toBe("flagship");
    expect([b.x[0], b.y[0]]).toEqual([cx, cy]);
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
    // Every enemy ship is close to the arena's edge, and that edge is the same one for all of them.
    const edges = new Set<number>();
    for (let i = 0; i < b.count; i++) {
      if (b.team[i] !== ENEMY) continue;
      const dots = EDGE_NORMALS.map(([nx, ny]) => (b.x[i]! - cx) * nx + (b.y[i]! - cy) * ny);
      const nearest = dots.indexOf(Math.max(...dots));
      expect(dots[nearest]).toBeGreaterThan(apothem - 300);
      edges.add(nearest);
    }
    expect(edges.size).toBe(1);
  });

  it("makes a random enemy fleet worth what the player's fleet is worth", () => {
    const b = new HexSim(setup());
    while (b.phase === "approach") b.step();
    const cost = fleetCost(fleetOf(b, ENEMY));
    expect(cost).toBeLessThanOrEqual(fleetCost(defaultFleet()));
    expect(cost).toBeGreaterThan(fleetCost(defaultFleet()) - 2);
  });

  it("uses the enemy fleet it's given", () => {
    const enemyFleet = { ...emptyFleet(), rammer: 2, fighter: 3 };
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

  it("sends the flagship in alone when the fleet is empty", () => {
    const b = new HexSim(setup({ playerFleet: emptyFleet() }));
    expect(b.aliveCount[PLAYER]).toBe(1);
    expect(b.flagship[PLAYER]).toBe(0);
  });

  it("ends the battle as soon as a side has no ships", () => {
    const b = new HexSim(setup({ ships: [at(ENEMY, "fighter", 1300, 1500)] }));
    b.step();
    expect(b.phase).toBe("over");
    expect(b.winner).toBe(ENEMY);
  });

  it("forgets a side's flagship once it's destroyed", () => {
    const b = new HexSim(setup({ ships: [at(PLAYER, "flagship", 1300, 1500), at(ENEMY, "fighter", 1400, 1500)] }));
    expect(b.flagship[PLAYER]).toBe(0);
    b.hp[0] = 1;
    while (b.alive[0] && b.tick < 300) b.step();
    expect(b.alive[0]).toBe(0);
    expect(b.flagship[PLAYER]).toBe(-1);
  });

  it("runs the same when started later on the global clock, just shifted in time", () => {
    const shift = (inputs: Input[], by: number) => inputs.map((i) => ({ ...i, tick: i.tick + by }));
    const inputs: Input[] = [{ kind: "waypoint", tick: 40, player: PLAYER, x: 600, y: 600 }];
    const a = run(setup(), inputs, 600);
    const b = run(setup({ startTick: 5000 }), shift(inputs, 5000), 5600);
    expect(b.tick).toBe(a.tick + 5000);
    expect(b.battleStartTick).toBe(a.battleStartTick + 5000);
    expect(b.count).toBe(a.count);
    expect(Array.from(b.x.subarray(0, b.count))).toEqual(Array.from(a.x.subarray(0, a.count)));
    expect(Array.from(b.hp.subarray(0, b.count))).toEqual(Array.from(a.hp.subarray(0, a.count)));
  });

  it("places hand-placed ships and starts the battle at once", () => {
    const b = placed([at(PLAYER, "fighter", 1300, 1500), at(ENEMY, "rammer", 1400, 1500), at(ENEMY, "rammer", 1400, 1530)]);
    expect(b.phase).toBe("battle");
    expect(b.count).toBe(3);
    expect(b.aliveCount).toEqual([1, 2]);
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

  it("rams: hits, bounces off, veers away, then comes back for another hit", () => {
    const b = placed([at(PLAYER, "rammer", 1000, 1500), at(ENEMY, "fighter", 1150, 1500)]);
    let hits = 0, firstHit = -1;
    let hpAfterHit = [0, 0];
    let veeredAway = false;
    while (b.phase !== "over" && b.tick < 30 * 20) {
      const before = [b.hp[0]!, b.hp[1]!];
      b.step();
      if (b.rams.length > 0) {
        hits++;
        if (firstHit < 0) {
          firstHit = b.tick;
          hpAfterHit = [before[0]! - b.hp[0]!, before[1]! - b.hp[1]!];
        }
      }
      // Shortly after the first hit the rammer is moving away from its target.
      if (firstHit >= 0 && b.tick === firstHit + 10 && b.alive[1]) {
        veeredAway = b.vx[0]! * (b.x[1]! - b.x[0]!) + b.vy[0]! * (b.y[1]! - b.y[0]!) < 0;
      }
    }
    expect(hpAfterHit[1]).toBe(16); // the fighter takes the ram's damage
    expect(hpAfterHit[0]).toBeGreaterThanOrEqual(5); // the rammer takes its self-damage (and maybe a laser shot)
    expect(veeredAway).toBe(true);
    expect(hits).toBe(2); // two rams finish a 20-hp fighter
    expect(b.winner).toBe(PLAYER);
    expect(b.alive[0]).toBe(1);
  });

  it("runs every ship class without errors and stays deterministic", () => {
    const fleet = { ...emptyFleet(), fighter: 15, rammer: 12 };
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
      b.queue({ kind: "waypoint", tick: b.tick, player: PLAYER, x: C.x - 1300, y: C.y + 400 });
      for (let t = 0; t < 30 * 20; t++) b.step();
      expect(Math.hypot(b.x[0]! - (C.x - 1300), b.y[0]! - (C.y + 400))).toBeLessThan(450);
      b.queue({ kind: "clearWaypoint", tick: b.tick, player: PLAYER });
      for (let t = 0; t < 30 * 30; t++) b.step();
      expect(Math.hypot(b.x[0]! - C.x, b.y[0]! - C.y)).toBeLessThan(450);
      expect(b.inputLog.map((i) => i.kind)).toEqual(["waypoint", "clearWaypoint"]);
    });

    it("moves a target point set outside the arena onto its edge", () => {
      const b = lone(C.x, C.y);
      b.queue({ kind: "waypoint", tick: b.tick, player: PLAYER, x: -500, y: C.y });
      b.step();
      expect(b.waypointX[PLAYER]).toBeCloseTo(0, 6);
      expect(b.waypointY[PLAYER]).toBeCloseTo(C.y, 6);
    });

    it("attacks an enemy it can see instead of going to the target", () => {
      const b = lone(C.x, C.y - 1500, true);
      b.queue({ kind: "waypoint", tick: b.tick, player: PLAYER, x: C.x - 1500, y: C.y + 800 });
      for (let t = 0; t < 30 * 20 && b.phase !== "over"; t++) b.step();
      expect(b.phase).toBe("over"); // it went for the enemy in sight and settled it
    });
  });

  describe("flying the flagship", () => {
    const steer = (b: HexSim, dx: number, dy: number) => b.queue({ kind: "steer", tick: b.tick, player: PLAYER, dx, dy });
    const speed = (b: HexSim, i: number) => Math.hypot(b.vx[i]!, b.vy[i]!);
    const TOP = 120 / 30; // flagship top speed, per tick

    it("holds still until it's steered, while the fleet circles", () => {
      const b = new HexSim(setup());
      const { cx, cy } = b.arena;
      for (let t = 0; t < ENEMY_ARRIVAL_TICKS - 1; t++) b.step();
      expect([b.x[0], b.y[0]]).toEqual([cx, cy]);
      expect(speed(b, 1)).toBeGreaterThan(1);
    });

    it("heads the way it's steered, turning smoothly, then slows to a stop", () => {
      const b = new HexSim(setup({ playerFleet: emptyFleet() }));
      const { cx, cy } = b.arena;
      steer(b, 1000, 0);
      b.step();
      expect(speed(b, 0)).toBeLessThan(TOP / 2); // it speeds up, not instantly
      for (let t = 0; t < 90; t++) b.step();
      expect(b.vx[0]).toBeCloseTo(TOP, 2);
      expect(b.vy[0]).toBeCloseTo(0, 6);
      expect(b.x[0]).toBeGreaterThan(cx + 150);

      steer(b, 0, -7); // only the direction counts
      b.step();
      expect(b.vx[0]).toBeGreaterThan(TOP / 2); // still mostly heading right after one tick
      for (let t = 0; t < 90; t++) b.step();
      expect(b.vx[0]).toBeCloseTo(0, 2);
      expect(b.vy[0]).toBeCloseTo(-TOP, 2);

      steer(b, 0, 0);
      for (let t = 0; t < 90; t++) b.step();
      expect(speed(b, 0)).toBeLessThan(0.01);
      expect(b.y[0]).toBeLessThan(cy - 150);
    });

    it("logs only steering that changes something", () => {
      const b = new HexSim(setup({ playerFleet: emptyFleet() }));
      steer(b, 0, 0); // already holding still
      steer(b, 3, 4);
      steer(b, 30, 40); // same direction
      b.queue({ kind: "steer", tick: b.tick, player: PLAYER, dx: NaN, dy: 1 });
      b.step();
      expect(b.inputLog).toEqual([{ kind: "steer", tick: 0, player: PLAYER, dx: 3, dy: 4 }]);
      expect([b.steerX[PLAYER], b.steerY[PLAYER]]).toEqual([0.6, 0.8]);
    });

    it("only steers the flagship", () => {
      const a = new HexSim(setup());
      const b = new HexSim(setup());
      steer(b, 1, 0);
      for (let t = 0; t < 30; t++) {
        a.step();
        b.step();
      }
      expect(b.x[0]).toBeGreaterThan(a.x[0]! + 50);
      // The fleet only differs where it makes way for the flagship: the ship farthest from it barely moves.
      const far = a.count - 1;
      expect(Math.hypot(b.x[far]! - a.x[far]!, b.y[far]! - a.y[far]!)).toBeLessThan(0.5);
    });

    it("fires at an enemy in range while it flies", () => {
      const b = placed([at(PLAYER, "flagship", 1000, 1500), at(ENEMY, "fighter", 1200, 1500)]);
      steer(b, 0, 1);
      for (let t = 0; t < 90 && b.phase !== "over"; t++) b.step();
      expect(b.phase).toBe("over");
      expect(b.winner).toBe(PLAYER);
      expect(b.x[0]).toBe(1000); // it kept its own course
    });
  });

  describe("marking an enemy", () => {
    /** Three player fighters in a row, two enemy fighters near them and one far off. */
    function skirmish(): HexSim {
      const b = placed([
        at(PLAYER, "fighter", 1000, 1500),
        at(PLAYER, "fighter", 1000, 1540),
        at(PLAYER, "fighter", 1000, 1580),
        at(ENEMY, "fighter", 1150, 1500), // nearest to every player ship
        at(ENEMY, "fighter", 1400, 1580),
        at(ENEMY, "fighter", 2400, 1500), // out of everyone's sight
      ]);
      for (const i of [3, 4, 5]) b.hp[i] = 1000; // nobody dies during the test
      return b;
    }
    const mark = (b: HexSim, gid: number) => b.queue({ kind: "mark", tick: b.tick, player: PLAYER, gid });

    it("turns every ship that sees the marked enemy onto it", () => {
      const b = skirmish();
      b.step();
      expect([...b.target.subarray(0, 3)]).toEqual([3, 3, 3]);
      mark(b, b.gid[4]!);
      b.step();
      expect(b.mark[PLAYER]).toBe(4);
      expect([...b.target.subarray(0, 3)]).toEqual([4, 4, 4]);
      for (let t = 0; t < 60; t++) b.step();
      expect([...b.target.subarray(0, 3)]).toEqual([4, 4, 4]); // and stays on it
      expect(b.hp[4]).toBeLessThan(1000);
    });

    it("leaves ships that can't see the mark on their own targets", () => {
      const b = skirmish();
      mark(b, b.gid[5]!);
      b.step();
      expect(b.mark[PLAYER]).toBe(5);
      expect([...b.target.subarray(0, 3)]).toEqual([3, 3, 3]);
    });

    it("forgets the mark when it's cleared or the ship is destroyed", () => {
      const b = skirmish();
      mark(b, b.gid[4]!);
      b.step();
      b.queue({ kind: "clearMark", tick: b.tick, player: PLAYER });
      b.step();
      expect(b.mark[PLAYER]).toBe(-1);

      mark(b, b.gid[4]!);
      b.hp[4] = 1;
      for (let t = 0; t < 60 && b.alive[4]; t++) b.step();
      expect(b.alive[4]).toBe(0);
      expect(b.mark[PLAYER]).toBe(-1);
    });

    it("only accepts a living enemy in this hex, and logs only changes", () => {
      const b = skirmish();
      mark(b, b.gid[0]!); // own ship
      mark(b, 999); // no such ship
      mark(b, 1.5);
      mark(b, b.gid[3]!);
      mark(b, b.gid[3]!); // already marked
      b.queue({ kind: "clearMark", tick: b.tick, player: ENEMY }); // nothing to clear
      b.step();
      expect(b.inputLog.map((i) => i.kind)).toEqual(["mark"]);
      expect(b.mark[PLAYER]).toBe(3);
    });

    it("has the flagship shoot the nearest enemy while the mark is out of its range", () => {
      const b = placed([at(PLAYER, "flagship", 1000, 1500), at(ENEMY, "fighter", 1100, 1500), at(ENEMY, "fighter", 1500, 1500)]);
      b.hp[1] = b.hp[2] = 1000;
      mark(b, b.gid[2]!);
      const hit = new Set<number>();
      for (let t = 0; t < 30; t++) {
        b.step();
        for (let k = 0; k < b.shots.length; k += 2) if (b.shots[k] === 0) hit.add(b.shots[k + 1]!);
      }
      expect([...hit]).toEqual([1]);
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
      expect(cost).toBeGreaterThan(POINT_CAP - 3); // less than the cheapest ship left over
    }
  });
});
