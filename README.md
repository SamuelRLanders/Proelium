# Proelium

An endless real-time space fleet strategy game. You grow a fleet across a procedurally generated hex map by exploring, exploiting resources, expanding and exterminating enemy fleets. Everything you own is a ship, from fighters to harvesters, refineries and charging docks, so when a region runs dry the whole fleet picks up and moves on. Battles are the core: hundreds of specialized, programmed ships fighting in real time, directed from your flagship.

There is no ending. Like Clash of Clans, you set your own goals.

## Design pillars

1. **The four X's.** Explore, Exploit, Expand, Exterminate. Battles are the core; the other three feed them.
2. **Choices build identity.** Lean into one X, but you still need some of the others.
3. **Large, epic battles.** Hundreds of ships with different roles working in unison.
4. **Simple, yet beautiful, visuals.**
5. **No feature clutter.** Anything that doesn't earn its place is removed.
6. **The player feels powerful.** Drains create choices; gains balance them.
7. **Everything is a ship.** No structures, except oddities found in space.

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md): the master design document. The full game design, the decision log and open questions. Kept up to date as the design changes.
- [docs/ROADMAP.md](docs/ROADMAP.md): the implementation plan, milestone by milestone.
- [CLAUDE.md](CLAUDE.md): technical decisions, the tech stack and the state of the code.

## Status

Redesign adopted in December 2026 (see [docs/DESIGN.md](docs/DESIGN.md)). The code is still the earlier battle prototype: a deterministic real-time fleet battle sim in the browser, which the new design's battles will build on.
