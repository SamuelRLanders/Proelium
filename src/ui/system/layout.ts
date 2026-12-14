import { footprintCells, type Building, type BuildingType } from "../../base/baseLayout";
import { modelBounds, SHIP_MODELS } from "../../render/shipModels";
import type { Fleet } from "../../sim/fleet";
import { SHIP_CLASSES, type ShipClassId } from "../../sim/shipClasses";

/**
 * Layout of the home star system, in SVG units with the star at the origin. Purely visual:
 * nothing here touches the sim. Angles are in degrees, clockwise (SVG's y axis points down).
 */

export type StructureId = BuildingType | "fleet";

export const STRUCTURE_NAMES: Readonly<Record<StructureId, string>> = {
  hq: "headquarters",
  shipyard: "construction facility",
  lab: "behavior lab",
  solar: "solar panels",
  batteries: "batteries",
  storage: "storage",
  fleet: "fleet",
};

/** Half the size of the square viewBox. Everything orbits inside this radius. */
export const VIEW_HALF = 440;

export const RADIUS = {
  star: 48,
  fleetInner: 364,
  fleetOuter: 410,
} as const;

/**
 * Each ring is one rotating <g>. The whole base turns as one rigid piece so buildings stay
 * on the grid; the fleet lanes turn on their own. Degrees per second, clockwise.
 */
export const RINGS = [
  { name: "base", speed: 1.5 },
  { name: "fleetInner", speed: 3.2 },
  { name: "fleetOuter", speed: 4.4 },
] as const;

export const RING = { base: 0, fleetInner: 1, fleetOuter: 2 } as const;

// ---------- Base grid geometry ----------

/** Hex size: center to corner. Pointy-top hexes, so the inradius is HEX_SIZE × √3 / 2. */
export const HEX_SIZE = 17;
const SQRT3 = Math.sqrt(3);

/** Center of hex (q, r) in the base's rotating frame. */
export function hexCenter(q: number, r: number): { x: number; y: number } {
  return { x: HEX_SIZE * SQRT3 * (q + r / 2), y: HEX_SIZE * 1.5 * r };
}

/** Fractional axial coordinates of a point in the base's rotating frame. */
export function pointToHex(x: number, y: number): { q: number; r: number } {
  return { q: ((SQRT3 / 3) * x - y / 3) / HEX_SIZE, r: ((2 / 3) * y) / HEX_SIZE };
}

/** Nearest whole hex to fractional axial coordinates (cube rounding). */
export function roundHex(q: number, r: number): [number, number] {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq, rr];
}

/** Corners of a hex centered at (cx, cy), clockwise from the upper right. Corner i to i+1 faces HEX_DIRS[i]. */
export function hexCorners(cx: number, cy: number, size = HEX_SIZE): [number, number][] {
  return Array.from({ length: 6 }, (_, i) => {
    const a = ((60 * i - 30) * Math.PI) / 180;
    return [cx + size * Math.cos(a), cy + size * Math.sin(a)];
  });
}

/** Where a hover label attaches: a point on a ring, in that ring's rotating frame. */
export interface Anchor {
  ring: number;
  angle: number;
  r: number;
  /** Distance from the point to the edge of the thing, so the label clears it. */
  size: number;
  label: string;
}

export function buildingAnchor(b: Building): Anchor {
  const cells = footprintCells(b.type, b.q, b.r).map(([q, r]) => hexCenter(q, r));
  const cx = cells.reduce((t, c) => t + c.x, 0) / cells.length;
  const cy = cells.reduce((t, c) => t + c.y, 0) / cells.length;
  const reach = Math.max(...cells.map((c) => Math.hypot(c.x - cx, c.y - cy))) + HEX_SIZE;
  return { ring: RING.base, angle: (Math.atan2(cy, cx) * 180) / Math.PI, r: Math.hypot(cx, cy), size: reach, label: STRUCTURE_NAMES[b.type] };
}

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
