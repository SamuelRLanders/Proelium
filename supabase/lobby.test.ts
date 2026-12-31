import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, test } from "vitest";
import type { GameView, Joined } from "../src/api";
import { callAsBrowser, openLocalDatabase } from "./local";

let db: PGlite;
beforeAll(async () => { db = await openLocalDatabase(); }, 30_000);

const NINE = Array.from({ length: 9 }, (_, i) => `faction-${i + 1}`);

const create = (changes: Record<string, unknown> = {}) =>
  callAsBrowser(db, "create_game", {
    p_players: 3, p_map_size: "normal", p_faction_mode: "random", p_faction_pool: NINE,
    p_share_factions: false, p_time_frame_minutes: 1440, p_start_rule: "now", p_time_zone: "America/New_York",
    p_faction: null, ...changes,
  }) as Promise<Joined>;
const join = (code: string, faction: string | null = null) =>
  callAsBrowser(db, "join_game", { p_code: code, p_faction: faction }) as Promise<Joined>;
const get = (code: string, token: string | null = null) =>
  callAsBrowser(db, "get_game", { p_code: code, p_token: token }) as Promise<GameView>;

describe("joining", () => {
  test("players fill the seats, then the game starts and is full", async () => {
    const host = await create();
    expect(host.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    const second = await join(host.code);
    expect(await get(host.code, second.token)).toMatchObject({ players: 3, startsAt: null, yourSeat: 2 });
    await join(host.code);
    const game = await get(host.code);
    expect(game.seats.map((s) => s.seat)).toEqual([1, 2, 3]);
    expect(game.yourSeat).toBeNull();
    expect(Date.parse(game.startsAt!)).toBeLessThanOrEqual(Date.parse(game.now));
    await expect(join(host.code)).rejects.toThrow("This game is full.");
  });

  test("an unknown code finds nothing", async () => {
    expect(await get("NOGAME")).toBeNull();
    await expect(join("NOGAME")).rejects.toThrow("There is no game with that code.");
  });
});

describe("factions", () => {
  test("random deals different factions, only from the pool", async () => {
    const pool = NINE.slice(0, 5);
    const { code } = await create({ p_players: 5, p_faction_pool: pool });
    for (let i = 0; i < 4; i++) await join(code);
    expect((await get(code)).seats.map((s) => s.faction).sort()).toEqual(pool);
  });

  test("selected accepts only free factions from the pool", async () => {
    const { code } = await create({ p_faction_mode: "selected", p_faction_pool: NINE.slice(0, 3), p_faction: "faction-1" });
    await expect(join(code)).rejects.toThrow("Choose one of the factions");
    await expect(join(code, "faction-4")).rejects.toThrow("Choose one of the factions");
    await expect(join(code, "faction-1")).rejects.toThrow("already has that faction");
    await join(code, "faction-2");
    expect((await get(code)).seats.map((s) => s.faction)).toEqual(["faction-1", "faction-2"]);
  });

  test("a faction can be shared when the game allows it", async () => {
    const one = { p_faction_pool: ["faction-1"], p_share_factions: true };
    const selected = await create({ ...one, p_faction_mode: "selected", p_faction: "faction-1" });
    await join(selected.code, "faction-1");
    const random = await create(one);
    await join(random.code);
    for (const { code } of [selected, random]) {
      expect((await get(code)).seats.map((s) => s.faction)).toEqual(["faction-1", "faction-1"]);
    }
  });

  test("a pool too small for the players is refused, and leaves no game behind", async () => {
    const games = async () => (await db.query("select 1 from games")).rows.length;
    const before = await games();
    await expect(create({ p_players: 10 })).rejects.toThrow("enough_factions");
    await expect(create({ p_faction_pool: [], p_share_factions: true })).rejects.toThrow("enough_factions");
    await expect(create({ p_faction_mode: "selected", p_faction: "faction-10" })).rejects.toThrow("Choose one");
    expect(await games()).toBe(before);
  });
});

describe("switching faction", () => {
  const change = (code: string, token: string, faction: string) =>
    callAsBrowser(db, "switch_faction", { p_code: code, p_token: token, p_faction: faction }) as Promise<GameView>;
  const selected = { p_faction_mode: "selected", p_faction_pool: NINE.slice(0, 4), p_faction: "faction-1" };

  test("moves the player to a free faction from the pool, and frees the old one", async () => {
    const { code, token } = await create(selected);
    await join(code, "faction-2");
    await expect(change(code, token, "faction-2")).rejects.toThrow("already has that faction");
    await expect(change(code, token, "faction-5")).rejects.toThrow("Choose one of the factions");
    const game = await change(code, token, "faction-3");
    expect(game.yourSeat).toBe(1);
    expect(game.seats.map((s) => s.faction)).toEqual(["faction-3", "faction-2"]);
    await join(code, "faction-1");
  });

  test("is only for the game's own players, before it starts, when factions are selected", async () => {
    const { code, token } = await create({ ...selected, p_players: 2 });
    const other = await create(selected);
    await expect(change(code, other.token, "faction-3")).rejects.toThrow("You are not in this game");
    await join(code, "faction-2");
    await expect(change(code, token, "faction-3")).rejects.toThrow("already started");
    const random = await create();
    await expect(change(random.code, random.token, "faction-3")).rejects.toThrow("Factions are random");
  });

  test("still works while a full game waits for its time frame", async () => {
    const { code, token } = await create({ ...selected, p_players: 2, p_start_rule: "next", p_time_frame_minutes: 10080 });
    await join(code, "faction-2");
    expect((await change(code, token, "faction-3")).seats[0]!.faction).toBe("faction-3");
  });
});

describe("start time", () => {
  test.each([
    [1, "2026-12-30T15:07:20Z", "2026-12-30T15:08:00Z"],
    [5, "2026-12-30T15:07:20Z", "2026-12-30T15:10:00Z"],
    [10, "2026-12-30T15:07:20Z", "2026-12-30T15:10:00Z"],
    [60, "2026-12-30T15:07:20Z", "2026-12-30T16:00:00Z"],
    // New York is 5 hours behind UTC in winter: noon, midnight, and Monday's midnight.
    [720, "2026-12-30T15:07:20Z", "2026-12-30T17:00:00Z"],
    [1440, "2026-12-30T15:07:20Z", "2026-12-31T05:00:00Z"],
    [10080, "2026-12-30T15:07:20Z", "2027-01-04T05:00:00Z"],
    // Still midnight in summer time, when it's 4 hours behind.
    [1440, "2026-07-01T15:07:20Z", "2026-07-02T04:00:00Z"],
  ])("%i minute frames after %s start at %s", async (minutes, from, expected) => {
    const { rows } = await db.query<{ at: Date }>("select next_start($1, $2, 'America/New_York') as at", [from, minutes]);
    expect(rows[0]!.at.toISOString()).toBe(new Date(expected).toISOString());
  });

  test("'next' waits for the time frame once the game is full", async () => {
    const { code } = await create({ p_players: 2, p_start_rule: "next" });
    expect((await get(code)).startsAt).toBeNull();
    await join(code);
    const game = await get(code);
    expect(Date.parse(game.startsAt!)).toBeGreaterThan(Date.parse(game.now));
  });

  test("an unknown time zone falls back to UTC", async () => {
    const { code } = await create({ p_players: 2, p_start_rule: "next", p_time_zone: "Mars/Olympus" });
    await join(code);
    expect((await get(code)).startsAt).toMatch(/T00:00:00\+00:00$/);
  });
});

test("browsers can't read the tables or call the internal functions", async () => {
  const { code } = await create();
  const { rows } = await db.query<{ id: string }>("select id from games where code = $1", [code]);
  await expect(callAsBrowser(db, "add_player", { p_game_id: rows[0]!.id, p_faction: null })).rejects.toThrow("permission denied");
  const seen = await db.transaction(async (tx) => {
    await tx.exec("set local role anon");
    return [...(await tx.query("select * from games")).rows, ...(await tx.query("select * from players")).rows];
  });
  expect(seen).toEqual([]);
});
