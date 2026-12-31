# Proelium (board version)

An online space strategy board game played in the browser, heavily influenced by Twilight Imperium but not a copy of it.

This is the `board-version` branch. It is a separate game from the real-time fleet game on `main`.

## Status

The lobby works: create a game, share its code, join it, and wait for it to start. The game itself is an empty hex map so far.

## Development

- `npm install`
- `npm run dev`: start the dev server. It includes a local in-memory database, so nothing else is needed. Games are lost when it restarts.
- `npm test`, `npm run typecheck`, `npm run build`

To try several players on one computer, use a different browser or a private window for each: a browser remembers which player it is in each game.

## Using Supabase

A deployed build needs a [Supabase](https://supabase.com) project:

1. Create a project and run the files in [supabase/migrations](supabase/migrations) in its SQL editor, in order.
2. Copy `.env.example` to `.env.local` and fill in the project's URL and publishable key.
3. Restart `npm run dev`, or run `npm run build`.
