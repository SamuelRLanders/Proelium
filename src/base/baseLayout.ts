/**
 * The player's home base: buildings placed on a hex grid around their star.
 *
 * Cells are pointy-top hexagons in axial coordinates (q, r), with hex (0, 0) on the star. A
 * cell's squared distance from the star is proportional to q² + qr + r² (an integer), so the base
 * is every cell whose norm falls in a band: clear of the star, inside the outer edge. A building's
 * footprint is a fixed set of cell offsets, so it has the same shape and size anywhere. All
 * integer logic with no DOM, so a server can validate layouts too.
 */

export type BuildingType = "hq" | "shipyard" | "lab" | "solar" | "batteries" | "storage";

/** Axial hex coordinates. */
export type Hex = readonly [q: number, r: number];

/** Neighbour offsets, clockwise from east (with y pointing down, as on screen). */
export const HEX_DIRS: readonly Hex[] = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

/** Squared distance from the star in units of (inradius × 2)²: q² + qr + r². */
export function hexNorm(q: number, r: number): number {
  return q * q + q * r + r * r;
}

/** Cells with a norm in [BASE_MIN_NORM, BASE_MAX_NORM] make up the base. */
export const BASE_MIN_NORM = 7;
export const BASE_MAX_NORM = 97;

export function inBase(q: number, r: number): boolean {
  const n = hexNorm(q, r);
  return n >= BASE_MIN_NORM && n <= BASE_MAX_NORM;
}

/** Every cell of the base. */
export function baseCells(): Hex[] {
  const cells: Hex[] = [];
  const reach = Math.ceil(Math.sqrt(BASE_MAX_NORM)) + 1;
  for (let q = -reach * 2; q <= reach * 2; q++) {
    for (let r = -reach * 2; r <= reach * 2; r++) if (inBase(q, r)) cells.push([q, r]);
  }
  return cells;
}

/** Footprint of each building, as cell offsets from its anchor cell. */
export const FOOTPRINTS: Readonly<Record<BuildingType, readonly Hex[]>> = {
  // A flower: a cell and its six neighbours.
  hq: [[0, 0], ...HEX_DIRS],
  // A 2×2 rhombus.
  storage: [[0, 0], [1, 0], [0, 1], [1, 1]],
  // A straight bank of four.
  batteries: [[0, 0], [1, 0], [2, 0], [3, 0]],
  // A triangle.
  shipyard: [[0, 0], [1, 0], [0, 1]],
  // A propeller: a cell and three alternating neighbours.
  lab: [[0, 0], [1, 0], [-1, 1], [0, -1]],
  // A pair.
  solar: [[0, 0], [1, 0]],
};

export interface Building {
  /** Stable id, e.g. "hq" or "solar-3". */
  id: string;
  type: BuildingType;
  /** Anchor cell: footprint offsets are added to it. */
  q: number;
  r: number;
}

export type BaseLayout = readonly Building[];

/** The starting base. Every player owns exactly these buildings for now; layouts only move them. */
export function defaultLayout(): Building[] {
  const solar: [number, number][] = [[2, 1], [-1, 3], [-4, 3], [-3, -1], [0, -3], [3, -3]];
  return [
    ...solar.map(([q, r], i): Building => ({ id: `solar-${i + 1}`, type: "solar", q, r })),
    { id: "batteries-1", type: "batteries", q: 0, r: 4 },
    { id: "batteries-2", type: "batteries", q: -3, r: -4 },
    { id: "storage-1", type: "storage", q: -6, r: 3 },
    { id: "storage-2", type: "storage", q: 5, r: -4 },
    { id: "shipyard", type: "shipyard", q: -7, r: 0 },
    { id: "lab", type: "lab", q: 4, r: -8 },
    { id: "hq", type: "hq", q: 7, r: 0 },
  ];
}

/** Cells a building covers if anchored at (q, r). */
export function footprintCells(type: BuildingType, q: number, r: number): Hex[] {
  return FOOTPRINTS[type].map(([dq, dr]) => [q + dq, r + dr] as const);
}

const key = ([q, r]: Hex) => `${q},${r}`;

function placeable(type: BuildingType, q: number, r: number): boolean {
  return Number.isInteger(q) && Number.isInteger(r) && footprintCells(type, q, r).every(([cq, cr]) => inBase(cq, cr));
}

/** Whether building `id` could be anchored at (q, r): inside the base and not overlapping any other building. */
export function fits(layout: BaseLayout, id: string, q: number, r: number): boolean {
  const b = layout.find((x) => x.id === id);
  if (!b || !placeable(b.type, q, r)) return false;
  const taken = new Set<string>();
  for (const o of layout) if (o.id !== id) for (const c of footprintCells(o.type, o.q, o.r)) taken.add(key(c));
  return footprintCells(b.type, q, r).every((c) => !taken.has(key(c)));
}

/** The layout with building `id` moved to (q, r), or null if it doesn't fit there. */
export function moveBuilding(layout: BaseLayout, id: string, q: number, r: number): Building[] | null {
  if (!fits(layout, id, q, r)) return null;
  return layout.map((b) => (b.id === id ? { ...b, q, r } : b));
}

/** Whether a layout is legal: exactly the default buildings, all inside the base, none overlapping. */
export function isValidLayout(layout: BaseLayout): boolean {
  const expected = defaultLayout();
  if (layout.length !== expected.length) return false;
  const taken = new Set<string>();
  for (const want of expected) {
    const b = layout.find((x) => x.id === want.id);
    if (!b || b.type !== want.type || !placeable(b.type, b.q, b.r)) return false;
    for (const c of footprintCells(b.type, b.q, b.r)) {
      if (taken.has(key(c))) return false;
      taken.add(key(c));
    }
  }
  return true;
}

/** Parses untrusted data (localStorage, later the network) into a layout, or null if it isn't a legal one. */
export function parseLayout(data: unknown): Building[] | null {
  if (!Array.isArray(data)) return null;
  const layout: Building[] = [];
  for (const item of data) {
    if (typeof item !== "object" || item === null) return null;
    const { id, type, q, r } = item as Record<string, unknown>;
    if (typeof id !== "string" || typeof type !== "string" || typeof q !== "number" || typeof r !== "number") return null;
    if (!(type in FOOTPRINTS)) return null;
    layout.push({ id, type: type as BuildingType, q, r });
  }
  return isValidLayout(layout) ? layout : null;
}

/**
 * Like parseLayout, but repairs a layout saved before new buildings existed (or with some broken
 * entries): keeps every building that is still legal where it is, and places the rest at their
 * default spot, or the first free one. Returns null only if the data isn't a layout at all.
 */
export function upgradeLayout(data: unknown): Building[] | null {
  if (!Array.isArray(data)) return null;
  const expected = defaultLayout();
  const placed = new Map<string, Building>();
  const taken = new Set<string>();
  const claim = (b: Building) => {
    placed.set(b.id, b);
    for (const c of footprintCells(b.type, b.q, b.r)) taken.add(key(c));
  };
  const free = (type: BuildingType, q: number, r: number) =>
    placeable(type, q, r) && footprintCells(type, q, r).every((c) => !taken.has(key(c)));

  for (const want of expected) {
    const saved = data.find((x): x is Record<string, unknown> => typeof x === "object" && x !== null && x.id === want.id);
    const q = saved?.q, r = saved?.r;
    if (saved?.type === want.type && typeof q === "number" && typeof r === "number" && free(want.type, q, r)) {
      claim({ ...want, q, r });
    }
  }
  for (const want of expected) {
    if (placed.has(want.id)) continue;
    const spot = free(want.type, want.q, want.r) ? [want.q, want.r] : baseCells().find(([q, r]) => free(want.type, q, r));
    if (!spot) return null;
    claim({ ...want, q: spot[0]!, r: spot[1]! });
  }
  const layout = expected.map((want) => placed.get(want.id)!);
  return isValidLayout(layout) ? layout : null;
}
