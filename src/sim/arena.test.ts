import { describe, expect, it } from "vitest";
import { AXIAL_DIRS, confinePoint, EDGE_NORMALS, edgeEntry, inArena, makeArena, spiral, SQRT3 } from "./arena";
import { Rng } from "./rng";

describe("arena", () => {
  const a = makeArena(1000);

  it("is a pointy-top hexagon centred in its bounding box", () => {
    expect(a.width).toBeCloseTo(SQRT3 * 1000, 9);
    expect(a.height).toBe(2000);
    expect(inArena(a, a.cx, a.cy - 999)).toBe(true); // just below the top vertex
    expect(inArena(a, a.cx, a.cy - 1001)).toBe(false);
    expect(inArena(a, a.cx + a.apothem - 1, a.cy)).toBe(true); // flat right side
    expect(inArena(a, a.cx + a.apothem + 1, a.cy)).toBe(false);
    expect(inArena(a, 5, 5)).toBe(false); // bounding-box corner
  });

  it("has each edge face the neighbour in the matching axial direction", () => {
    // Axial to pixel for pointy-top hexes: x = sqrt(3) * (q + r / 2), y = 1.5 * r.
    AXIAL_DIRS.forEach(([q, r], k) => {
      const x = SQRT3 * (q + r / 2), y = 1.5 * r;
      const len = Math.hypot(x, y);
      expect(x / len).toBeCloseTo(EDGE_NORMALS[k]![0], 9);
      expect(y / len).toBeCloseTo(EDGE_NORMALS[k]![1], 9);
    });
  });

  it("moves outside points onto the edge, and leaves inside points alone", () => {
    const inside = [a.cx + 10, a.cy - 20];
    expect(confinePoint(a, inside)).toBe(false);
    expect(inside).toEqual([a.cx + 10, a.cy - 20]);
    const rng = new Rng(4);
    for (let k = 0; k < 200; k++) {
      const p = [rng.range(-1000, 3000), rng.range(-1000, 3000)];
      confinePoint(a, p);
      expect(inArena(a, p[0]!, p[1]!, -1e-6)).toBe(true);
    }
  });

  it("spirals out from the centre over distinct lattice cells", () => {
    const cells = spiral(37, 10); // centre + rings 1..3
    expect(cells.slice(0, 2)).toEqual([0, 0]);
    const keys = new Set<string>();
    for (let k = 0; k < 37; k++) {
      const x = cells[k * 2]!, y = cells[k * 2 + 1]!;
      keys.add(`${Math.round(x * 1000)},${Math.round(y * 1000)}`);
      expect(Math.hypot(x, y)).toBeLessThanOrEqual(30 + 1e-9);
      // Ring 1 holds the six neighbours, all exactly one spacing away.
      if (k >= 1 && k <= 6) expect(Math.hypot(x, y)).toBeCloseTo(10, 9);
    }
    expect(keys.size).toBe(37);
  });

  it("brings ships in through one edge, inside the arena", () => {
    const rng = new Rng(1);
    for (let edge = 0; edge < 6; edge++) {
      const spots = edgeEntry(rng, a, edge, 150, 30);
      const [nx, ny] = EDGE_NORMALS[edge]!;
      for (let k = 0; k < 150; k++) {
        const x = spots[k * 2]!, y = spots[k * 2 + 1]!;
        expect(inArena(a, x, y)).toBe(true);
        expect((x - a.cx) * nx + (y - a.cy) * ny).toBeGreaterThan(a.apothem * 0.5);
      }
    }
  });
});
