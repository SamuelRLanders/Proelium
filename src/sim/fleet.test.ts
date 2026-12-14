import { describe, expect, it } from "vitest";
import { defaultFleet, emptyFleet, fleetCost, fleetShipCount, maxCount, parseFleet, POINT_CAP, setShipCount } from "./fleet";

describe("fleet", () => {
  it("costs drones 2, fighters 3, heavy fighters 5", () => {
    expect(fleetCost({ ...emptyFleet(), drone: 1, fighter: 1, heavyFighter: 1 })).toBe(10);
  });

  it("counts each drone bundle as three ships", () => {
    expect(fleetShipCount({ ...emptyFleet(), drone: 2, fighter: 1, heavyFighter: 1 })).toBe(8);
  });

  it("starts new players under the cap", () => {
    expect(fleetCost(defaultFleet())).toBeLessThanOrEqual(POINT_CAP);
  });

  it("clamps counts to what the remaining points allow", () => {
    const f = setShipCount({ ...emptyFleet(), fighter: 30 }, "heavyFighter", 9999); // 90 used
    expect(f.heavyFighter).toBe(Math.floor((POINT_CAP - 90) / 5));
    expect(fleetCost(f)).toBeLessThanOrEqual(POINT_CAP);
    expect(fleetCost(f)).toBeGreaterThan(POINT_CAP - 5);
  });

  it("clamps negative and fractional counts", () => {
    expect(setShipCount(emptyFleet(), "drone", -5).drone).toBe(0);
    expect(setShipCount(emptyFleet(), "drone", 3.9).drone).toBe(3);
  });

  it("returns the same object when nothing changes", () => {
    const f = defaultFleet();
    expect(setShipCount(f, "drone", f.drone)).toBe(f);
  });

  it("computes max count from the other classes' cost", () => {
    const heavies = Math.floor(POINT_CAP / 5) - 1; // leaves 5 points
    expect(maxCount({ ...emptyFleet(), heavyFighter: heavies }, "fighter")).toBe(1);
    expect(maxCount(emptyFleet(), "drone")).toBe(Math.floor(POINT_CAP / 2));
  });

  it("rejects invalid saved fleets", () => {
    expect(parseFleet({ drone: 5 })).toEqual({ ...emptyFleet(), drone: 5 });
    expect(parseFleet({ drone: "5" })).toBeNull();
    expect(parseFleet({ drone: -1 })).toBeNull();
    expect(parseFleet({ heavyFighter: Math.floor(POINT_CAP / 5) + 1 })).toBeNull();
    expect(parseFleet(null)).toBeNull();
  });
});
