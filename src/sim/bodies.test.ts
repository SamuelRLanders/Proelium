import { describe, expect, it } from "vitest";
import { inArena, makeArena } from "./arena";
import { generateBodies, PLANET, PLANET_TYPES, STAR } from "./bodies";
import { emptyFleet } from "./fleet";
import { ring } from "./map";
import { HOME, World } from "./world";

const RADIUS = 3000;

describe("generateBodies", () => {
  it("gives the same hex the same bodies every time", () => {
    for (const at of ring(HOME, 2)) expect(generateBodies(9, at, RADIUS)).toEqual(generateBodies(9, at, RADIUS));
    expect(generateBodies(9, { q: 1, r: 0 }, RADIUS)).not.toEqual(generateBodies(10, { q: 1, r: 0 }, RADIUS));
  });

  it("always puts a star and a rocky planet in the home hex", () => {
    for (let seed = 0; seed < 30; seed++) {
      const bodies = generateBodies(seed, HOME, RADIUS, true);
      expect(bodies.filter((b) => b.kind === STAR)).toHaveLength(1);
      expect(bodies.some((b) => b.kind === PLANET && PLANET_TYPES[b.type]!.name === "rocky")).toBe(true);
    }
  });

  it("places bodies inside the arena, apart, with mixes that add up to 1", () => {
    const a = makeArena(RADIUS);
    let stars = 0, planets = 0;
    for (let seed = 0; seed < 20; seed++) {
      for (const at of [...ring(HOME, 1), ...ring(HOME, 2)]) {
        const bodies = generateBodies(seed, at, RADIUS);
        for (const [k, b] of bodies.entries()) {
          expect(inArena(a, b.x, b.y)).toBe(true);
          expect(b.amount).toBe(b.total);
          expect(b.amount).toBeGreaterThan(0);
          if (b.kind === STAR) stars++;
          else {
            planets++;
            expect(b.mix.reduce((s, m) => s + m, 0)).toBeCloseTo(1, 9);
          }
          for (const o of bodies.slice(k + 1)) expect(Math.hypot(o.x - b.x, o.y - b.y)).toBeGreaterThan(o.radius + b.radius);
        }
      }
    }
    // Some hexes have stars, most have a planet or two.
    expect(stars).toBeGreaterThan(80);
    expect(stars).toBeLessThan(250);
    expect(planets).toBeGreaterThan(300);
  });
});

describe("World bodies", () => {
  it("keeps a hex's bodies between visits, with world-unique ids", () => {
    const w = new World({ seed: 4, radius: 600, playerFleet: emptyFleet() });
    const home = w.hexAt(HOME)!;
    expect(home.bodies).toBe(w.bodiesAt(HOME));
    expect(w.knownBodies({ q: 1, r: 0 })).toBeUndefined();
    const east = w.bodiesAt({ q: 1, r: 0 });
    const ids = [...home.bodies, ...east].map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    home.bodies[0]!.amount -= 100;
    expect(w.bodiesAt(HOME)[0]!.amount).toBe(home.bodies[0]!.total - 100);
    expect(w.summary().known.map((k) => k.at)).toEqual([HOME, { q: 1, r: 0 }]);
  });
});
