import { randomFleet } from "./ai";
import { edgeEntry, type Arena } from "./arena";
import type { Fleet } from "./fleet";
import { ENEMY, FORMATION_SPACING, type ShipPlacement } from "./hexSim";
import type { Rng } from "./rng";
import { FLEET_CLASS_IDS } from "./shipClasses";

/**
 * Bot fleets. Not in play for now: the map has no bots yet (DESIGN.md). Kept, and tested, for
 * when bot fleets come back; the golden battle replays still use them to set up fights.
 */

/** A random bot fleet is worth at least this many points, even against a tiny player fleet. */
export const MIN_BOT_POINTS = 30;

/** A random bot fleet worth `points` (at least MIN_BOT_POINTS). */
export function botFleet(rng: Rng, points: number): Fleet {
  return randomFleet(rng, Math.max(MIN_BOT_POINTS, points));
}

/** A bot fleet flying into an arena through an edge picked by `rng`, in rows just inside it, its classes mixed. */
export function botEntry(rng: Rng, arena: Arena, fleet: Fleet): ShipPlacement[] {
  const classes = FLEET_CLASS_IDS.flatMap((id) => Array<typeof id>(fleet[id]).fill(id));
  for (let k = classes.length - 1; k > 0; k--) {
    const j = rng.int(k + 1);
    [classes[k], classes[j]] = [classes[j]!, classes[k]!];
  }
  const edge = rng.int(6);
  const spots = edgeEntry(rng, arena, edge, classes.length, FORMATION_SPACING);
  return classes.map((classId, k) => ({ team: ENEMY, classId, x: spots[k * 2]!, y: spots[k * 2 + 1]! }));
}
