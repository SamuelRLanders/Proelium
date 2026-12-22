import { FLEET_CLASS_IDS, SHIP_CLASSES, type FleetClassId } from "./shipClasses";

/** Maximum points a fleet may spend. */
export const POINT_CAP = 400;

/** How many ships of each buildable class a fleet contains (the flagship comes on top). */
export type Fleet = Record<FleetClassId, number>;

export function emptyFleet(): Fleet {
  return Object.fromEntries(FLEET_CLASS_IDS.map((id) => [id, 0])) as Fleet;
}

/** Starting fleet for new players: 130 points. */
export function defaultFleet(): Fleet {
  return { ...emptyFleet(), fighter: 30, rammer: 10 };
}

/**
 * What a new game starts with besides the flagship: a handful of fighters and a fleet that can
 * feed itself (see DESIGN.md: Milestone 3, starting kit).
 */
export function startingFleet(): Fleet {
  return {
    ...emptyFleet(), fighter: 6, solarHarvester: 1, solarDepot: 1, chargingDock: 2, materialHarvester: 1, materialDepot: 1, refinery: 1,
  };
}

export function fleetCost(fleet: Fleet): number {
  let total = 0;
  for (const id of FLEET_CLASS_IDS) total += fleet[id] * SHIP_CLASSES[id].cost;
  return total;
}

/** Total ships, not counting the flagship. */
export function fleetShipCount(fleet: Fleet): number {
  let total = 0;
  for (const id of FLEET_CLASS_IDS) total += fleet[id];
  return total;
}

/** The most ships of `id` the fleet could hold, given what the other classes already cost. */
export function maxCount(fleet: Fleet, id: FleetClassId, cap = POINT_CAP): number {
  const othersCost = fleetCost(fleet) - fleet[id] * SHIP_CLASSES[id].cost;
  return Math.max(0, Math.floor((cap - othersCost) / SHIP_CLASSES[id].cost));
}

/** Returns a new fleet with `id` set to `count`, clamped to a whole number in [0, maxCount]. */
export function setShipCount(fleet: Fleet, id: FleetClassId, count: number, cap = POINT_CAP): Fleet {
  const n = Number.isFinite(count) ? Math.floor(count) : 0;
  const clamped = Math.min(Math.max(n, 0), maxCount(fleet, id, cap));
  return clamped === fleet[id] ? fleet : { ...fleet, [id]: clamped };
}

export function isValidFleet(fleet: Fleet, cap = POINT_CAP): boolean {
  return FLEET_CLASS_IDS.every((id) => Number.isInteger(fleet[id]) && fleet[id] >= 0) && fleetCost(fleet) <= cap;
}

/** Parses untrusted data (saved games, network) into a fleet, or null if it isn't a valid one. */
export function parseFleet(data: unknown, cap = POINT_CAP): Fleet | null {
  if (typeof data !== "object" || data === null) return null;
  const fleet = emptyFleet();
  for (const id of FLEET_CLASS_IDS) {
    const v = (data as Record<string, unknown>)[id];
    if (v === undefined) continue;
    if (typeof v !== "number") return null;
    fleet[id] = v;
  }
  return isValidFleet(fleet, cap) ? fleet : null;
}
