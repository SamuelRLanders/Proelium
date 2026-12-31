# Proelium, board version: project context

The `board-version` branch is a completely different game from `main`: an online space strategy board game. The real-time fleet game, its docs and its decisions live on `main` and don't apply here.

**Design reference:** the game is very heavily influenced by Twilight Imperium but won't be exactly like it. Use Twilight Imperium as the reference for design decisions when appropriate.

## Decided

- **Players:** 2 to 10. A game starts only when every seat is taken.
- **Map:** hexes, in five sizes by hexes across: small 5, normal 7, large 9, extra large 11, expansive 13. Flat-topped hexes, as in Twilight Imperium.
- **Factions:** nine placeholders for now. The host chooses random (dealt on joining) or selected (each player picks before joining), from all factions or from a pool the host chooses. Sharing a faction is an option, off by default; without it the pool needs at least as many factions as players.
- **Time frame:** how long players have for each round: 1, 5 or 10 minutes, 1, 12 or 24 hours, or 1 week. The game starts either as soon as it's full, or at the next time frame boundary after that, on the clock of the host's time zone (days start at 00:00, weeks on Monday).
- **Joining:** by a 6-character game code, from the title screen.
- **Switching faction:** when factions are selected, a player can change to another available one until the game starts.

## UI preferences

- Prefer icons to text when possible. Use `IconButton` ([src/Icons.tsx](src/Icons.tsx)), whose `label` gives the tooltip and the screen reader name; add new icons there in the same line style.
- Pill-shaped buttons, and popups where appropriate (`Popup` in [src/Popup.tsx](src/Popup.tsx), a native `<dialog>`).
- Keep menus simple, without explanatory text.

## Database

- **Supabase** (Postgres). A project is connected through `.env.local`, and the lobby migration has been run on it.
- The lobby rules live once, as SQL functions in [supabase/migrations](supabase/migrations): `create_game`, `join_game`, `switch_faction`, `get_game`. Browsers can only call those; the tables have row level security with no policies. New internal functions must have `execute` revoked, because Supabase grants it by default.
- A player is identified by a secret token, returned on joining and kept in localStorage by game code. There are no accounts, so a player can't move to another device yet.
- **Local stand-in:** without `VITE_SUPABASE_URL` in `.env.local`, the dev server answers the same requests by running the same migrations in an in-memory Postgres (PGlite), as the `anon` role: [supabase/local.ts](supabase/local.ts). [supabase/lobby.test.ts](supabase/lobby.test.ts) tests the SQL the same way.
- Once a migration has been run on a real project, don't edit it; add a new one.

## State of the code

- [src/App.tsx](src/App.tsx) switches between the screens: title (with the join form), new game, join (choosing a faction) and game. The open game's code is in the URL hash, so a reload returns to it.
- [src/gameSettings.ts](src/gameSettings.ts): the options, defaults and `settingsProblem`, which says why a game can't be generated yet. The limits are repeated in the migration's checks.
- [src/api.ts](src/api.ts): calls the database functions with plain `fetch`. The game screen polls every 3 seconds.
- [src/GameScreen.tsx](src/GameScreen.tsx) has the map, the status and the menu; its popups (game info, switch faction) are in [src/GamePopups.tsx](src/GamePopups.tsx).
- [src/hexes.ts](src/hexes.ts) and [src/HexMap.tsx](src/HexMap.tsx): the map, as axial coordinates drawn in SVG. Drag or the arrow keys move it, the wheel or a pinch zooms. It follows from the map size, so nothing about it is stored yet.
- After a game starts, nothing happens: there are no rounds or rules yet.

## Tech stack

- TypeScript, React 19, Vite, npm, plain CSS. Scripts: `npm run dev`, `npm test` (Vitest), `npm run typecheck`, `npm run build`.
- **Windows quirk:** run tests with `npm test`, not `npx vitest`. When the cwd has a lowercase drive letter (`c:\`, as VS Code opens it), Vitest fails with "failed to find the current suite"; [scripts/test.mjs](scripts/test.mjs) starts it from the uppercase path. Extra arguments pass through: `npm test -- <filter>`.
- Windows ignores case in file names, so don't name two files the same apart from case.
