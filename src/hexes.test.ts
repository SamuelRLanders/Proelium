import { expect, test } from "vitest";
import { MAP_SIZES } from "./gameSettings";
import { mapHexes } from "./hexes";

test("each map size has the right number of hexes, and is as wide as it says", () => {
  expect(MAP_SIZES.map(({ across }) => mapHexes(across).length)).toEqual([19, 37, 61, 91, 127]);
  for (const { across } of MAP_SIZES) {
    expect(mapHexes(across).filter((h) => h.q === 0)).toHaveLength(across);
    expect(new Set(mapHexes(across).map((h) => h.q)).size).toBe(across);
  }
});
