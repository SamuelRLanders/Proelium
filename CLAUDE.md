# Proelium: project context

Read [README.md](README.md) first for the pitch and core tenets. This file records design direction and decisions so new sessions start with the same context.

## Current focus

**The battle simulation prototype.** The goal is to find out whether watching large, programmed fleets fight is fun. Progression, meta-game and multiplayer are deliberately undecided and will be worked out later. Don't build them unless asked.

## Decided

- **Platform:** browser first, possibly mobile later. Keep UI and input decisions mobile-friendly where it's cheap.
- **Deterministic simulation:** fixed timestep, seeded RNG, no frame-rate-dependent logic, and no `Math.random()` or wall-clock time inside the sim. All sim randomness comes from a seeded PRNG whose seed is picked at match start and saved with the match. Purely visual effects (sparks, particles) may use unseeded randomness, but they must never read from or advance the sim's RNG. This is what makes replays (stored as inputs), server-side async battles, verification and lockstep multiplayer possible.
- **Sim separate from rendering:** the sim should run headless (in a Web Worker or on a server) without any rendering code.
- **Built for scale:** expect thousands of ships. Prefer data-oriented storage (typed arrays, struct-of-arrays), spatial partitioning for targeting and neighbor queries, and instanced GPU rendering.
- **Player input during battle:** for now, players click where on the map to spawn their ships. Each click becomes an input scheduled for a specific sim tick (e.g. "tick 412: player 1 spawns a squadron at (x, y)"). The sim only changes through such inputs, so a replay is just the starting setup plus the list of inputs.
- **Minimal visuals:** abstract shapes and glyphs, thin beam and trail lines, restrained color, subtle glow. Readability comes first.

## Tech stack

- **TypeScript + Vite + npm.** Scripts: `npm run dev`, `npm test` (Vitest), `npm run typecheck`, `npm run build`.
- **`src/sim/`**: the headless simulation. Plain TypeScript, no dependencies, typed arrays. Type-checked by [tsconfig.sim.json](tsconfig.sim.json) without DOM types, so browser APIs fail to compile there. It must never import from `src/render`, `src/worker` or `pixi.js`.
- **Ship records:** [src/sim/shipClasses.ts](src/sim/shipClasses.ts) holds each class's stats (cost, health, speed, radius, attack). Fleet rules (the 200-point cap, clamping, validation of untrusted fleets) are in [src/sim/fleet.ts](src/sim/fleet.ts). Shapes are separate, in [src/render/shipModels.ts](src/render/shipModels.ts). Stats are in seconds and world units, and the sim converts them to ticks. The numbers are first guesses, to be tuned once battles run.
- **Battle prototype:** [src/sim/battle.ts](src/sim/battle.ts) is the deterministic sim (30 ticks/s, struct-of-arrays, ship slots never reused, so an index is a stable id). Phases are `deploy` (30 s, ships stationary, enemy not yet spawned), then `battle`, then `over`. Player placements are `SpawnInput`s for a tick, and `inputLog` plus the setup is a replay. The enemy fleet and its layout come from the seed at the end of deployment ([src/sim/ai.ts](src/sim/ai.ts)). Ships target the nearest enemy through a uniform grid ([src/sim/grid.ts](src/sim/grid.ts)). Attacks are `ram`, `laser` (instant hit) or `missile` (homing projectiles kept in compact arrays, removed by swapping in the last one, with splash damage on impact). A side loses when it has no ships on the board after deployment, even if it still has ships it could place. The worker ([src/worker/sim.worker.ts](src/worker/sim.worker.ts)) posts `Frame`s, [src/render/battleRenderer.ts](src/render/battleRenderer.ts) interpolates and draws them, and [src/ui/BattleScreen.tsx](src/ui/BattleScreen.tsx) holds only throttled HUD state. The battlefield is 12000 × 7500 world units. The renderer owns a camera (drag to pan when no ship is selected, wheel or pinch to zoom, WASD or arrow keys, minimap click), draws a starfield that tracks the camera, and draws ships at a minimum on-screen size when zoomed out. Nearest-enemy search checks a few grid rings, then falls back to scanning every ship, so a huge empty map stays cheap.
- **`src/worker/`**: Web Worker that hosts the sim, takes scheduled inputs and posts state snapshots to the main thread.
- **`src/render/`**: PixiJS v8 renderer (WebGL/WebGPU). It draws ships with `ParticleContainer`/instanced sprites, draws beams and trails with `Graphics`, and adds glow with bloom filters. It interpolates between sim snapshots.
- **`src/ui/`**: React 19 for menus and overlays (homepage, side menu, later the fleet editor). Styling is plain CSS in [src/ui/styles.css](src/ui/styles.css), with no CSS framework. **React must never re-render per frame or receive per-tick battle state.** The battle is drawn by Pixi on its own canvas, and React only shows low-frequency UI (menus, and HUD values updated a few times a second at most).
- **UI look:** dark grey background (`#5d5d5d`), Inter font (self-hosted via `@fontsource-variable/inter`). Casing: titles, ship names, buttons and key labels keep their capitals, and all other text is lowercase (via CSS `text-transform`). Also, large thin white type, small white pill buttons with uppercase tracked labels, and a menu button in the top-right corner that opens a side panel. Keep pills visually small but with a ~44px hit area for touch.
- **Float determinism:** the sim uses JS doubles, but only `+ - * /`, `Math.sqrt`, `Math.floor/ceil/round/abs/min/max`, `Math.imul` and integer bit ops, which are bit-identical across engines. **Don't use `Math.sin/cos/atan2/exp/pow/hypot` etc. in the sim**: their results can differ between browsers. Add deterministic versions to `src/sim` when needed. All randomness comes from `Rng` in [src/sim/rng.ts](src/sim/rng.ts).
- **Windows quirk:** [vite.config.ts](vite.config.ts) uppercases the drive letter of the cwd. Without that, Vitest fails with "Cannot read properties of undefined (reading 'config')" when run from a `c:\` path.

## Design direction (leaning, not final)

- **Ship programming in layers:** presets and sliders for beginners, then if/then priority rules, then a node graph or script for advanced players. Behaviors apply mostly at squadron level, in a hierarchy of fleet doctrine, squadron behavior, then ship role.
- **Mostly pre-battle planning,** possibly with a few live "command signals" during battle (fall back, focus target).
- **Sources of variation:** terrain (asteroids, nebulae, gravity wells), fog of war and scouting, and soft counters between ship classes.
- **Progression philosophy:** progression gives players more options and more reach, not more power. PvP should be normalized, for example with point budgets. Avoid stamina systems and pay-to-win.
- **Progression ideas under consideration:**
  - a persistent galaxy map that resolves on a daily tick, run in seasons
  - an async ladder where players upload their "doctrines"
  - daily scenario challenges
  - unlocks that add breadth (new hulls, modules, behavior primitives)
  - cosmetic veterancy for named ships
