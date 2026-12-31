export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;

/** Placeholders, until the real factions are designed. */
export const FACTIONS = [
  { id: "faction-1", name: "Faction One" },
  { id: "faction-2", name: "Faction Two" },
  { id: "faction-3", name: "Faction Three" },
  { id: "faction-4", name: "Faction Four" },
  { id: "faction-5", name: "Faction Five" },
  { id: "faction-6", name: "Faction Six" },
  { id: "faction-7", name: "Faction Seven" },
  { id: "faction-8", name: "Faction Eight" },
  { id: "faction-9", name: "Faction Nine" },
];

export function factionName(id: string): string {
  return FACTIONS.find((f) => f.id === id)?.name ?? id;
}

/** `across` is the number of hexes across the middle of the map. */
export const MAP_SIZES = [
  { id: "small", name: "Small", across: 5 },
  { id: "normal", name: "Normal", across: 7 },
  { id: "large", name: "Large", across: 9 },
  { id: "extra-large", name: "Extra large", across: 11 },
  { id: "expansive", name: "Expansive", across: 13 },
] as const;

export type MapSizeId = (typeof MAP_SIZES)[number]["id"];

/** How long players have for each round. `next` says when the next one begins on the clock. */
export const TIME_FRAMES = [
  { minutes: 1, name: "1 minute", next: "the next minute" },
  { minutes: 5, name: "5 minutes", next: "the next 5 minute mark" },
  { minutes: 10, name: "10 minutes", next: "the next 10 minute mark" },
  { minutes: 60, name: "1 hour", next: "the next full hour" },
  { minutes: 720, name: "12 hours", next: "the next 00:00 or 12:00" },
  { minutes: 1440, name: "24 hours", next: "the next 00:00" },
  { minutes: 10080, name: "1 week", next: "00:00 on the next Monday" },
] as const;

export type TimeFrameMinutes = (typeof TIME_FRAMES)[number]["minutes"];

/** The host's choices on the new game page. */
export interface GameSettings {
  players: number;
  mapSize: MapSizeId;
  timeFrameMinutes: TimeFrameMinutes;
  /** Once every player has joined: start at once, or at the next time frame. */
  startRule: "now" | "next";
  /** "random" deals each player a faction; "selected" lets each player choose their own. */
  factionMode: "random" | "selected";
  /** Whether several players may have the same faction. */
  shareFactions: boolean;
  poolMode: "all" | "chosen";
  /** The host's pool, used only when `poolMode` is "chosen". */
  chosenPool: string[];
  /** The host's own faction, used only when `factionMode` is "selected". */
  faction: string | null;
}

export const DEFAULT_SETTINGS: GameSettings = {
  players: 6,
  mapSize: "normal",
  timeFrameMinutes: 1440,
  startRule: "now",
  factionMode: "random",
  shareFactions: false,
  poolMode: "all",
  chosenPool: [],
  faction: null,
};

/** The ids of the factions that can appear in the game. */
export function factionPool({ poolMode, chosenPool }: GameSettings): string[] {
  return FACTIONS.map((f) => f.id).filter((id) => poolMode === "all" || chosenPool.includes(id));
}

/** What the host still has to fix before the game can be generated, or null. */
export function settingsProblem(settings: GameSettings): string | null {
  const { players, shareFactions, factionMode, faction } = settings;
  const pool = factionPool(settings);
  if (pool.length === 0) return "Choose at least one faction for the pool.";
  if (!shareFactions && pool.length < players) {
    return `${players} players need ${players} different factions, but the pool has ${pool.length}. `
      + "Change the pool or the number of players, or let players share factions.";
  }
  if (factionMode === "selected" && (faction === null || !pool.includes(faction))) return "Choose your faction.";
  return null;
}
