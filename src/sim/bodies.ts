import { inArena, makeArena, type Arena } from "./arena";
import { hexSeed, type HexCoord } from "./map";
import { Rng } from "./rng";

/**
 * What a hex holds: celestial bodies. Stars are harvested for solar energy, planets for raw
 * material mixes. Both run dry. A hex's bodies come from the world seed and its coordinates
 * only, so they're the same whatever order hexes are visited in; the world keeps them once
 * generated, so what's been harvested stays harvested.
 */

/** The five material categories, in index order (see DESIGN.md: Exploitation: materials). */
export const MATERIALS = ["metals", "volatiles", "radioactives", "organics", "exotics"] as const;
export type Material = (typeof MATERIALS)[number];
export const MATERIAL_COUNT = MATERIALS.length;
export const METALS = 0, VOLATILES = 1, RADIOACTIVES = 2, ORGANICS = 3, EXOTICS = 4;

export const STAR = 0, PLANET = 1;

export interface Body {
  /** Unique in the world (assigned by the world as hexes are first generated). */
  id: number;
  kind: typeof STAR | typeof PLANET;
  /** What sort of star or planet, for display: an index into STAR_TYPES or PLANET_TYPES. */
  type: number;
  /** Position in its hex's arena. */
  x: number;
  y: number;
  /** Size, world units. */
  radius: number;
  /** What's left: energy for a star, raw material for a planet. */
  amount: number;
  /** What there was to begin with. */
  total: number;
  /** A planet's raw mix: the share of each material (sums to 1). All zero for a star. */
  mix: number[];
}

export interface StarType {
  name: string;
  /** Energy it holds, as a range. */
  amount: [number, number];
  radius: [number, number];
}

export interface PlanetType {
  name: string;
  /** Share of each material, before a little seeded variation. */
  mix: [number, number, number, number, number];
  amount: [number, number];
  radius: [number, number];
  /** How often it turns up, relative to the others. */
  weight: number;
}

// First guesses, to be tuned in playtests.
export const STAR_TYPES: readonly StarType[] = [
  { name: "red dwarf", amount: [15000, 25000], radius: [50, 70] },
  { name: "yellow star", amount: [25000, 40000], radius: [70, 95] },
  { name: "blue giant", amount: [40000, 60000], radius: [95, 130] },
];

export const PLANET_TYPES: readonly PlanetType[] = [
  { name: "rocky", mix: [0.7, 0.12, 0.1, 0.06, 0.02], amount: [2500, 5000], radius: [25, 45], weight: 4 },
  { name: "gas giant", mix: [0.05, 0.8, 0.05, 0.08, 0.02], amount: [5000, 9000], radius: [55, 85], weight: 2 },
  { name: "ice", mix: [0.1, 0.5, 0.05, 0.33, 0.02], amount: [2000, 4000], radius: [25, 40], weight: 2 },
  { name: "living", mix: [0.15, 0.15, 0.02, 0.66, 0.02], amount: [2000, 4000], radius: [30, 45], weight: 1.5 },
  { name: "irradiated", mix: [0.3, 0.05, 0.6, 0.0, 0.05], amount: [2000, 3500], radius: [25, 40], weight: 1.5 },
  { name: "anomalous", mix: [0.2, 0.1, 0.1, 0.1, 0.5], amount: [800, 1500], radius: [20, 30], weight: 0.4 },
];

const ROCKY = 0;

/** Chance a hex has a star. */
const STAR_CHANCE = 0.45;
/** Relative chances of 0, 1, 2 and 3 planets. */
const PLANET_COUNT_WEIGHTS = [3, 3.5, 2.5, 1];
/** A star sits within this share of the apothem from the centre. */
const STAR_OFFSET = 0.15;
/** Planets sit between these shares of the apothem from the centre. */
const PLANET_MIN = 0.35, PLANET_MAX = 0.78;
/** Clear space between bodies, beyond their radii. */
const BODY_GAP = 120;

/** Salt that separates a hex's contents seed from its arena seeds (hexSeed with a visit count). */
const CONTENT_SALT = 0x5bd1e995;

function pick<T extends { weight: number }>(rng: Rng, list: readonly T[]): number {
  let total = 0;
  for (const t of list) total += t.weight;
  let r = rng.next() * total;
  for (let k = 0; k < list.length; k++) {
    r -= list[k]!.weight;
    if (r < 0) return k;
  }
  return list.length - 1;
}

/**
 * A random point in the ring between `min` and `max` apothems from the arena's centre, clear of
 * the bodies already placed (rejection sampling: no trigonometry, so it's deterministic
 * everywhere). Falls back to the last try if no clear spot turns up.
 */
function place(rng: Rng, a: Arena, placed: Body[], radius: number, min: number, max: number): [number, number] {
  let x = a.cx, y = a.cy;
  for (let attempt = 0; attempt < 60; attempt++) {
    x = a.cx + rng.range(-1, 1) * a.apothem * max;
    y = a.cy + rng.range(-1, 1) * a.apothem * max;
    const dx = x - a.cx, dy = y - a.cy;
    const d2 = dx * dx + dy * dy;
    const lo = a.apothem * min, hi = a.apothem * max;
    if (d2 < lo * lo || d2 > hi * hi || !inArena(a, x, y)) continue;
    const clear = placed.every((b) => {
      const ex = b.x - x, ey = b.y - y, gap = b.radius + radius + BODY_GAP;
      return ex * ex + ey * ey >= gap * gap;
    });
    if (clear) break;
  }
  return [x, y];
}

/**
 * The bodies of the hex at `at`, for arenas of this radius. Ids are left at -1 for the world to
 * assign. The home hex always has a star and a rocky planet, so a new game can harvest at once.
 */
export function generateBodies(worldSeed: number, at: HexCoord, radius: number, home = false): Body[] {
  const rng = new Rng(hexSeed(worldSeed ^ CONTENT_SALT, at, 0));
  const a = makeArena(radius);
  const bodies: Body[] = [];

  if (home || rng.next() < STAR_CHANCE) {
    const type = home ? 1 : rng.int(STAR_TYPES.length);
    const t = STAR_TYPES[type]!;
    const r = rng.range(t.radius[0], t.radius[1]);
    const [x, y] = place(rng, a, bodies, r, 0, STAR_OFFSET);
    const amount = Math.round(rng.range(t.amount[0], t.amount[1]));
    bodies.push({ id: -1, kind: STAR, type, x, y, radius: r, amount, total: amount, mix: [0, 0, 0, 0, 0] });
  }

  let planets = pick(rng, PLANET_COUNT_WEIGHTS.map((weight) => ({ weight })));
  if (home) planets = Math.max(planets, 1);
  for (let k = 0; k < planets; k++) {
    const type = home && k === 0 ? ROCKY : pick(rng, PLANET_TYPES);
    const t = PLANET_TYPES[type]!;
    const r = rng.range(t.radius[0], t.radius[1]);
    const [x, y] = place(rng, a, bodies, r, PLANET_MIN, PLANET_MAX);
    // Each share varies by up to a quarter either way, then the mix is scaled back to a total of 1.
    const mix = t.mix.map((m) => m * rng.range(0.75, 1.25));
    const sum = mix.reduce((s, m) => s + m, 0);
    const amount = Math.round(rng.range(t.amount[0], t.amount[1]));
    bodies.push({ id: -1, kind: PLANET, type, x, y, radius: r, amount, total: amount, mix: mix.map((m) => m / sum) });
  }
  return bodies;
}

/** A body's display name, e.g. "yellow star" or "gas giant". */
export function bodyName(b: Pick<Body, "kind" | "type">): string {
  return b.kind === STAR ? STAR_TYPES[b.type]!.name : PLANET_TYPES[b.type]!.name;
}
