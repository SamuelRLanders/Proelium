import { describe, expect, it } from "vitest";
import { makeArena } from "./arena";
import { edgeToward, hexCenter, hexDistance, hexSeed, neighbor, ring } from "./map";

describe("hex map", () => {
  const O = { q: 0, r: 0 };

  it("finds neighbours and the edge that faces each one", () => {
    for (let k = 0; k < 6; k++) {
      const n = neighbor(O, k);
      expect(hexDistance(O, n)).toBe(1);
      expect(edgeToward(O, n)).toBe(k);
      expect(edgeToward(n, O)).toBe((k + 3) % 6);
    }
    expect(edgeToward(O, { q: 2, r: 0 })).toBe(-1);
    expect(edgeToward(O, O)).toBe(-1);
  });

  it("measures distance in steps", () => {
    expect(hexDistance(O, { q: 3, r: -1 })).toBe(3);
    expect(hexDistance({ q: -2, r: 1 }, { q: 1, r: 1 })).toBe(3);
  });

  it("lists rings of hexes", () => {
    expect(ring(O, 0)).toEqual([O]);
    for (const n of [1, 2, 3]) {
      const r = ring({ q: 2, r: -1 }, n);
      expect(r).toHaveLength(6 * n);
      expect(new Set(r.map((h) => `${h.q},${h.r}`)).size).toBe(6 * n);
      for (const h of r) expect(hexDistance(h, { q: 2, r: -1 })).toBe(n);
    }
  });

  it("tiles arenas edge to edge", () => {
    const a = makeArena(1000);
    for (let k = 0; k < 6; k++) {
      const c = hexCenter(neighbor(O, k), 1000);
      expect(Math.hypot(c.x, c.y)).toBeCloseTo(2 * a.apothem, 9);
    }
  });

  it("seeds each hex from the world seed and its place, not the order it's visited", () => {
    const seeds = new Set<number>();
    for (const h of ring(O, 2)) seeds.add(hexSeed(7, h, 0));
    expect(seeds.size).toBe(12);
    expect(hexSeed(7, { q: 1, r: 2 }, 0)).toBe(hexSeed(7, { q: 1, r: 2 }, 0));
    expect(hexSeed(7, { q: 1, r: 2 }, 1)).not.toBe(hexSeed(7, { q: 1, r: 2 }, 0));
    expect(hexSeed(8, { q: 1, r: 2 }, 0)).not.toBe(hexSeed(7, { q: 1, r: 2 }, 0));
  });
});
