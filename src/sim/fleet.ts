import { SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClassId } from "./shipClasses";

/** Maximum points a fleet may spend. */
export const POINT_CAP = 400;

/** How many groups of each ship class a fleet contains. */
export type Fleet = Record<ShipClassId, number>;

export function emptyFleet(): Fleet {
  return Object.fromEntries(SHIP_CLASS_IDS.map((id) => [id, 0])) as Fleet;
}

/** Starting fleet for new players: 130 points. */
export function defaultFleet(): Fleet {
  return { ...emptyFleet(), drone: 10, fighter: 20, heavyFighter: 10 };
}

export function fleetCost(fleet: Fleet): number {
  let total = 0;
  for (const id of SHIP_CLASS_IDS) total += fleet[id] * SHIP_CLASSES[id].cost;
  return total;
}

/** Total individual ships (drone bundles count as three). */
export function fleetShipCount(fleet: Fleet): number {
  let total = 0;
  for (const id of SHIP_CLASS_IDS) total += fleet[id] * SHIP_CLASSES[id].groupSize;
  return total;
}

/** The most groups of `id` the fleet could hold, given what the other classes already cost. */
export function maxCount(fleet: Fleet, id: ShipClassId, cap = POINT_CAP): number {
  const othersCost = fleetCost(fleet) - fleet[id] * SHIP_CLASSES[id].cost;
  return Math.max(0, Math.floor((cap - othersCost) / SHIP_CLASSES[id].cost));
}

/** Returns a new fleet with `id` set to `count`, clamped to a whole number in [0, maxCount]. */
export function setShipCount(fleet: Fleet, id: ShipClassId, count: number, cap = POINT_CAP): Fleet {
  const n = Number.isFinite(count) ? Math.floor(count) : 0;
  const clamped = Math.min(Math.max(n, 0), maxCount(fleet, id, cap));
  return clamped === fleet[id] ? fleet : { ...fleet, [id]: clamped };
}

export function isValidFleet(fleet: Fleet, cap = POINT_CAP): boolean {
  return SHIP_CLASS_IDS.every((id) => Number.isInteger(fleet[id]) && fleet[id] >= 0) && fleetCost(fleet) <= cap;
}

/** Parses untrusted data (saved games, network) into a fleet, or null if it isn't a valid one. */
export function parseFleet(data: unknown, cap = POINT_CAP): Fleet | null {
  if (typeof data !== "object" || data === null) return null;
  const fleet = emptyFleet();
  for (const id of SHIP_CLASS_IDS) {
    const v = (data as Record<string, unknown>)[id];
    if (v === undefined) continue;
    if (typeof v !== "number") return null;
    fleet[id] = v;
  }
  return isValidFleet(fleet, cap) ? fleet : null;
}
