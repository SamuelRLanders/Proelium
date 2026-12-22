import { describe, expect, it } from "vitest";
import { startingFleet } from "./fleet";
import { PLAYER, stateHash } from "./hexSim";
import { clonePlain, decodeSave, encodeSave, SAVE_VERSION } from "./save";
import { HOME, STARTING_STORES, World, type WorldSave } from "./world";

describe("save files", () => {
  it("round-trips typed arrays and -0 exactly", () => {
    const data = { f: new Float64Array([0.1, -0, 1e-300, -2.5]), i: new Int32Array([-1, 7]), u: new Uint8Array([0, 255, 3]), e: new Int8Array([-1]), z: -0, n: [1, -0] };
    const back = decodeSave(encodeSave(data)) as typeof data;
    expect(back.f).toBeInstanceOf(Float64Array);
    expect([...back.f]).toEqual([...data.f]);
    expect(Object.is(back.f[1], -0)).toBe(true);
    expect([...back.i]).toEqual([-1, 7]);
    expect([...back.u]).toEqual([0, 255, 3]);
    expect([...back.e]).toEqual([-1]);
    expect(Object.is(back.z, -0)).toBe(true);
    expect(Object.is(back.n[1], -0)).toBe(true);
    // Every length of byte array, for the base64 padding.
    for (let n = 0; n < 7; n++) {
      const u = new Uint8Array(n).map((_, k) => k * 37 + 1);
      expect([...(decodeSave(encodeSave(u)) as Uint8Array)]).toEqual([...u]);
    }
  });

  it("copies deeply", () => {
    const a = { x: [1, { y: new Int32Array([2]) }] };
    const b = clonePlain(a);
    (b.x[1] as { y: Int32Array }).y[0] = 9;
    expect((a.x[1] as { y: Int32Array }).y[0]).toBe(2);
  });
});

describe("saving a world", () => {
  it("carries on exactly, with pending orders, and the original keeps running unchanged", () => {
    const setup = { seed: 3, radius: 1200, playerFleet: startingFleet(), stores: STARTING_STORES };
    const a = new World(setup);
    a.queue({ to: "world", kind: "build", tick: 40, player: PLAYER, classId: "fighter" });
    a.queue({ to: HOME, kind: "waypoint", tick: 90, player: PLAYER, x: 400, y: 500 });
    a.queue({ to: "world", kind: "move", tick: 120, player: PLAYER, from: HOME, dest: { q: 1, r: 0 }, ships: { fighter: 3 } });
    for (let t = 0; t < 30; t++) a.step();
    const save = a.save();
    expect(save.version).toBe(SAVE_VERSION);
    const b = World.load(clonePlain(save));
    for (let t = 0; t < 900; t++) {
      a.step();
      b.step();
    }
    expect(b.tick).toBe(a.tick);
    expect(b.coords).toEqual(a.coords);
    expect(b.hexes.map(stateHash)).toEqual(a.hexes.map(stateHash));
    expect(b.summary()).toEqual(a.summary());
    expect(b.registry.count).toBe(a.registry.count);
    // The loaded game's log holds only what came after the save.
    expect(b.inputLog.map((i) => i.kind)).toEqual(["build", "waypoint", "move"]);
  });

  it("refuses a save of another version", () => {
    const save = new World({ seed: 1, radius: 600, playerFleet: startingFleet() }).save();
    expect(() => World.load({ ...save, version: SAVE_VERSION + 1 } as WorldSave)).toThrow(/version/);
  });
});
