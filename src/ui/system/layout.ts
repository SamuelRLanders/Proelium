import { modelBounds, SHIP_MODELS } from "../../render/shipModels";
import type { Fleet } from "../../sim/fleet";
import { SHIP_CLASSES, type ShipClassId } from "../../sim/shipClasses";

/**
 * Layout of the home star system, in SVG units with the star at the origin. Purely visual:
 * nothing here touches the sim. Angles are in degrees, clockwise (SVG's y axis points down).
 */

export type StructureId = "hq" | "shipyard" | "solar" | "batteries" | "storage" | "fleet";

export const STRUCTURE_NAMES: Readonly<Record<StructureId, string>> = {
  hq: "headquarters",
  shipyard: "construction facility",
  solar: "solar panels",
  batteries: "batteries",
  storage: "storage",
  fleet: "fleet",
};

/** Half the size of the square viewBox. Everything orbits inside this radius. */
export const VIEW_HALF = 470;

export const RADIUS = {
  star: 48,
  solar: 110,
  battery: 151,
  storage: 205,
  shipyard: 264,
  hq: 328,
  fleetInner: 398,
  fleetOuter: 446,
} as const;

/** Structures are drawn in small local units, then scaled up by these. */
export const STRUCTURE_SCALE = { solar: 1.3, battery: 1.45, storage: 1.4, shipyard: 1.4, hq: 1.25 } as const;

/**
 * Each ring is one rotating <g>. Speeds in degrees per second; negative turns counter-clockwise.
 * Fleet rings must turn clockwise, since ships are drawn nose-first in that direction.
 */
export const RINGS = [
  { name: "energy", speed: 2.6 },
  { name: "storage", speed: -1.8 },
  { name: "shipyard", speed: 1.4 },
  { name: "hq", speed: -0.9 },
  { name: "fleetInner", speed: 3.2 },
  { name: "fleetOuter", speed: 4.4 },
] as const;

export const RING = { energy: 0, storage: 1, shipyard: 2, hq: 3, fleetInner: 4, fleetOuter: 5 } as const;

export const SOLAR_WINGS = [0, 60, 120, 180, 240, 300];
/** Panel cells per wing, and the angle between neighbouring cells. */
export const SOLAR_CELLS = 5;
export const SOLAR_CELL_DEG = ((11 * STRUCTURE_SCALE.solar) / RADIUS.solar) * (180 / Math.PI);
export const STORAGE_ANGLES = [25, 145, 265];
export const SHIPYARD_ANGLE = 200;
export const HQ_ANGLE = 35;

/** Where a hover label attaches: a point on a ring, in that ring's rotating frame. */
export interface Anchor {
  ring: number;
  angle: number;
  r: number;
  /** Distance from the point to the edge of the thing, so the label clears it. */
  size: number;
  label: string;
}

export const STRUCTURE_ANCHORS: Readonly<Record<Exclude<StructureId, "fleet">, Anchor[]>> = {
  solar: SOLAR_WINGS.map((angle) => ({ ring: RING.energy, angle, r: RADIUS.solar, size: 11, label: STRUCTURE_NAMES.solar })),
  batteries: SOLAR_WINGS.map((angle) => ({ ring: RING.energy, angle, r: RADIUS.battery, size: 15, label: STRUCTURE_NAMES.batteries })),
  storage: STORAGE_ANGLES.map((angle) => ({ ring: RING.storage, angle, r: RADIUS.storage, size: 16, label: STRUCTURE_NAMES.storage })),
  shipyard: [{ ring: RING.shipyard, angle: SHIPYARD_ANGLE, r: RADIUS.shipyard, size: 32, label: STRUCTURE_NAMES.shipyard }],
  hq: [{ ring: RING.hq, angle: HQ_ANGLE, r: RADIUS.hq, size: 50, label: STRUCTURE_NAMES.hq }],
};

// ---------- Fleet ----------

/** Ships in orbit are drawn at this multiple of their battle size. */
export const ORBIT_SHIP_SCALE = 0.85;

const LANES: readonly { ring: number; r: number; classes: readonly ShipClassId[]; phase: number }[] = [
  { ring: RING.fleetInner, r: RADIUS.fleetInner, classes: ["frigate", "missileBoat", "heavyFighter"], phase: 70 },
  { ring: RING.fleetOuter, r: RADIUS.fleetOuter, classes: ["fighter", "interceptor", "drone"], phase: 250 },
];

export interface OrbitShip {
  classId: ShipClassId;
  ring: number;
  angle: number;
  r: number;
}

/** "20 Fighters", "1 Frigate", "30 Drones" (a purchase of drones is a bundle of three). */
export function shipCountLabel(id: ShipClassId, purchases: number): string {
  const { name, groupSize } = SHIP_CLASSES[id];
  const n = purchases * groupSize;
  return `${n} ${n === 1 || name.endsWith("s") ? name : `${name}s`}`;
}

/** Small deterministic jitter in [-0.5, 0.5), so formations look loose but don't shuffle between renders. */
function jitter(n: number): number {
  return (Math.imul(n + 1, 2654435761) >>> 0) / 2 ** 32 - 0.5;
}

/**
 * Places every ship of the fleet into squadrons that fly along two orbit lanes: heavy hulls on the
 * inner lane, light ones on the outer. Each class flies as one staggered formation, and the
 * formations of a lane are spread evenly around it.
 */
export function layoutFleet(fleet: Fleet): { ships: OrbitShip[]; anchors: Anchor[] } {
  const ships: OrbitShip[] = [];
  const anchors: Anchor[] = [];

  for (const lane of LANES) {
    const squads = lane.classes
      .filter((id) => fleet[id] > 0)
      .map((id) => {
        const [minX, minY, maxX, maxY] = modelBounds(SHIP_MODELS[id]);
        const length = (maxY - minY) * ORBIT_SHIP_SCALE;
        const width = (maxX - minX) * ORBIT_SHIP_SCALE;
        const n = fleet[id];
        const rows = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(n / 6))));
        const spacing = Math.max(length * 1.55, 11);
        const rowGap = Math.max(width * 1.7, 10);
        const cols = Math.ceil(n / rows);
        return { id, n, rows, spacing, rowGap, arc: cols * spacing, size: Math.max(length, width) / 2 };
      });
    if (squads.length === 0) continue;

    const circumference = 2 * Math.PI * lane.r;
    const total = squads.reduce((s, q) => s + q.arc, 0);
    const squeeze = Math.min(1, (circumference * 0.82) / total);
    const gap = (circumference - total * squeeze) / squads.length;
    const toDeg = 180 / Math.PI / lane.r;
    let cursor = lane.phase / toDeg;

    for (const q of squads) {
      const label = `fleet · ${shipCountLabel(q.id, q.n)}`;
      for (let k = 0; k < q.n; k++) {
        const row = k % q.rows;
        const col = Math.floor(k / q.rows);
        // Later columns trail behind, so the formation leads with its first ship.
        const along = cursor + q.arc * squeeze - (col + (row % 2) * 0.5 + 0.5) * q.spacing * squeeze;
        const radial = (row - (q.rows - 1) / 2) * q.rowGap + jitter(k * 3 + lane.ring) * 4;
        const ship = { classId: q.id, ring: lane.ring, angle: along * toDeg + jitter(k * 7) * 0.6, r: lane.r + radial };
        ships.push(ship);
        anchors.push({ ring: ship.ring, angle: ship.angle, r: ship.r, size: q.size + 4, label });
      }
      cursor += q.arc * squeeze + gap;
    }
  }

  return { ships, anchors };
}
