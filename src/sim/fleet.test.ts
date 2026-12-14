import { describe, expect, it } from "vitest";
import { defaultFleet, emptyFleet, fleetCost, fleetShipCount, maxCount, parseFleet, POINT_CAP, setShipCount } from "./fleet";

describe("fleet", () => {
  it("costs drones 2, fighters 3, heavy fighters 5", () => {
    expect(fleetCost({ drone: 1, fighter: 1, heavyFighter: 1 })).toBe(10);
  });

  it("counts each drone bundle as three ships", () => {
    expect(fleetShipCount({ drone: 2, fighter: 1, heavyFighter: 1 })).toBe(8);
  });

  it("starts new players under the cap", () => {
    expect(fleetCost(defaultFleet())).toBeLessThanOrEqual(POINT_CAP);
  });

  it("clamps counts to what the remaining points allow", () => {
    const f = setShipCount({ ...emptyFleet(), fighter: 30 }, "heavyFighter", 999); // 90 used, 110 left
    expect(f.heavyFighter).toBe(22);
    expect(fleetCost(f)).toBe(200);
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
    expect(maxCount({ drone: 0, fighter: 0, heavyFighter: 39 }, "fighter")).toBe(1);
    expect(maxCount(emptyFleet(), "drone")).toBe(100);
  });

  it("rejects invalid saved fleets", () => {
    expect(parseFleet({ drone: 5 })).toEqual({ drone: 5, fighter: 0, heavyFighter: 0 });
    expect(parseFleet({ drone: "5" })).toBeNull();
    expect(parseFleet({ drone: -1 })).toBeNull();
    expect(parseFleet({ heavyFighter: 41 })).toBeNull();
    expect(parseFleet(null)).toBeNull();
  });
});
