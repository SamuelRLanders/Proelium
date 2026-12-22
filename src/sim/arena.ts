import type { Rng } from "./rng";

/**
 * Geometry of a hex's arena: a pointy-top hexagon (two vertices straight up and down, flat
 * sides left and right), the same orientation as the hex map's axial coordinates. Each of the six
 * edges faces one neighbouring hex. Arena coordinates put the hexagon's bounding box at (0, 0)
 * to (width, height), with the centre at (cx, cy).
 *
 * Deterministic: only +, -, *, / and sqrt.
 */

export const SQRT3 = Math.sqrt(3);
const S = SQRT3 / 2;

/**
 * Outward unit normal of each edge. Edge k faces the neighbour in axial direction AXIAL_DIRS[k]
 * (y points down, so (0, 1) is the neighbour down and to the right).
 */
export const EDGE_NORMALS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.5, S],
  [-0.5, S],
  [-1, 0],
  [-0.5, -S],
  [0.5, -S],
];

/** Axial (q, r) offset of the neighbour each edge faces, matching EDGE_NORMALS. */
export const AXIAL_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

export interface Arena {
  /** Centre to vertex, world units. */
  radius: number;
  /** Centre to the middle of an edge. */
  apothem: number;
  /** Bounding box size. */
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export function makeArena(radius: number): Arena {
  const apothem = radius * S;
  return { radius, apothem, width: apothem * 2, height: radius * 2, cx: apothem, cy: radius };
}

/** Whether (x, y) lies inside the arena, shrunk by `margin` on every side. */
export function inArena(a: Arena, x: number, y: number, margin = 0): boolean {
  const dx = Math.abs(x - a.cx), dy = Math.abs(y - a.cy);
  const lim = a.apothem - margin;
  return dx <= lim && dx * 0.5 + dy * S <= lim;
}

/**
 * Moves (out[0], out[1]) back inside the arena (shrunk by `margin`) if it's outside, by pushing
 * it in along each edge's normal it has crossed. Returns whether it moved.
 */
export function confinePoint(a: Arena, out: Float64Array | number[], margin = 0): boolean {
  let moved = false;
  const lim = a.apothem - margin;
  // Near a corner a point can be outside two edges; a second pass settles it.
  for (let pass = 0; pass < 2; pass++) {
    let any = false;
    for (const [nx, ny] of EDGE_NORMALS) {
      const d = (out[0]! - a.cx) * nx + (out[1]! - a.cy) * ny - lim;
      if (d > 0) {
        out[0]! -= nx * d;
        out[1]! -= ny * d;
        any = true;
      }
    }
    if (!any) break;
    moved = true;
  }
  return moved;
}

/**
 * The first `n` cells of a hexagonal lattice with `spacing` between neighbours, spiralling out
 * from (0, 0): the centre cell, then ring 1, ring 2 and so on. Returned as [x0, y0, x1, y1, ...].
 */
export function spiral(n: number, spacing: number): number[] {
  const out: number[] = [];
  const push = (q: number, r: number) => {
    // Axial to pixel, scaled so neighbouring cells are exactly `spacing` apart.
    if (out.length < n * 2) out.push(spacing * (q + r * 0.5), spacing * S * r);
  };
  push(0, 0);
  for (let k = 1; out.length < n * 2; k++) {
    // Start at the cell k steps in direction 4, then walk each of the six sides of the ring.
    let q = AXIAL_DIRS[4]![0] * k, r = AXIAL_DIRS[4]![1] * k;
    for (let side = 0; side < 6; side++) {
      for (let step = 0; step < k; step++) {
        push(q, r);
        q += AXIAL_DIRS[side]![0];
        r += AXIAL_DIRS[side]![1];
      }
    }
  }
  return out;
}

/**
 * Where `n` ships entering through edge `edge` start: rows parallel to the edge, just inside
 * it, filling inward, with a little seeded jitter. Returned as [x0, y0, x1, y1, ...].
 */
export function edgeEntry(rng: Rng, a: Arena, edge: number, n: number, spacing: number): number[] {
  const [nx, ny] = EDGE_NORMALS[edge]!;
  const tx = -ny, ty = nx; // along the edge
  const perRow = Math.max(1, Math.floor((a.radius * 0.7) / spacing));
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const row = Math.floor(k / perRow);
    const inRow = Math.min(perRow, n - row * perRow);
    const col = (k % perRow) - (inRow - 1) / 2;
    const depth = a.apothem - spacing * 2 - row * spacing;
    const jx = (rng.next() - 0.5) * spacing * 0.3, jy = (rng.next() - 0.5) * spacing * 0.3;
    out.push(a.cx + nx * depth + tx * col * spacing + jx, a.cy + ny * depth + ty * col * spacing + jy);
  }
  return out;
}
