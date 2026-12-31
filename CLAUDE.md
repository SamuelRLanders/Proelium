# Proelium, board version: project context

The `board-version` branch is a completely different game from `main`: our own online version of Twilight Imperium. The real-time fleet game, its docs and its decisions live on `main` and don't apply here.

## State of the code

- The app opens to a title screen ([src/TitleScreen.tsx](src/TitleScreen.tsx)) with a New Game button that does nothing yet.
- Nothing about the game itself (rules, map, multiplayer, server, visuals) has been decided yet.

## Tech stack

- TypeScript, React 19, Vite, npm, plain CSS. Scripts: `npm run dev`, `npm test` (Vitest, no tests yet), `npm run typecheck`, `npm run build`.
- **Windows quirk:** [vite.config.ts](vite.config.ts) uppercases the drive letter of the cwd. Without that, Vitest fails with "Cannot read properties of undefined (reading 'config')" when run from a `c:\` path.
