import { describe, expect, it } from "vitest";
import { defaultFleet, emptyFleet } from "./fleet";
import { ENEMY, PLAYER, stateHash, type HexSetup } from "./hexSim";
import { World, type HexInput, type WorldSetup } from "./world";

const A = { q: 0, r: 0 };
const B = { q: 1, r: -1 };

const hexSetup = (seed: number, playerFleet = defaultFleet()): HexSetup => ({ seed, radius: 1500, playerFleet });
const twoHexes = (): WorldSetup => ({ hexes: [{ at: A, setup: hexSetup(1) }, { at: B, setup: hexSetup(2) }] });

/** A target point for hex `to`. */
const target = (to: { q: number; r: number }, tick: number, x: number, y: number): HexInput => ({ to, kind: "waypoint", tick, player: PLAYER, x, y });

function run(setup: WorldSetup, inputs: HexInput[], ticks: number): World {
  const w = new World(setup);
  for (const input of inputs) w.queue(input);
  for (let t = 0; t < ticks; t++) w.step();
  return w;
}

describe("World", () => {
  it("routes each input to the hex it's addressed to", () => {
    const w = run(twoHexes(), [target(A, 0, 100, 900), target(B, 1, 1200, 700)], 5);
    const a = w.hexes[0]!, b = w.hexes[1]!;
    expect(w.hexAt(A)).toBe(a);
    expect(w.hexAt(B)).toBe(b);
    expect([a.waypointX[PLAYER], a.waypointY[PLAYER]]).toEqual([100, 900]);
    expect([b.waypointX[PLAYER], b.waypointY[PLAYER]]).toEqual([1200, 700]);
    expect(w.inputLog).toHaveLength(2);
  });

  it("drops inputs for a hex that isn't simulated", () => {
    const w = run(twoHexes(), [target({ q: 5, r: 5 }, 0, 100, 100)], 5);
    expect(w.hexes.every((h) => !h.hasWaypoint[PLAYER])).toBe(true);
    expect(w.inputLog).toHaveLength(0);
  });

  it("keeps every hex on the global tick, even after its battle ends", () => {
    // In B only an enemy ship is left: that battle is over at once.
    const over: HexSetup = { seed: 3, radius: 500, playerFleet: emptyFleet(), ships: [{ team: ENEMY, classId: "fighter", x: 400, y: 500 }] };
    const w = run({ hexes: [{ at: A, setup: hexSetup(1) }, { at: B, setup: over }] }, [], 200);
    expect(w.tick).toBe(200);
    for (const h of w.hexes) expect(h.tick).toBe(200);
    expect(w.hexes[1]!.phase).toBe("over");
  });

  it("gives ships in different hexes different global ids", () => {
    const w = run(twoHexes(), [], 200);
    const ids = w.hexes.flatMap((h) => Array.from(h.gid.subarray(0, h.count)));
    expect(new Set(ids).size).toBe(ids.length);
    w.hexes.forEach((h, hexId) => {
      expect(h.hexId).toBe(hexId);
      for (let i = 0; i < h.count; i++) {
        if (h.alive[i]) expect([w.registry.hexOf(h.gid[i]!), w.registry.slotOf(h.gid[i]!)]).toEqual([hexId, i]);
      }
    });
  });

  it("replays exactly from the setup and its input log", () => {
    const inputs: HexInput[] = [
      target(A, 10, 300, 1500),
      target(B, 30, 2000, 1500),
      { to: B, kind: "clearWaypoint", tick: 200, player: PLAYER },
      { to: A, kind: "clearWaypoint", tick: 5, player: PLAYER }, // ignored: no target yet
    ];
    const a = run(twoHexes(), inputs, 600);
    const b = run(twoHexes(), a.inputLog as HexInput[], 600);
    expect(a.inputLog.map((i) => i.kind)).toEqual(["waypoint", "waypoint", "clearWaypoint"]);
    expect(b.hexes.map(stateHash)).toEqual(a.hexes.map(stateHash));
  });

  it("rejects inputs for past ticks and duplicate hexes", () => {
    const w = run(twoHexes(), [], 3);
    expect(() => w.queue(target(A, 2, 0, 0))).toThrow();
    const dup = { seed: 1, radius: 100, playerFleet: emptyFleet() };
    expect(() => new World({ hexes: [{ at: A, setup: dup }, { at: { ...A }, setup: dup }] })).toThrow();
  });
});
