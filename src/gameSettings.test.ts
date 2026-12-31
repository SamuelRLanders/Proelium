import { expect, test } from "vitest";
import { DEFAULT_SETTINGS, settingsProblem } from "./gameSettings";

const problem = (changes: Partial<typeof DEFAULT_SETTINGS>) => settingsProblem({ ...DEFAULT_SETTINGS, ...changes });

test("the defaults can be generated", () => {
  expect(problem({})).toBeNull();
});

test("the pool must have a faction for every player, unless they can share", () => {
  expect(problem({ players: 10 })).toMatch("10 players need 10 different factions, but the pool has 9");
  expect(problem({ players: 10, shareFactions: true })).toBeNull();
  const chosen = { poolMode: "chosen", chosenPool: ["faction-1", "faction-2"] } as const;
  expect(problem({ ...chosen, chosenPool: [...chosen.chosenPool], players: 2 })).toBeNull();
  expect(problem({ ...chosen, chosenPool: [...chosen.chosenPool], players: 3 })).toMatch("the pool has 2");
  expect(problem({ poolMode: "chosen", chosenPool: [], shareFactions: true })).toMatch("at least one");
});

test("the host must pick a faction from the pool when factions are selected", () => {
  expect(problem({ factionMode: "selected" })).toBe("Choose your faction.");
  expect(problem({ factionMode: "selected", faction: "faction-1" })).toBeNull();
  expect(problem({ factionMode: "selected", faction: "faction-9", players: 2, poolMode: "chosen", chosenPool: ["faction-1", "faction-2"] }))
    .toBe("Choose your faction.");
});
