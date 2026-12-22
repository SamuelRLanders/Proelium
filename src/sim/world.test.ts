import { describe, expect, it } from "vitest";
import { defaultFleet, emptyFleet } from "./fleet";
import { PLAYER, stateHash, type HexSetup } from "./hexSim";
import { World, type HexInput, type WorldSetup } from "./world";

const A = { q: 0, r: 0 };
const B = { q: 1, r: -1 };

const hexSetup = (seed: number): HexSetup => ({ seed, width: 1200, height: 800, deployTicks: 30, playerFleet: defaultFleet() });
const twoHexes = (): WorldSetup => ({ hexes: [{ at: A, setup: hexSetup(1) }, { at: B, setup: hexSetup(2) }] });

/** A few fighters placed in hex `to`. */
function spawns(to: { q: number; r: number }, x: number): HexInput[] {
  return [0, 1, 2].map((k) => ({ to, tick: k, player: PLAYER, classId: "fighter", x, y: 100 + k * 60 }));
}

function run(setup: WorldSetup, inputs: HexInput[], ticks: number): World {
  const w = new World(setup);
  for (const input of inputs) w.queue(input);
  for (let t = 0; t < ticks; t++) w.step();
  return w;
}

describe("World", () => {
  it("routes each input to the hex it's addressed to", () => {
    const w = run(twoHexes(), [...spawns(A, 100), ...spawns(B, 900)], 5);
    const a = w.hexes[0]!, b = w.hexes[1]!;
    expect(w.hexAt(A)).toBe(a);
    expect(w.hexAt(B)).toBe(b);
    expect(a.count).toBe(3);
    expect(b.count).toBe(3);
    expect(Array.from(a.x.subarray(0, 3))).toEqual([100, 100, 100]);
    expect(Array.from(b.x.subarray(0, 3))).toEqual([900, 900, 900]);
    expect(w.inputLog).toHaveLength(6);
  });

  it("drops inputs for a hex that isn't simulated", () => {
    const w = run(twoHexes(), spawns({ q: 5, r: 5 }, 100), 5);
    expect(w.hexes.every((h) => h.count === 0)).toBe(true);
    expect(w.inputLog).toHaveLength(0);
  });

  it("keeps every hex on the global tick, even after its battle ends", () => {
    const w = run(twoHexes(), spawns(A, 100), 200);
    expect(w.tick).toBe(200);
    for (const h of w.hexes) expect(h.tick).toBe(200);
    expect(w.hexes[1]!.phase).toBe("over"); // nobody placed anything in B
  });

  it("gives ships in different hexes different global ids", () => {
    const w = run(twoHexes(), [...spawns(A, 100), ...spawns(B, 900)], 40);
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
      ...spawns(A, 100),
      ...spawns(B, 300),
      { to: B, kind: "target", tick: 35, player: PLAYER, x: 600, y: 400 },
      { to: A, kind: "target", tick: 5, player: PLAYER, x: 600, y: 400 }, // ignored: still deploying
    ];
    const a = run(twoHexes(), inputs, 400);
    const b = run(twoHexes(), a.inputLog as HexInput[], 400);
    expect(a.inputLog.map((i) => i.kind ?? "spawn")).toEqual(["spawn", "spawn", "spawn", "spawn", "spawn", "spawn", "target"]);
    expect(b.hexes.map(stateHash)).toEqual(a.hexes.map(stateHash));
  });

  it("rejects inputs for past ticks and duplicate hexes", () => {
    const w = run(twoHexes(), [], 3);
    expect(() => w.queue({ to: A, tick: 2, player: PLAYER, classId: "fighter", x: 0, y: 0 })).toThrow();
    const dup = { seed: 1, width: 100, height: 100, playerFleet: emptyFleet() };
    expect(() => new World({ hexes: [{ at: A, setup: dup }, { at: { ...A }, setup: dup }] })).toThrow();
  });
});
