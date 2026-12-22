# Proelium implementation roadmap

Last updated: 2026-12-22

How we get from the current code (the old battle prototype) to the game in [DESIGN.md](DESIGN.md). Technical architecture is in [CLAUDE.md](../CLAUDE.md). Update this file as milestones finish or the order changes: tick off items, note what moved and why, and bump the date.

## Principles

- **Playable after every milestone.** Each one ends with something you can play and judge, not with infrastructure alone.
- **Test the riskiest ideas first.** The real-time + phases loop and the "move the whole fleet" pacing are the biggest unknowns, so they come before the progression systems that sit on top of them.
- **Every milestone has a question.** If the answer is "no, this isn't fun", change the design (and DESIGN.md) before building the next layer on it.
- **Determinism throughout.** Every new system goes through tick-scheduled inputs and the seeded RNG, with tests that replay a run and compare state.
- **Defaults are programs from day one.** Ship behaviors are written as data-driven rule lists inside the sim from the start, even before there's an editor. Then Milestone 6 is mostly UI, not a rewrite.
- **Browser until there's a reason not to.** Desktop packaging is its own track (see below), not a milestone that blocks the game.

## Where we start

Already built and worth keeping:

- A deterministic battle sim ([src/sim/hexSim.ts](../src/sim/hexSim.ts), formerly `battle.ts`): struct-of-arrays, uniform grid, lasers, missiles, rams, tick-scheduled inputs, replays.
- A Web Worker host, an interpolating Pixi renderer with a camera, minimap and starfield, a terminal-style React UI, and hex math ([src/base/baseLayout.ts](../src/base/baseLayout.ts)).

From the old design, to be replaced along the way: the deploy-then-battle flow, the 200-point fleet and fleet editor, the old ship classes, and the home star system with buildings.

---

## Milestone 0: Groundwork

Small and mostly invisible. Prepares the code for everything after it.

- [x] Commit the redesign docs.
- [x] Rename the battle sim's concepts toward a hex arena (`Battle` → `HexSim`), with no change in behavior. Existing tests keep passing.
- [x] Add global ship ids: a registry mapping a permanent id to (hex, slot), so a ship keeps its identity when it changes hex. Ship programs, squadrons and upgrades will hang off this id.
- [x] Generalize the input format so each input targets either the world or a specific hex.
- [x] Remove the current debris mechanic (chunks, shot blocking, sidestepping, debris avoidance, and its renderer sprites and events). It isn't in the new design. It could return later as hex terrain.

**Done when:** the current battle still plays identically, but on the new structure.

**Done (2026-12-21).** "Identically" is checked by golden replays ([src/sim/golden.test.ts](../src/sim/golden.test.ts)), recorded after debris was removed (the one deliberate behavior change) and unchanged through the rename, global ids and the new input format. A thin `World` ([src/sim/world.ts](../src/sim/world.ts)) arrived here instead of in Milestone 2, because the registry and input routing need a world-level owner; Milestone 2 grows it into the full event-driven `WorldSim`.

## Milestone 1: One hex, a flagship and a living fleet

The first taste of the new game: inside one hex, flying the flagship with a fleet around you.

- [x] Hexagonal arena with six edges (replacing the rectangle), sized so crossing it takes meaningful time.
- [x] The flagship: flown by the player with the cursor (a dead zone around it holds it still), camera follows it, needs no charge. Steering is recorded as changes in direction scheduled for a tick, so replays still work.
- [x] Behaviors as rule lists (first matching if-then rule wins), per ship class. For now one default for every class: attack enemies in sight, else circle the waypoint or the centre.
- [ ] More default behaviors: follow the flagship, guard the center, patrol the edge (deferred until they have something to do).
- [x] Flagship powers: mark an enemy ship (every ship that sees it attacks it) and set waypoints. The special weapon is deferred: a plain laser for now.
- [x] Start the new roster: Flagship, Fighter and Rammer, replacing the old classes (stats are first guesses).
- [x] A bot fleet enters the hex and fights. Battle ends when one side has no ships.
- [x] Global pause. While paused the camera is free, and clicks still mark enemies and set waypoints.
- [x] Remove yield (retreat replaces it later).
- [x] Remove the deploy phase. Ships exist in the hex from the start.

**Question:** is flying a flagship among a semi-autonomous fleet fun, and do battles still read clearly with the camera following the flagship?

**Done (2026-12-21), apart from the deferred default behaviors.** The flagship is flown with the cursor (a dead zone holds it still) rather than the keyboard; the special weapon waits, so the flagship has a plain laser. The fleet runs one default program (attack in sight, else circle the waypoint or centre) through the rule-list engine; follow, guard and patrol defaults come once harvesting and moves give them a purpose. Yield was removed (retreat replaces it later). The question above is for playtesting now.

## Milestone 2: The world: a hex map, moves and phases

The big structural step: many hexes, an event-driven world sim, and the phase rhythm.

- [x] Seeded procedural hex map (axial coordinates): endless, each hex seeded from the world seed and its coordinates ([src/sim/map.ts](../src/sim/map.ts)). Hexes are empty space until Milestone 3 adds bodies.
- [x] `WorldSim`, event-driven: it acts only when something happens (ships crossed an edge, battle ended, phase check passed). It shares one global tick with every hex. *Done in a simpler form: the `World` checks connection and the phase every tick, which is cheap at this scale; make it event-driven if profiling says so.*
- [x] One `HexSim` per occupied hex, all stepped in a fixed order in the single worker, all at full fidelity. A hex starts being simulated when ships enter it and stops when it's empty; ships keep their global ids across hexes, and slots are reused.
- [x] Physical moves: select ships and pick an adjacent hex; the selected ships fly to the facing edge, and each one transfers to the neighbour's arena as it crosses, entering at the matching edge. Moves can be recalled before ships leave. The flagship isn't ordered: it's flown across. Costs wait for the economy (Milestone 3). Retreat is a move of every ship in the hex.
- [x] Connection from the flagship's hex; cut-off fleets stop taking orders and keep their current behavior (default: stay put). With no flagship, nothing is connected.
- [x] Phase advance rule, the stricter form: no connected ship in any hex held when the phase began.
- [ ] At each phase change, place a simple set of bot fleets nearby. *Deferred: bots are out of play while the map system is judged; the code is in [src/sim/bots.ts](../src/sim/bots.ts).*
- [x] Battles in other hexes keep running; the player gets a warning and can fly there.
- [x] Battle outcomes: the winner holds the hex (there's nothing to take until Milestone 3). Retreat by flying out. After a loss, the player chooses where the flagship recovers: any hex where they have ships, 10 s after it fell; with none, it recovers alone in the nearest empty hex.
- [x] A map view (strategic overview of hexes and fleets) alongside the hex view. Only the flagship's hex is rendered in detail; frames carry a world summary for the rest. Opening the map pauses the game.
- [x] Replace the home star system screen with the game. Remove the legacy base and fleet editor. The app opens straight into a new game with the default fleet; `new_game()` in the menu starts another.

**Question:** does the phase rhythm work? Moving the whole fleet, new bots arriving, choosing where to go next.

**Done (2026-12-22), with two things deferred:** bot fleets at each phase change (out of play while the map system is judged; the code is in [src/sim/bots.ts](../src/sim/bots.ts)), and move costs (they wait for the economy in Milestone 3). Without bots the question can't be fully answered yet; it carries into the milestone that brings them back.

## Milestone 3: Charge and the core economy

The nomadic loop: harvest, build, run dry, move on.

- [x] Charge on every ship except the flagship; charging docks with a hard cap per hex; depletion damage; faster drain in battle. Ships below 30% fly to a dock (the `lowCharge` → `recharge` rule) and wait at a berth until full; a dock charges 3 at a time and only 4 docks per side work in a hex. Drain also grows with network size and depot fullness. Out of charge, a ship drifts and loses 1% of its health a second.
- [x] Cut-off fleets now run down their charge, which makes them a clock: their docks draw only on depots in their own hex.
- [x] Celestial bodies in hexes (planets with material mixes, stars), which deplete over time ([src/sim/bodies.ts](../src/sim/bodies.ts)). Generated per hex from the seed; the world keeps them between visits. (Depletion arrives with harvesters.)
- [x] Material harvester, material depot, basic refinery (raw mix → one chosen category), solar harvester and solar depot. Harvesters circle the nearest body and fill depots in their hex; stores travel with their depot. The refine target is chosen per hex on the map.
- [x] Five material categories with their behaviors: volatile depots explode when hit, radioactives decay, biomass grows in charged containment, exotics reduce drain. *Volatile depots explode when destroyed; exotics' drain reduction waits for upgrades (decision log).*
- [x] Spending from anywhere in connected territory: building a ship or paying for a move draws on any connected depot; cut-off stores are unavailable. Fuller depots drain more charge.
- [x] Building ships for materials + energy; a new ship appears where there's room near the flagship. Move costs scaled by fleet size, paid when the move is ordered. *Building is instant (the `build()` panel, B); moves cost 5 energy per unit of ship mass; a debug action on the map drops a bot fleet into a hex.*
- [x] **Saving and loading:** a `SaveStore` interface (IndexedDB in the browser), a versioned save format, and export/import to a file. An endless game needs this before longer playtests. *`World.save()` / `World.load()`; every golden replay is also checked saved halfway and loaded back. `save_game()` and `load_game()` in the menu.*
- [x] **Performance check:** profile many busy hexes at once. Decide whether quiet hexes need the formula-based economy yet (see below). *`npm run bench` ([src/bench/world.bench.ts](../src/bench/world.bench.ts)). On a desktop: 60 hexes of starting kits step in 6 ms on average (13 ms p95), a 1000 v 1000 battle in 4 ms (8 ms p95), against 33 ms a tick at 1×. Not needed yet. The pacing run showed support ships circling out of reach of each other; they now hold station.*

**Question:** does depletion push the player onward at the right pace? Does the economy feel like choices, not chores?

*Pacing so far (headless, the starting kit left alone at home):* it keeps itself charged, with energy roughly flat around 1,000 because the one solar harvester barely covers the kit's drain. The material depot fills with metals (1,000) in about 14 minutes and harvesting stops until something is built. The rocky planet would last about 50 minutes and the yellow star about 3 hours with one harvester each. Playtests should judge whether stars should hold less.

**Done (2026-12-22), with one thing deferred:** exotics' drain reduction waits for upgrades. Bot fleets are still out of play (a debug action on the map drops one in), so battle drain and volatile blasts are only tried by hand. The pacing question needs playtests.

## Milestone 4: Exploration and a living map

Making the choice of where to go next interesting.

- [ ] Fog of war; satellites scout nearby hexes, giving partial information.
- [ ] Space morphs at each phase change, only on unoccupied hexes: removing and creating things, adding and removing bot fleets.
- [ ] Relics, oddities, black holes (hazard for now).
- [ ] Timed events: solar storms, passing rare-mineral asteroids.
- [ ] Bot personalities: fight-seeking or avoiding, aggressiveness, weighted re-attacks.
- [ ] Information: gained from enemy flagship kills and relics, held as a single player total.

**Question:** do players weigh hexes against each other, and does the morph gamble feel exciting rather than punishing?

## Milestone 5: Progression and identity

The systems that make a run yours.

- [ ] Research at the flagship: upgrades cost information plus the ship's energy form.
- [ ] Blueprints: new ship types unlocked by destroying them in the wild. Add the rest of the roster (camouflage, suicide bomber, stationary cannon, shield ship, supply ship, repair ship).
- [ ] Monument ships, sacrifices sorted by X, and streaks (rising perks, softened breaks).
- [ ] Exotics powering monuments to improve morphs.
- [ ] Energy tier ladder: fission, then fusion, then gravitational and quantum; each unlocked by mass-producing the previous one.
- [ ] Prestige.

**Question:** do players develop distinct playstyles? Does each X feel rewarding on its own but incomplete alone?

## Milestone 6: Ship programming

Opening up the rule system that has driven defaults since Milestone 1.

- [ ] A terminal at the flagship for editing if-then priority rules (gambit-style) per ship type and squadron.
- [ ] Squadrons as separate networks, with coordination overhead scaling charge drain.
- [ ] Logistics programs (harvesters to the right depots, supply ships), lost-contact behavior, retreat readiness.
- [ ] Programmed fleet movement across several hexes (design still open).

**Question:** can non-programmers play well on defaults, while programmers find real depth?

## Milestone 7: Long-term pull and polish

- [ ] Long-term single-player goals (growing bot threats, prestige tiers, rare deep-save blueprints).
- [ ] Balance and tuning passes; phase summaries and blueprint celebrations if they earn their place.
- [ ] Lore, if it stays.
- [ ] Onboarding and tutorial.

## Later

- **PvP:** after the design exists. Determinism keeps lockstep (live matches) and server verification (async attacks) both possible.
- **Benched ideas** from DESIGN.md, when they earn their place.

---

## Separate tracks

These don't block milestones. Pick them up when their trigger arrives.

- **Formula-based simulation for quiet hexes.** Trigger: profiling shows CPU pressure. Hexes with no enemies switch from the full sim to rate formulas for harvesting, refining and charge, and back to the full sim when anything interesting happens. Battles always use the full sim. The switch must depend only on sim state, never on what the player is looking at.
- **Multiple workers.** Trigger: one thread can't keep up. Give each hex its own RNG stream and apply cross-hex effects at tick boundaries in a fixed order, so results stay deterministic.
- **Desktop and Steam.** Trigger: a slice with footage worth showing (likely during Milestones 3 or 4). Electron wrapper, Steamworks integration, a Steam store page to start collecting wishlists, file-based saves behind the same `SaveStore` interface. Keep a web demo.
- **Native sim (Rust).** Trigger: profiling shows TypeScript is the bottleneck even with the above.
