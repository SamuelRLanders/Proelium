import { factionPool, type GameSettings, type MapSizeId, type TimeFrameMinutes } from "./gameSettings";

/** A game as the server describes it to a browser (`get_game` in supabase/migrations). */
export interface GameView {
  code: string;
  players: number;
  mapSize: MapSizeId;
  factionMode: "random" | "selected";
  factionPool: string[];
  shareFactions: boolean;
  timeFrameMinutes: TimeFrameMinutes;
  startRule: "now" | "next";
  /** Null until every player has joined. */
  startsAt: string | null;
  /** The server's clock when it answered. */
  now: string;
  seats: { seat: number; faction: string }[];
  /** Null when the token sent isn't one of this game's players. */
  yourSeat: number | null;
}

export interface Joined {
  code: string;
  /** Proves to the server that this browser is the player. */
  token: string;
}

/** An error whose message is meant for the player. */
export class GameError extends Error {}

const SUPABASE_URL: string | undefined = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY: string | undefined = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/** Calls a database function, on Supabase or on the dev server's stand-in (supabase/local.ts). */
async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!SUPABASE_URL && !import.meta.env.DEV) throw new GameError("This build has no game server set up.");
  let response: Response;
  try {
    response = await fetch(`${SUPABASE_URL || "/local-db"}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(SUPABASE_KEY && { apikey: SUPABASE_KEY }) },
      body: JSON.stringify(args),
    });
  } catch {
    throw new GameError("Can't reach the game server.");
  }
  const body = await response.json().catch(() => null);
  if (response.ok) return body as T;
  // P0001 marks the errors that our own database functions raise.
  throw new GameError(body?.code === "P0001" ? body.message : "The game server had a problem. Try again.");
}

export function errorMessage(error: unknown): string {
  if (error instanceof GameError) return error.message;
  console.error(error);
  return "Something went wrong. Try again.";
}

export async function createGame(settings: GameSettings): Promise<string> {
  const joined = await call<Joined>("create_game", {
    p_players: settings.players,
    p_map_size: settings.mapSize,
    p_faction_mode: settings.factionMode,
    p_faction_pool: factionPool(settings),
    p_share_factions: settings.shareFactions,
    p_time_frame_minutes: settings.timeFrameMinutes,
    p_start_rule: settings.startRule,
    p_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    p_faction: settings.factionMode === "selected" ? settings.faction : null,
  });
  rememberToken(joined);
  return joined.code;
}

export async function joinGame(code: string, faction: string | null): Promise<string> {
  const joined = await call<Joined>("join_game", { p_code: code, p_faction: faction });
  rememberToken(joined);
  return joined.code;
}

export function getGame(code: string): Promise<GameView | null> {
  return call("get_game", { p_code: code, p_token: tokens()[code] ?? null });
}

/** Changes this player's faction, and returns the updated game. */
export function switchFaction(code: string, faction: string): Promise<GameView> {
  return call("switch_faction", { p_code: code, p_token: tokens()[code] ?? null, p_faction: faction });
}

/** The factions that this browser's player can't pick, because others have them. */
export function takenFactions(game: GameView): string[] {
  return game.shareFactions ? [] : game.seats.filter((s) => s.seat !== game.yourSeat).map((s) => s.faction);
}

/** This browser's player tokens, by game code. */
const TOKENS_KEY = "proelium.tokens";

function tokens(): Record<string, string> {
  return JSON.parse(localStorage.getItem(TOKENS_KEY) ?? "{}");
}

function rememberToken({ code, token }: Joined) {
  localStorage.setItem(TOKENS_KEY, JSON.stringify({ ...tokens(), [code]: token }));
}
