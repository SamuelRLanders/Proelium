import { describe, expect, it } from "vitest";
import { baseCells, defaultLayout, fits, footprintCells, hexNorm, inBase, isValidLayout, moveBuilding, parseLayout, upgradeLayout } from "./baseLayout";

describe("base layout", () => {
  it("starts valid", () => {
    expect(isValidLayout(defaultLayout())).toBe(true);
  });

  it("keeps the star clear and the base bounded", () => {
    expect(inBase(0, 0)).toBe(false);
    expect(inBase(1, 1)).toBe(false); // norm 3: too close to the star
    expect(inBase(3, 0)).toBe(true);
    expect(inBase(10, 0)).toBe(false); // norm 100: past the edge
    expect(baseCells().every(([q, r]) => inBase(q, r))).toBe(true);
    expect(baseCells().length).toBe(342);
  });

  it("gives the headquarters the biggest footprint", () => {
    const hq = footprintCells("hq", 0, 0).length;
    for (const b of defaultLayout()) if (b.type !== "hq") expect(footprintCells(b.type, 0, 0).length).toBeLessThan(hq);
  });

  it("keeps a footprint's shape wherever it goes", () => {
    const a = footprintCells("storage", 3, 0);
    const b = footprintCells("storage", -6, 5);
    expect(a.map(([q, r]) => [q - 3, r])).toEqual(b.map(([q, r]) => [q + 6, r - 5]));
  });

  it("moves a building into free space", () => {
    const moved = moveBuilding(defaultLayout(), "hq", 0, -7);
    expect(moved?.find((b) => b.id === "hq")).toMatchObject({ q: 0, r: -7 });
    expect(isValidLayout(moved!)).toBe(true);
  });

  it("rejects overlaps, the star, the edge and fractional cells", () => {
    const layout = defaultLayout();
    expect(fits(layout, "hq", 2, 1)).toBe(false); // onto a solar panel
    expect(fits(layout, "hq", 0, 0)).toBe(false); // on the star
    expect(fits(layout, "hq", 9, 0)).toBe(false); // sticks out past the edge (10, 0)
    expect(hexNorm(10, 0)).toBeGreaterThan(97);
    expect(fits(layout, "hq", 0.5, -7)).toBe(false);
    expect(moveBuilding(layout, "hq", 2, 1)).toBeNull();
  });

  it("lets a building move onto part of its own footprint", () => {
    expect(fits(defaultLayout(), "hq", 6, 0)).toBe(true);
  });

  it("upgrades a layout saved before a building existed, keeping the player's placements", () => {
    const old = moveBuilding(defaultLayout(), "hq", 0, -7)!.filter((b) => b.id !== "lab");
    const upgraded = upgradeLayout(JSON.parse(JSON.stringify(old)))!;
    expect(isValidLayout(upgraded)).toBe(true);
    expect(upgraded.find((b) => b.id === "hq")).toMatchObject({ q: 0, r: -7 });
    expect(upgraded.find((b) => b.id === "lab")).toBeDefined();
  });

  it("finds another spot for a new building if its default one is taken", () => {
    // An old layout with the HQ parked where the lab now goes by default.
    const old = defaultLayout()
      .filter((b) => b.id !== "lab")
      .map((b) => (b.id === "hq" ? { ...b, q: 4, r: -8 } : b));
    const upgraded = upgradeLayout(old)!;
    expect(isValidLayout(upgraded)).toBe(true);
    expect(upgraded.find((b) => b.id === "hq")).toMatchObject({ q: 4, r: -8 });
    expect(upgraded.find((b) => b.id === "lab")).not.toMatchObject({ q: 4, r: -8 });
  });

  it("parses saved layouts and rejects tampered ones", () => {
    const saved = JSON.parse(JSON.stringify(defaultLayout()));
    expect(parseLayout(saved)).toEqual(defaultLayout());
    expect(parseLayout(saved.slice(1))).toBeNull(); // missing a building
    expect(parseLayout([...saved, { id: "hq-2", type: "hq", q: 0, r: -7 }])).toBeNull(); // extra building
    const overlapping = saved.map((b: { id: string }) => (b.id === "hq" ? { ...b, q: 2, r: 1 } : b));
    expect(parseLayout(overlapping)).toBeNull();
    expect(parseLayout("nope")).toBeNull();
  });
});
