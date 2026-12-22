import { describe, expect, it } from "vitest";
import { defaultFleet, emptyFleet, fleetCost, fleetShipCount, maxCount, parseFleet, POINT_CAP, setShipCount } from "./fleet";

describe("fleet", () => {
  it("costs fighters 3 and rammers 4", () => {
    expect(fleetCost({ ...emptyFleet(), fighter: 2, rammer: 1 })).toBe(10);
  });

  it("counts ships", () => {
    expect(fleetShipCount({ ...emptyFleet(), fighter: 2, rammer: 3 })).toBe(5);
  });

  it("starts new players under the cap", () => {
    expect(fleetCost(defaultFleet())).toBeLessThanOrEqual(POINT_CAP);
  });

  it("clamps counts to what the remaining points allow", () => {
    const f = setShipCount({ ...emptyFleet(), fighter: 30 }, "rammer", 9999); // 90 used
    expect(f.rammer).toBe(Math.floor((POINT_CAP - 90) / 4));
    expect(fleetCost(f)).toBeLessThanOrEqual(POINT_CAP);
    expect(fleetCost(f)).toBeGreaterThan(POINT_CAP - 4);
  });

  it("clamps negative and fractional counts", () => {
    expect(setShipCount(emptyFleet(), "fighter", -5).fighter).toBe(0);
    expect(setShipCount(emptyFleet(), "fighter", 3.9).fighter).toBe(3);
  });

  it("returns the same object when nothing changes", () => {
    const f = defaultFleet();
    expect(setShipCount(f, "fighter", f.fighter)).toBe(f);
  });

  it("computes max count from the other classes' cost", () => {
    const rammers = Math.floor(POINT_CAP / 4) - 1; // leaves 4 points
    expect(maxCount({ ...emptyFleet(), rammer: rammers }, "fighter")).toBe(1);
    expect(maxCount(emptyFleet(), "fighter")).toBe(Math.floor(POINT_CAP / 3));
  });

  it("rejects invalid saved fleets, and ignores classes that no longer exist", () => {
    expect(parseFleet({ fighter: 5 })).toEqual({ ...emptyFleet(), fighter: 5 });
    expect(parseFleet({ fighter: 5, drone: 10 })).toEqual({ ...emptyFleet(), fighter: 5 });
    expect(parseFleet({ fighter: "5" })).toBeNull();
    expect(parseFleet({ fighter: -1 })).toBeNull();
    expect(parseFleet({ rammer: Math.floor(POINT_CAP / 4) + 1 })).toBeNull();
    expect(parseFleet({ flagship: 1 })).toEqual(emptyFleet());
    expect(parseFleet(null)).toBeNull();
  });
});
