import { AXIAL_DIRS, SQRT3 } from "./arena";

/**
 * The hex map: endless, in axial coordinates (q, r), pointy-top like the arenas, so edge k of
 * every arena faces the neighbour at AXIAL_DIRS[k]. Every coordinate is a hex; only the ones with
 * ships in them are simulated (world.ts). What a hex holds will be generated from the world seed
 * and its coordinates (planets and stars arrive in Milestone 3); for now hexes are empty space.
 */

/** A hex's position on the map, in axial coordinates. */
export interface HexCoord {
  q: number;
  r: number;
}

export function coordKey(at: HexCoord): string {
  return `${at.q},${at.r}`;
}

export function sameHex(a: HexCoord, b: HexCoord): boolean {
  return a.q === b.q && a.r === b.r;
}

/** The neighbour beyond edge `edge` (0-5). */
export function neighbor(at: HexCoord, edge: number): HexCoord {
  const [dq, dr] = AXIAL_DIRS[edge]!;
  return { q: at.q + dq, r: at.r + dr };
}

/** The edge of `from` that faces `to`, or -1 if they aren't neighbours. */
export function edgeToward(from: HexCoord, to: HexCoord): number {
  const dq = to.q - from.q, dr = to.r - from.r;
  return AXIAL_DIRS.findIndex(([q, r]) => q === dq && r === dr);
}

/** Steps between two hexes. */
export function hexDistance(a: HexCoord, b: HexCoord): number {
  const dq = a.q - b.q, dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Every hex exactly `n` steps from `at`, in a fixed order (n = 0: just `at`). */
export function ring(at: HexCoord, n: number): HexCoord[] {
  if (n === 0) return [{ q: at.q, r: at.r }];
  const out: HexCoord[] = [];
  let h = { q: at.q + AXIAL_DIRS[4]![0] * n, r: at.r + AXIAL_DIRS[4]![1] * n };
  for (let side = 0; side < 6; side++) {
    for (let k = 0; k < n; k++) {
      out.push(h);
      h = neighbor(h, side);
    }
  }
  return out;
}

/**
 * Where a hex's centre sits on the plane, for an arena of this radius: neighbouring arenas tile
 * it exactly. For drawing (the sim works in each hex's own coordinates).
 */
export function hexCenter(at: HexCoord, radius: number): { x: number; y: number } {
  return { x: radius * SQRT3 * (at.q + at.r / 2), y: radius * 1.5 * at.r };
}

/**
 * The seed for a hex's arena when it starts being simulated for the `visit`-th time (from 0):
 * from the world seed and the coordinates only, so it doesn't depend on the order hexes are visited.
 */
export function hexSeed(worldSeed: number, at: HexCoord, visit: number): number {
  let h = Math.imul(worldSeed ^ 0x9e3779b9, 0x85ebca6b);
  for (const v of [at.q, at.r, visit]) {
    h = Math.imul(h ^ (v | 0), 0xcc9e2d51);
    h = (h << 15) | (h >>> 17);
    h = Math.imul(h, 0x1b873593);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}
