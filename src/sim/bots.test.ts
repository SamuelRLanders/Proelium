import { describe, expect, it } from "vitest";
import { EDGE_NORMALS, makeArena } from "./arena";
import { botEntry, botFleet, MIN_BOT_POINTS } from "./bots";
import { emptyFleet, fleetCost } from "./fleet";
import { ENEMY } from "./hexSim";
import { Rng } from "./rng";

describe("bot fleets (not in play yet)", () => {
  it("are worth the points asked for, and at least the minimum", () => {
    const rng = new Rng(4);
    const cost = fleetCost(botFleet(rng, 130));
    expect(cost).toBeLessThanOrEqual(130);
    expect(cost).toBeGreaterThan(130 - 3);
    expect(fleetCost(botFleet(rng, 0))).toBeGreaterThan(MIN_BOT_POINTS - 3);
  });

  it("fly in through one edge, in rows just inside it", () => {
    const a = makeArena(1500);
    const fleet = { ...emptyFleet(), fighter: 20, rammer: 7 };
    const ships = botEntry(new Rng(8), a, fleet);
    expect(ships).toHaveLength(27);
    expect(ships.filter((s) => s.classId === "rammer")).toHaveLength(7);
    const edges = new Set<number>();
    for (const s of ships) {
      expect(s.team).toBe(ENEMY);
      const dots = EDGE_NORMALS.map(([nx, ny]) => (s.x - a.cx) * nx + (s.y - a.cy) * ny);
      const nearest = dots.indexOf(Math.max(...dots));
      expect(dots[nearest]).toBeGreaterThan(a.apothem - 300);
      edges.add(nearest);
    }
    expect(edges.size).toBe(1);
  });
});
