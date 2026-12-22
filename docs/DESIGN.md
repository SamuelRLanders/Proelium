# Proelium master design document

Last updated: 2026-12-22

This is the single source of truth for what Proelium is and how it plays. When a design decision is made or changed, update this file in the same change: edit the relevant section, add a row to the [decision log](#decision-log) saying what it replaced and why, move settled questions out of [open questions](#open-questions-and-benched-ideas), and bump the date above. [CLAUDE.md](../CLAUDE.md) covers code and technical decisions; this file covers the game.

## Contents

1. [Overview and design pillars](#overview-and-design-pillars)
2. [Core loop and time model](#core-loop-and-time-model)
3. [Map, territory and movement](#map-territory-and-movement)
4. [Exploration](#exploration)
5. [Exploitation: energy](#exploitation-energy)
6. [Exploitation: materials and refining](#exploitation-materials-and-refining)
7. [Expansion: fleet, charge and technology](#expansion-fleet-charge-and-technology)
8. [Sacrifices, streaks and monument ships](#sacrifices-streaks-and-monument-ships)
9. [Extermination: battles](#extermination-battles)
10. [Battle outcomes: winning, losing and retreat](#battle-outcomes-winning-losing-and-retreat)
11. [Ship roster](#ship-roster)
12. [Ship programming and default behaviors](#ship-programming-and-default-behaviors)
13. [Player identity and playstyles](#player-identity-and-playstyles)
14. [Prestige, PvP and long-term goals](#prestige-pvp-and-long-term-goals)
15. [Lore (optional)](#lore-optional)
16. [Decision log](#decision-log)
17. [Open questions and benched ideas](#open-questions-and-benched-ideas)

---

## Overview and design pillars

Proelium is an endless real-time space fleet strategy game. The player grows a fleet across a procedurally generated hex map by exploring, exploiting resources, expanding, and exterminating enemy fleets. There is no ending: like Clash of Clans, players set their own goals and usually stop once their fleet is maxed out and every upgrade is owned.

The game is built around four pillars, the four X's: **Explore, Exploit, Expand, Exterminate.** Extermination (battles) is the core; the other three feed it.

Design pillars that every feature is checked against:

- **Player choices build the player's identity.** Players can lean into one X, but must still do some of the others so their specialty feels earned.
- **Battles feel large and epic:** hundreds of ships with different roles working in unison.
- **Simple, yet beautiful, visuals.**
- **No feature clutter.** Anything that does not earn its place is removed.
- **The player feels powerful.** Drains exist to create choices, but gains must balance them.
- **Everything is a ship.** There are no structures, except oddities found in space. Harvesters, depots, refineries, charging docks and monuments are all ships in the fleet.

*Why everything is a ship:* resources run out, so the player must keep moving. A fleet made only of ships can pick up and go, which keeps the nomadic loop intact and keeps the game to one core concept.

## Core loop and time model

The game runs in real time, with discrete phases layered on top for pacing. The player always feels like they are playing live, while phases give a predictable rhythm for when big things happen.

### Real-time layer

- Inside a hex, the player flies the flagship freely, and the camera follows it, keeping it at the centre of the screen. Steering uses the cursor: within an invisible circle around the flagship (about a fifth of the screen) it holds still; outside it, it heads toward the cursor, turning and speeding up smoothly like other ships rather than snapping to the cursor's direction.
- Other ships do not simply follow the flagship. Each ship acts on its default behavior or its program: some follow the flagship, some harvest, some patrol the edge of the hex, and some sit in the center guarding resources.
- Harvesting, refining, building, exploring and fighting all happen in real time.

### Phase layer

A phase change is when the map changes and new threats appear. Three things happen:

- Space morphs reshape hexes the player does not occupy.
- A random number of bot fleets are placed in nearby hexes. Some want to fight; others try to avoid a fight.
- The player can make a sacrifice.

Because several bot fleets can appear at once, a single phase may bring several battles, or none. Players know that a phase change is when to expect action, so the pacing is predictable.

**Phase advance rule:** the phase advances when none of the player's connected ships, flagship included, is in any hex the player held when the phase began. In practice, the player must move their whole fleet into new ground; swapping fleets between hexes already held doesn't count. Fleets that are cut off (see [Map, territory and movement](#map-territory-and-movement)) do not count toward this rule. While the flagship is lost, nothing is connected and the phase can't advance.

*Why this rule:* earlier versions counted a number of fleet moves, or only moves into new hexes. Both could be gamed by shuttling a few small ships back and forth. Requiring every ship to move cannot be gamed that cheaply. Known cost: it favors exploration and extermination players. Exploit and expand players with large, slow fleets will change phase less often, and so make fewer sacrifices. This is accepted for now.

### The loop within one phase

1. Arrive in new hexes.
2. Scout, harvest, refine and build in real time.
3. Fight battles as they come, or seek them out.
4. Sources run dry, pushing the player onward.
5. Move the whole fleet to new hexes. The phase advances: space morphs reshape the map, new bot fleets appear nearby, and the player can make a sacrifice.

*Why mix real time and phases:* real time keeps the game feeling alive and lets battles be hands-on. Phases add the standardized pacing of a turn-based game. The mix is unconventional and somewhat risky, but it aims to take the best of both.

## Map, territory and movement

Fleets move one adjacent hex at a time and may leave the player's connected territory. A fleet that does loses contact and lives only as long as its charge lasts.

### Map

- The map is an endless grid of procedurally generated hexes, generated from the world seed as it's explored.
- The player can have multiple fleets in different hexes at once.

**Connection:** a hex is connected if a line of occupied hexes can be drawn from it to the hex holding the player's flagship. While the flagship is lost (between its destruction and its recovery), no hex is connected.

### Moving between hexes

- A fleet can only move to an adjacent hex. To go farther, it moves one hex at a time.
- The flagship simply flies across an edge into the neighbouring hex when the player steers it into that edge. It needs no move order.
- Moves are physical. Each hex has six edges, one facing each neighbor. To move, ships fly to the edge facing the destination and cross it, then enter the next hex at the matching edge. Slow ships take longer to get out, exactly as in a retreat.
- Moves are ordered and paid for from the flagship interface, where most of the player's control happens. The player selects ships, picks the destination, and pays the whole cost up front when the move is ordered. The selected ships then head for the edge facing the destination. The flagship goes only if it is one of the selected ships, so the player can send a raid or dash without it, or move a fleet in another connected hex.
- A move can't be refunded, even if it is cancelled or some ships never make it out of the hex.
- Every move costs resources in proportion to the size of the fleet being moved, so each extra hex of distance costs another move.
- A fleet may move into a hex that leaves it unconnected. When it does, the fleet becomes cut off.

### Cut-off fleets

- A fleet in a hex that is not connected loses communication. The player can no longer see, control or move it until it is connected again. Orders for it (waypoints, marks, moves, recalls) are ignored.
- It keeps doing what it was doing, following its programmed behavior.
- It can be attacked or destroyed by events while the player cannot see it.
- It cannot reach the player's charging docks, so its ships slowly run out of charge and die. Charge is the clock.
- A fleet that brought its own harvesters, depots, power distribution and a charging dock can keep itself alive, but only until the local sources run dry. It acts as a temporary outpost. The exact timing still needs tuning.
- By default, a fleet that loses contact stays put. Moving costs resources, so an unprogrammed fleet assumes it should not move. The player can program fleets to do something else, such as head back toward connected territory or keep raiding.
- Cut-off fleets do not count toward the phase advance rule, since they cannot be ordered to move.

### How a fleet gets cut off

- A lost battle splits the player's territory.
- The player sends it out deliberately: a dash of one or more hexes to raid, grab a resource or scout, planning to reconnect in time.

*Why this system:* it replaced several narrower fixes for split territory (a convenient space morph, a rescue mission, a free reposition of every hex after a loss). One rule now covers split territory, raids and scouting dashes, and it gives a natural reason to split forces. Charge became the clock because phases only advance when the player moves the whole fleet. A deadline counted in phases would put no pressure on the player, since they could simply wait. Moving one hex at a time keeps distance meaningful: a long trip costs more and takes longer.

## Exploration

Exploration is about deciding which hex to move to next, using partial information from satellites and accepting the risk that space changes around you.

### Satellites

- Satellites scope out nearby hexes so the player knows roughly what they will find before moving.
- Satellite technology and upgrades improve how much the player can see.
- Satellites only observe. They do not affect space.

### What can be found in a hex

- **Planets and other orbital bodies:** harvested for materials; each body type has its own mix of materials.
- **Stars:** harvested for solar energy. Stars run dry too, so a cut-off fleet can't live off one forever.
- **Black holes:** dangerous; late-game source of gravitational energy.
- **Relics:** random benefits, including information.
- **Oddities and monuments:** rare fixed objects in space.
- **Enemy bot fleets:** battles, blueprints, information and loot.

### Timed events

- Solar storms heavily damage ships.
- Rare-mineral asteroids fly through a hex for only a short time.

### Space morphs

- Space morphs happen at each phase change. They only change hexes the player does not occupy.
- A morph can remove something. For example, a high-value planet the player chose not to visit may be gone.
- A morph can also create something: an anomaly, a rare-element asteroid field or a relic.
- Morphs can remove bot fleets from the map or add new ones.
- Monument ships powered by exotics push morphs toward better results. Better monument ships push them further.
- Battles never trigger space morphs.
- **The core decision:** if two nearby hexes both hold something valuable, the player picks one and risks losing the other at the next phase change.

### Bot fleets

At each phase change, a random number of bot fleets are placed in nearby hexes. Some want to fight and others try to avoid it. The map favors many small bot fleets over a few large ones, because beating fleets weaker than your own is one of the cheapest ways to make the player feel powerful.

*Why morphs can help:* originally morphs only took things away, which added to the feeling that the game drains the player. Good outcomes turn morphs into a gamble the player can influence. Monument ships, not satellites, influence morphs, so each ship keeps one clear job: satellites observe, monuments change space.

## Exploitation: energy

Energy comes in five forms, from least to most powerful: **Solar → Fission → Fusion → Gravitational → Quantum.** Players start with solar and work their way up.

| Form | Source | Notes |
| --- | --- | --- |
| Solar | Stars | Starting energy. |
| Fission | Radioactive materials | Fuel decays in storage. |
| Fusion | Hydrogen and helium from the atmosphere of nearly any celestial body | The most available energy source, but not the strongest. |
| Gravitational | Black holes | Late game. |
| Quantum | Quantum harvesters | Harvests information, not energy; tied to technology. |

### Rules

- Each form is more powerful than the last, but each also powers select ship abilities. Early forms like solar stay relevant in the late game.
- There is one harvester type and one storage depot type for each form.
- Building a ship costs materials plus the energy form that ship runs on. Upgrading a ship costs information plus that energy form.
- To unlock the next form, the player must produce massive quantities of the previous one. The bottleneck for each tier is the tier before it, not a material.

*Why the previous tier is the bottleneck:* each new energy form becomes a big, visible milestone, which is a natural moment of surplus. Exploit-focused players reach these milestones first, which fits their identity. Exotics were considered as the bottleneck for gravitational and quantum tech and rejected, to keep the energy ladder self-contained.

## Exploitation: materials and refining

Gameplay uses five material categories, each defined by one behavior. Real elements stay as flavor: a scan might read "uranium-rich, trace iron," but mechanically that body yields a mix of Radioactives and Metals, shown as a bar.

| Category | Use | Behavior |
| --- | --- | --- |
| Metals | Building ships | Stable. |
| Volatiles | Ammunition | A storage ship holding volatiles explodes when destroyed, damaging nearby ships on both sides; more volatiles, a bigger blast. |
| Radioactives | Fission fuel | Decay over time and are lost. |
| Organics (biomass) | Sacrifices; building repair ships | Grow slowly when kept in charged containment. |
| Exotics | Upgrades; powering monument ships | Make ships lighter, reducing charge drain; power monument ships so they create more beneficial space morphs. |

### Harvesting and refining

- Material harvesters collect a raw mix of every category in the source. The ratios depend on the type of orbital body.
- A raw mix must be refined before use. A basic refinery turns a depot's mix into one chosen category, and the rest is lost.
- Upgraded refineries keep some of the lost material and can refine into several categories at once.
- **The skill:** store mixes from different sources in different depots, then refine each separately to get the most value.
- Sources run dry over time, which forces the player to keep moving. This includes stars.
- A material depot holds refined stock plus at most one raw mix, from one source. A harvester fills a depot already holding its source's mix, or else one with no raw mix; with neither, it stops.
- The more material a depot holds, the faster it uses charge.

### Where resources live

- Materials and energy are harvested and stored locally, in depot ships in a particular hex.
- They can be spent from anywhere in connected territory: building a ship or paying for a move draws on stores in any connected hex, not only the hex where the spending happens.
- Stores in a cut-off hex can't be spent elsewhere until the hex is connected again.
- Because the stores sit in real depots, losing a hex still loses what was stored there, and fuller depots still drain more charge.
- Information has no storage. It is a single total held by the player, not by any ship, so it can't be destroyed or stolen in battle.

*Why categories instead of the full periodic table:* 118 elements conflicted with the no-clutter pillar, and picking only a few elements still distracted from the rest of the game. What made elements appealing was how they interact with play (decay, explosions). Categories keep those interactions and drop the bookkeeping.

*Why these behaviors:*

- Radioactives simply decay. Biomass growth is the gain that balances this loss, so the economy has one drain and one matching surplus.
- Exploding volatiles punish packing ships tightly, which helps push players to spread out (see [Battles](#extermination-battles)).
- Full depots draw more charge, so heavy storage has a cost. This replaced an idea to slow heavily loaded ships, because depots are already very slow.
- Exotics power monuments rather than being stored on them, so the monument stays a sacrifice interface and never doubles as a storage depot.

## Expansion: fleet, charge and technology

Expansion means a bigger fleet, more hexes and better technology. Fleet size has no hard cap, but charge sets natural limits.

### Growing the fleet

- Building a ship costs materials plus the energy form it runs on.
- A newly built ship appears wherever there is enough room near the flagship.
- Hex count grows by moving fleets into more hexes and by winning battles.

### Natural limits on fleet size

- **Charging:** every ship except the flagship must be recharged at charging docks. A ship low on charge flies to a dock in its hex and stays by it until it's full; each dock charges only a few ships at a time. Each hex has a hard cap on charging docks, so a hex can only keep so many ships charged.
- **Depletion:** a ship that runs out of charge slowly takes damage until it is destroyed. Repair ships cannot heal fast enough to keep depleted ships alive.
- **Coordination overhead:** every ship in a network must stay in sync with every other ship, so charge drain grows with the size of the network. Splitting the fleet into separate squadron networks saves energy but gives up the bonuses of coordinating. A ship that runs out of charge drops out of the network and drifts.
- **Heavy storage:** fuller depots use charge faster.
- **Exotic upgrades** make ships lighter and reduce drain, which partly offsets the limits above.

*Why coordination overhead:* larger fleets needed a reason to drain faster. The first idea, ships fighting each other's gravity, implied ships should drift together when out of charge, which was unwanted. Coordination overhead fits the AI theme and ship programming, avoids that problem, and creates a real choice between one big network and several small ones.

### Technology

- Information is the resource for technology. It is rare and comes in small amounts from many sources: battles (destroying an enemy flagship), relics and sacrifices. Later, quantum harvesters collect it directly.
- Research happens at the flagship. Ship upgrades cost information plus the ship's energy form.
- Some upgrades add functions, especially to functional ships. Most upgrades boost a ship's numbers.

### Blueprints

- New ship types are unlocked only by finding that ship in the wild and destroying it.
- Blueprints cannot be bought with information.

*Why:* it gives extermination players a reason to hunt specific enemies, and gives every battle a possible prize beyond loot.

## Sacrifices, streaks and monument ships

At each phase change, the player can make one sacrifice: they give up resources in exchange for a benefit. Sacrifices are sorted into the four X's, and repeating the same X builds a streak that grows stronger.

### How sacrifices work

- A sacrifice is made on a monument ship, which the fleet carries like any other ship.
- It costs resources. Organics (biomass) are the key sacrifice material.
- The choice works like picking a strategy card in Twilight Imperium: one significant benefit for the next phase.

### Sacrifice ideas by X

First pass; the Exploit list is new and still needs ideas.

| X | Ideas |
| --- | --- |
| Explore | More relics found; prevent space morphs; gift of information. |
| Expand | Cheaper construction; move a fleet between hexes for free; fewer battles, with a defense boost. |
| Exploit | To be designed, for example faster harvesting, better refinery yield, slower radioactive decay, faster biomass growth. |
| Exterminate | More battles, with an attack boost; gift of ship blueprints. |

### Streaks

- Choosing a sacrifice from the same X phase after phase builds a streak. Each step adds passive perks for that playstyle.
- Each step costs more than the last, but the benefit grows faster than the cost, up to a cap.
- Breaking the streak, by choosing a different X or skipping a sacrifice, drops the streak several levels. It does not reset to zero.

*Why streaks:* they make repeated choices build the player's identity, so specializing is rewarded. *Why the softened break:* if a break reset everything, rising costs would eventually force a break and wipe out a long streak at once. That cliff would feel bad and pressure players never to deviate. Dropping a few levels keeps specializing strong without a cliff.

### Monument ships

- They are the interface for sacrifices.
- Powered with exotics, they create more beneficial space morphs. Better monument ships push morphs further.
- They do not store materials. Keeping them separate from depots gives each ship one clear job.
- Because they matter so much, they are high-value targets in battle.

*Why a ship and not a fixed monument:* it keeps the everything-is-a-ship rule and removes the question of whether the player must find a monument to make a sacrifice.

## Extermination: battles

Battles are the core of the game: large fleets of specialized, programmed ships fighting in real time, with the player directing the fight through the flagship.

### How battles start

- At each phase change, a random number of bot fleets are placed in nearby hexes. Some seek a fight and others avoid one, so a phase may bring several battles or none.
- The player can seek out battles by hunting those fleets.
- Bot fleets that want to fight attack the player, sometimes when the player doesn't want a battle.

### During a battle

- Attacking and defending work the same way: both fleets fight each other.
- The flagship is how the player takes part. It fires special weapons and assigns targets to individual enemy ships.
- **Marking:** clicking an enemy ship marks it. Every one of the player's ships that can see the marked ship attacks it ahead of anything else; ships that can't see it carry on as before. The mark lasts until it's cleared or the ship is destroyed. One mark at a time.
- **Waypoints:** clicking empty space sets a waypoint. Ships with no enemy in sight head there and circle it instead of the hex centre, until it's cleared.
- In battles against bots, the player can pause to study the field. Pausing is global: the whole game stops, in every hex. While paused the camera comes free of the flagship so the player can look around, and they can still mark enemies and set waypoints; those orders take effect the moment the game resumes, and the camera returns to the flagship.
- Ships behave according to the programs set at the flagship terminal.
- Ships use charge faster in battle because of their high output. Supply ships become crucial for carrying energy to ships to keep them running.
- Unless the player retreats, a battle is played until every ship on one side is destroyed.
- Battles never trigger space morphs.

### What players fight for

Players must balance several goals at once:

- **Resources:** defending their own depots, which can be damaged and stolen, or attacking the enemy's.
- **Information:** destroying the enemy flagship is how information is gained in battle.
- **Blueprints:** destroying ship types they have never beaten before.
- **Protecting their flagship:** losing it mid-battle means losing special weapons and targeting.

### Battles in other hexes

- A battle can happen in a hex the player occupies while their flagship is elsewhere, so they cannot watch it. The player gets a warning.
- They can let it play out on its own, or pay to move there, bringing extra forces if they want.

### Why players will sometimes split their forces

Lanchester's laws say a concentrated force is always more efficient, so the game needs reasons to split up. These systems provide them:

- The cap on charging docks per hex limits how many ships one hex can keep charged.
- Coordination overhead makes one giant network expensive.
- Suicide bomb ships cause massive explosions that devastate tightly packed fleets.
- Exploding volatiles punish ships packed tightly together.
- Fleets can dash to other hexes to raid or grab resources.
- Threats and timed events can appear in several hexes at once.

## Battle outcomes: winning, losing and retreat

The winner takes everything the loser lost in that hex. A loss is heavy but recoverable, because the loser keeps their fleets in other hexes.

### Winner

- Gets everything the loser lost in the hex.
- Gains prestige, scaled by the power difference between the two sides.
- Gets a resource bonus based on how fast the battle was won.
- Still loses the ships it lost in the fight, and must rebuild them.
- Occupies and controls the hex.

### Loser

- Loses everything they had in the hex: ships (possibly hundreds) and stored resources.
- Loses prestige.
- Chooses where their flagship recovers and reappears: any hex where they still have ships, once 10 seconds have passed since it was destroyed. Since connection is measured from the flagship's hex, this choice decides which of their remaining fleets stay connected. If they have no ships left anywhere, the flagship recovers alone in the nearest empty hex to where it fell.
- Keeps all fleets in other hexes, which lets them bounce back.
- Any of their hexes that end up unconnected become cut-off fleets (see [Map, territory and movement](#map-territory-and-movement)).

After a battle, a bot attacker may attack the player again. The chance is a weighted probability based on how aggressive that bot is. The player may also attack the bot.

### Retreat

- The player can retreat instead of fighting to the last ship. They give up the hex.
- Every ship must physically fly to the edge of the hex and leave it. The battle continues while they do.
- Slow ships are not lost automatically, but they are more likely to be destroyed before they escape. Very slow ships (depots, refineries, harvesters, charging docks) are most at risk.
- Ways to improve a slow ship's odds: speed upgrades, dropping its cargo to move faster, and programming it to stay near the edge of the hex.
- Ships left in the hex when the battle ends are lost to the winner. Anything already destroyed or taken stays lost.

*Why retreat:* it replaced a yield option that cost a share of all the player's resources. That punished the player well beyond the battle and worked against feeling powerful. A physical retreat creates hard, skill-based choices with no extra rules: which ships to cover, whether to dump cargo, and where to position slow ships before a fight ever starts.

*Why losing is total within the hex:* it makes defending key hexes matter, and makes the hex where most resources are stored a high-stakes target. Keeping the rest of the fleet intact means one loss is a setback, not the end.

## Ship roster

The roster has battle ships and functional ships. Both lists are still in progress. Ships marked very slow are the most at risk during a retreat.

### Battle ships

| Ship | Role | Speed |
| --- | --- | --- |
| Flagship | The player's ship: camera, special weapons, targeting, ship programming terminal and research. Needs no charge. Recovers after a loss where the player chooses. Idea: a fear factor that grows with prestige. For now its only weapon is a laser it fires on its own at enemies in range; the special weapon will be designed later. | Player-controlled |
| Rammer | Close-range ramming attacks. It survives each hit (taking a little damage itself), bounces off, veers away and comes back for another run after a short cooldown. | Fast |
| Fighter | General combat: short laser bursts. | Fast |
| Camouflage | Stealth. | To be decided |
| Suicide bomber | Massive explosions that devastate tightly packed fleets. | To be decided |
| Stationary cannon | Defensive weaponry. | Very slow |
| Shield ship | Defensive shields. | To be decided |

### Functional ships

| Ship | Role | Speed |
| --- | --- | --- |
| Energy harvester | Collects one energy form. | Very slow |
| Energy storage depot | Stores one energy form. | Very slow |
| Material harvester | Collects raw material mixes. | Very slow |
| Material storage depot | Stores raw or refined materials. | Very slow |
| Refinery | Turns raw mixes into categories. | Very slow |
| Charging dock | Recharges ships; hard cap per hex. | Very slow |
| Supply ship | Moves materials and energy between ships. | To be decided |
| Satellite | Scopes out nearby hexes. | To be decided |
| Monument ship | Sacrifice interface; powered by exotics to improve space morphs. | To be decided |
| Repair ship | Heals ships; built with biomass. | To be decided |

Research, squadron formation and ship programming all happen at the flagship rather than on separate ships. *Why:* a dedicated ship for each would add ships without adding decisions.

*Why repair ships use biomass:* repair ships should not depend on a supply of materials and energy to do their job. Making biomass their build cost ties them to organics without a running cost.

## Ship programming and default behaviors

Ships are programmed at the flagship terminal, and every program comes with sensible defaults so programming is never required just to avoid chores.

### What can be programmed

- Battle behaviors and strategies for each ship type and squadron.
- Logistics, such as harvesters dropping their loads at the correct depots.
- Squadron formation. Each squadron can be its own network, which ties into coordination overhead.
- What a fleet does when it loses contact.

### Defaults

- Every program ships with a working default. Ship types have different defaults: some follow the flagship, some harvest, some patrol the edge of the hex, and some guard resources in the center.
- **Lost contact:** the default is to stay put, because moving costs resources. The player can program a fleet to head back toward connected territory or keep raiding instead.
- **Retreat readiness:** slow ships can be programmed to stay near the edge of the hex so they can escape faster.

**Suggested approach (not yet decided):** priority rules written as if-then lines, similar to the gambit system in Final Fantasy XII. For example: *if an ally is below 30% charge, resupply it.* This fits the AI-pawn theme and is much easier to build and learn than real code.

*Why defaults matter:* ship programming is a large feature and a big source of depth. Good defaults let players who don't enjoy programming still play well, while players who do enjoy it can go deep.

**Still to work out:** the logistics of programmed fleet movement, including how a fleet picks its path hex by hex and how it behaves if attacked on the way.

## Player identity and playstyles

Players should be able to play the way they want. Leaning into one X makes them worse at the others, but they still need some of the others so their specialty feels earned. For example, a player who wants a powerful fleet can prioritize extermination throughout, but must still explore, exploit and expand enough to support it.

### Where identity comes from

- The upgrades the player chooses.
- The direction they explore: toward danger or away from it.
- The sacrifices they make, and the streaks those build.
- Fleet composition, squadrons and ship programs.

### Playstyles

| Playstyle | Prioritizes | Rewarded by |
| --- | --- | --- |
| Explore | Scouting, relics, information, moving often | Satellites, relics, morph gambles, Explore sacrifices; the phase rule favors frequent movers |
| Exploit | Harvesting, refining, storing, energy tiers | Refinery upgrades, biomass growth, energy milestones, Exploit sacrifices |
| Expand | Fleet size and hex count | Charging docks, cheaper construction, free moves, Expand sacrifices |
| Exterminate | A powerful battle fleet | Blueprints, information from flagship kills, prestige, Exterminate sacrifices |

*Why specialization has diminishing returns elsewhere:* if one X could carry a player alone, the other three would become optional and the game would narrow. Making each X depend partly on the others keeps all four pillars in play.

**Known imbalance:** the phase rule (move the whole fleet) favors Explore and Exterminate players. Exploit and Expand players with large, slow fleets change phase less often, so they build streaks more slowly. A possible fix is Exploit and Expand sacrifices whose perks last longer or keep growing between phases.

## Prestige, PvP and long-term goals

Prestige ranks players against each other, and PvP is planned but not yet designed. Everything else is being built first.

### Prestige

- Winning a battle gains prestige; losing one costs prestige.
- The amount depends on the power difference between the two sides.
- Ideas: a high-prestige player sees fewer attackers because of intimidation, and the flagship gains a fear factor as prestige rises.

### PvP

- Real player-versus-player combat is intended. How it works is undecided.
- Alliances, where players team up with other fleets for major battles, are an idea for later.

### Long-term goals

- The game is endless, with no final victory.
- In Clash of Clans, PvP, clan wars and timed upgrades keep players going. Until PvP exists, the single-player game needs its own long-term pull. Options include bot threats that grow over time, prestige tiers, and rare blueprints found only deep into a save.
- A natural stopping point is a fully upgraded fleet with every upgrade owned.

## Lore (optional)

The lore is low priority and could be cut entirely. The game must stand on its systems alone.

### Original concept

- The player is a small AI pawn in a simulation created by Satan to test war tactics against God, and is told to make war.
- The player doesn't know this at first. They discover it by exploring for clues, observing the nature of the universe, receiving occasional divine revelations, and making sacrifices for power.
- Lore appears as the player's thoughts in a computer-terminal style dialog. Normal thoughts are white; revelations appear in a different color.

### If the lore is cut

Sacrifices still need a light reason to exist, such as offerings to an unknown force. A sentence of flavor is enough. The AI-pawn idea can stay as background, since it fits ship programming and coordination overhead.

## Decision log

Newest entries go at the bottom of the table for their review. Each entry says what was decided, what it replaced, and why.

### December 2026 design review

| Topic | Decision | Replaced | Why |
| --- | --- | --- | --- |
| Ending | Endless, no win condition. | Undefined. | Players set their own goals, as in Clash of Clans. |
| Ship behavior in a hex | Each ship follows its default or program (follow, harvest, patrol, guard). | All ships follow the flagship. | Fleets feel alive; programming matters. |
| Materials | Five behavior-based categories; real elements as flavor. | Full periodic table. | Keeps decay and explosions, removes clutter. |
| Radioactives | Decay and are lost. | Decay into metals (considered). | Biomass growth is the matching gain. |
| Organics | Biomass grows in charged containment; builds repair ships. | Organics only for sacrifices. | Adds a gain; repair ships avoid running costs. |
| Exotics | Reduce charge drain; power monument ships for better morphs. | Stored on monument ships (considered). | Monuments stay a sacrifice interface, not a depot. |
| Fusion | Fuel is hydrogen and helium from nearly any atmosphere. | Undefined. | Most available energy, not the strongest. |
| Heavy storage | Fuller depots use more charge. | Loaded ships move slower. | Depots are already very slow. |
| Energy tiers | Each tier unlocked by mass-producing the previous one. | Exotics as bottleneck (rejected). | Keeps the energy ladder self-contained; creates milestones. |
| Fleet size drain | Coordination overhead grows with network size. | Gravity between ships. | Fits the AI theme; avoids ships clustering when depleted. |
| Phase change events | Space morphs and new bot fleets arrive at each phase change. | Morphs on every move and battle. | Predictable pacing; battles never trigger morphs. |
| Space morphs | Only affect unoccupied hexes; can add or remove good things and bot fleets. | Only negative; satellites considered as the influence. | Balances drains; satellites only observe. |
| Bot fleets | Random number placed nearby each phase; many small fleets; some avoid battle. | Undefined. | Easy wins feel powerful; a phase can hold several battles or none. |
| Sacrifices | Sorted into the four X's, made on monument ships. | Unsorted list; fixed monuments considered. | Supports identity; keeps everything-is-a-ship. |
| Streaks | Perks grow with each repeat; costs grow slower than benefits up to a cap; breaking or skipping drops several levels. | Escalating cost only. | Rewards specializing without a cliff. |
| Phase advance | No ship in a hex it held last phase. | N fleet moves; new-hex-only moves; minimum fleet size. | Earlier rules could be gamed with small ships. |
| Movement | Adjacent hexes only, one at a time; may leave territory; cost by fleet size per move. | Moves that would disconnect a fleet were blocked. | Enables raids and dashes; handles split territory. |
| Split territory | Unconnected fleets are cut off and run on charge; default is to stay put. | Space-morph fix; rescue mission; free repositioning. | One rule covers all cases. |
| Losing a battle | The loser chooses where the flagship recovers. | Rebuild in an adjacent controlled hex. | Works with the new movement and connection rules. |
| Bot re-attacks | Weighted chance based on the bot's aggressiveness. | Guaranteed one-phase break. | Bots feel distinct. |
| Retreat | Give up the hex; every ship must fly out; slow ships are more likely to die. | Yield costing a share of all resources. | Less punishing; skill-based tradeoffs. |
| Battle loot | Winner gets everything the loser lost in the hex. | Only a portion of depots available. | Simpler; raises the stakes of key hexes. |
| Splitting forces | Suicide bomb ships punish tight clumps. | Undefined. | Another counter to Lanchester concentration. |
| Research | Done at the flagship. | Research lab ship. | Fewer ships, same decisions. |
| Ship programs | Every program has defaults. | Undefined. | Programming stays optional depth. |
| Lore | Optional, low priority. | Core framing. | Systems matter more. |

### December 2026 follow-up (2026-12-21)

| Topic | Decision | Replaced | Why |
| --- | --- | --- | --- |
| Moving between hexes | Physical: ships fly to the edge facing the destination and enter the next hex at the matching edge. | Undefined (move could have been instant). | Same mechanic as retreat; slow ships pay for being slow; positioning matters. |
| Resource location | Materials and energy are stored locally in depots but can be spent from anywhere. | Undefined. | Keeps hexes worth defending without making every build a logistics chore. |
| Information | A single player-held total with no storage. | Undefined. | It's knowledge, not cargo; can't be stolen. |
| Pause | Global: pausing stops every hex. | Undefined. | Single-player; nothing should happen unseen while paused. |
| Cut-off stores | Resources in a cut-off hex can't be spent elsewhere. | Open question. | Consistent with cut-off fleets losing communication. |
| Ordering moves | Ordered and paid up front from the flagship interface; the selected ships head for the facing edge, and the flagship goes only if selected. No refunds. | Open question (pay per ship at the edge, or up front). | Most control happens at the flagship. |
| New ships | Appear wherever there is enough room near the flagship. | Open question. | Building happens where the player is. |

### Milestone 1 prototype (2026-12-21)

| Topic | Decision | Replaced | Why |
| --- | --- | --- | --- |
| Rammer | Survives its hits: takes some damage, bounces off, veers away and returns after a cooldown. | One-shot rammers (like the old drones), considered. | Keeps it distinct from the suicide bomber, which is the one-shot ship. |
| Flagship weapon | For now the flagship fires a laser on its own at enemies in range, like other ships. | One special weapon. | The special weapon will change as the game develops; a plain laser lets the flagship take part now. |
| Bot flagships | Bot fleets have no flagship for now. | Undefined. | Bot flagships matter once information exists (destroying one is how it's gained). |
| Default behavior (prototype) | Ships run rule lists (first matching if-then rule wins). For now every class runs one default: attack an enemy in sight; otherwise circle the player's waypoint, or else the hex centre. Follow, guard and patrol defaults come later. | Distinct defaults per ship type (follow, harvest, patrol, guard) from the start. | Keeps the battles that already work while the rule system is built; the per-type defaults need harvesting and moves to mean anything. |
| Flagship targeting | Click an enemy to mark it: every ship that sees it focuses it (one mark at a time, kept until cleared or destroyed). Click empty space to set a waypoint idle ships circle. | Assigning targets to individual ships. | One click directs the whole fleet; per-ship orders would be too fiddly in real time. |
| Pausing (prototype) | A pause button (and Space). Paused, the camera is free (drag, keys, minimap) and clicks still mark and set waypoints, applied on resume; resuming snaps the camera back to the flagship. | Undefined. | With the camera locked on a moving flagship, picking a target precisely is hard; pausing makes it easy. |
| Bot fleet (prototype) | About 3 s after the start, a bot fleet worth as many points as the player's fleet (at least 30) flies in through one edge picked by the seed. The battle ends when one side has no ships. | The deploy phase and a mirrored enemy deployment. | Ships exist in the hex from the start; an arrival from an edge previews how moves between hexes will look. |
| Arena size (prototype) | A hex is 3000 units from centre to corner, so a fighter needs about 45 s to cross it. | The 7200 × 4500 rectangle. | Big enough that crossing takes meaningful time and the flagship has room to manoeuvre. |
| Yield (prototype) | Removed from the battle prototype. | A yield button that ended the battle as a defeat. | Retreat replaces yield in the full design; until it exists, battles run to the end. |
| Flying the flagship | Cursor steering with a dead zone: inside a circle around the flagship covering about 20% of the screen it holds still; outside it heads toward the cursor, steering smoothly. The camera keeps the flagship centred; the map can't be dragged or panned while it follows. | Keyboard flying (the roadmap's first idea). | Easy to stop (bring the cursor in) and easy to manoeuvre, with one hand on the mouse. |

### Milestone 2 prototype (2026-12-21)

| Topic | Decision | Replaced | Why |
| --- | --- | --- | --- |
| Map size | Endless: hexes are generated from the world seed as needed, and only hexes with ships in them are simulated. | A bounded map, considered. | An endless game wants an endless map; generating by coordinates keeps it deterministic in any visiting order. |
| Flagship between hexes | The flagship crosses into the neighbouring hex by flying into the edge facing it (steered into it, not skimming along it). | Moving only through ordered moves. | The player is flying it anyway; it's also how they reach a battle elsewhere. |
| Bots in Milestone 2 | No bot fleets in play while the map system is built. The bot code is kept (and tested) for later. | Bot fleets placed at each phase change. | Build and judge the map, moves and phases first. |
| Choosing ships to move | A move names how many of each class go, or all of them; the ships nearest the facing edge go first. Moves already ordered can be recalled until the ships leave. Free until the economy exists. | Selecting individual ships. | Quick to order from the map; fleets of hundreds can't be picked ship by ship. |
| Retreat (prototype) | A move of every ship in the hex to a neighbour, during the battle. | Undefined in code. | Retreat was always meant to be physical; this is exactly that. |
| Hex contents in Milestone 2 | Empty space; bodies and resources arrive with the economy (Milestone 3). | Undefined. | Nothing to harvest yet. |
| Phase advance (stricter) | The phase advances when no connected ship is in any hex held when the phase began. | No ship in a hex it held last phase (which a swap between held hexes satisfied). | Closes the swap loophole. Kept under review: see open questions. |
| Flagship recovery | 10 s after it's destroyed, the flagship can recover at the centre of any hex where the player still has ships, their choice. With no ships left, it recovers alone in the nearest empty hex to where it fell. | Open question: anywhere, or only in or next to hexes held. | Gives the loser a real choice about which fleets stay connected, without letting the flagship jump somewhere new. |
| Battles elsewhere (prototype) | Battles in other connected hexes show as a warning in the HUD; the player flies there or lets them play out. Battles in cut-off hexes aren't shown. | Undefined in code. | Cut-off fleets have lost communication. |
| Map view (prototype) | A map over the battle (M or `map()`) shows the hexes where the player has ships, contact, battles, the hexes the phase rule wants left, and moves on their way. Opening it pauses the game; closing it resumes unless it was paused before. Moves and flagship recovery are ordered from it. | Undefined. | Strategic decisions need time to think; the battle view stays for flying. |
| Start of the game (prototype) | The app opens straight into a new game: the default fleet around the flagship in hex (0, 0). The home star system and the fleet editor are removed. | A home star system with buildings, a fleet editor and battles launched from HQ. | The redesign has no structures and everything is a ship; the map is the game. |
| No flagship, no contact | While the flagship is lost, no hex is connected: every order to a hex is ignored and the phase can't advance. | Undefined. | Connection is measured from the flagship's hex, so without one there is nothing to measure from. |

### Milestone 3 (2026-12-22)

| Topic | Decision | Replaced | Why |
| --- | --- | --- | --- |
| Recharging | Ships fly to a dock to recharge and hold by it until full; a dock charges a few ships at once. | A dock serving every ship in its hex (recommended). | More physical: where docks sit matters, and recharging takes ships out of the fight. |
| Delivering materials | Harvesters deliver straight to a depot in the same hex: the one already holding their source's mix, or else one with no raw mix. No hauling. | Hauling by supply ships. | Simple; mixes stay separate as long as there are enough depots. |
| Depot contents | A material depot holds refined stock plus at most one raw mix, from one source; refining turns the mix into stock in place. | One kind of contents per depot. | A single starting depot can hold the starting metals and still take a harvest. |
| Starting kit | The flagship, a handful of fighters (6), 2 charging docks, 1 solar harvester, 1 solar depot (part full), 1 material harvester, 1 material depot (with some metals) and 1 refinery. | The default battle fleet (30 fighters, 10 rammers). | Start small and self-sufficient. |
| Rammers | Not in the starting kit, and not buildable until discovered. | Available from the start. | New ship types come from blueprints (destroying one in the wild). |
| Stars run dry | Stars hold a finite amount of energy and are used up by harvesting. | Stars that never run dry (recommended). | Otherwise a cut-off fleet with a dock and a solar harvester could last forever. |
| Hex contents | Generated from the world seed and the hex's coordinates: maybe a star (about 45%), 0 to 3 planets of six types, each with its own mix. The home hex always has a star and a rocky planet. What's been harvested stays harvested. | Empty hexes. | Deterministic in any visiting order; the home guarantee makes the opening work. |
| Move cost | Solar energy per ship moved, weighted by class (depots and harvesters cost more), paid from connected depots when ordered. The flagship flies free. | Free moves. | Big fleets cost more to move, as designed. |
| Exotics (Milestone 3) | Harvested and stored only; their drain reduction comes with upgrades. | Reducing drain at once. | The design ties it to making ships lighter, which is an upgrade. |
| Coordination overhead | Drain grows gently with the size of a ship's network: all connected ships are one network, and each cut-off hex is its own. | Undefined in code. | Splitting into squadron networks comes with squadrons. |
| Volatile depots | A depot holding volatiles explodes when it's destroyed, hurting every ship nearby, either side; the blast grows with the volatiles inside. | Exploding on every hit. | One laser hit wiping out a depot would make volatiles unstorable; this still punishes packing ships together. |
| Choosing what to refine | Per hex: the player picks one material for all their refineries in a hex (on the map); metals by default. A refinery works on any depot in its hex. | Undefined. | One choice per hex is quick to make; refineries don't have to sit next to depots. |
| Bots (Milestone 3) | Still out of play; a debug action drops a bot fleet into a neighbouring hex for playtesting. | Bot fleets at each phase change. | Test battle drain and volatile depots without committing to bot rules yet. |
| Building (Milestone 3) | Instant: the ship appears beside the flagship at full charge, paid in metals and solar energy from depots in contact. Only one class is locked (rammers); charging docks are refused beyond the per-hex cap. | Undefined build time. | Gets the loop playable; build times or a builder ship can come later if instant building feels too easy. |
| Support ships hold station | Depots, docks and refineries hold still on rings around the waypoint (or the hex centre) instead of circling it like combat ships. | Circling the waypoint. | Found in the pacing check: a depot chasing a circling dock at the same speed never reached it, ran out of charge, and its loss starved the whole starting kit within ten minutes. |
| Paying for moves | Each ship's class has a mass (fighters 1, harvesters and docks 3, depots and refineries 4); a move costs 5 energy per unit of mass, paid from the depots the source hex draws on when ordered, all or nothing. Ships already on their way that are redirected pay nothing more; recalled moves aren't refunded. | "Weighted by class" without numbers. | Simple to read; heavy logistics ships make moving the whole territory a real cost. No refunds keeps orders meaningful. |

## Open questions and benched ideas

### Open questions

- How long a cut-off fleet survives on its own charge and resources.
- How programmed fleet movement works: pathing hex by hex, and behavior if attacked on the way.
- Whether to keep an exploration-based phase rule at all. The stricter rule is in place for now, but it may be replaced by one that depends on something other than exploration.
- How to offset the phase rule's bias against Exploit and Expand players.
- Whether players controlling the pace of phases lets cautious players avoid battles indefinitely. Resource depletion must be fast enough to keep them moving.
- How many bot fleets appear per phase, and how aggressiveness is set per bot.
- How much exotic power a monument needs to shift morphs, and by how much.
- Final sacrifice list for each X, especially Exploit.
- Speeds and stats for ships marked to be decided.
- How PvP works.
- Long-term goals for single-player before PvP exists.

### Benched ideas (may return later)

- Wreckage fields after battles that can be harvested.
- Sudden jackpots: a star flaring for a burst of solar energy, a refinery's rare high-yield run.
- A celebration when a blueprint unlocks, and a summary at each phase change showing how the fleet has grown.
- Fewer attackers for high-prestige players, through intimidation.
- Alliances with other fleets for major battles.
- Distress signals that lead to something.
