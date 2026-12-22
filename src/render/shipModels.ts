import type { ShipClassId } from "../sim/shipClasses";

/**
 * Abstract shapes for each ship class, in world units, nose pointing up (-y).
 * Used by both the UI (as SVG) and the battle renderer. Visual only: the sim uses
 * ShipClass.radius for collisions.
 */
export type ShipModel =
  | { kind: "circles"; circles: readonly { x: number; y: number; r: number }[] }
  | { kind: "polygon"; points: readonly number[] };

export const SHIP_MODELS: Readonly<Record<ShipClassId, ShipModel>> = {
  // A broad arrowhead with swept wings and a notched tail: clearly bigger than anything else.
  flagship: { kind: "polygon", points: [0, -16, 5, -5, 14, 9, 5, 6, 0, 11, -5, 6, -14, 9, -5, -5] },
  fighter: { kind: "polygon", points: [0, -7, 5, 6, -5, 6] },
  // A heavy, wide-shouldered spearhead: all prow.
  rammer: { kind: "polygon", points: [0, -10, 8, -1, 4, 8, -4, 8, -8, -1] },
  // A slim body with broad flat panels either side.
  solarHarvester: { kind: "polygon", points: [0, -8, 3, -3, 12, -3, 12, 3, 3, 3, 0, 8, -3, 3, -12, 3, -12, -3, -3, -3] },
  // A blunt, boxy hull.
  solarDepot: { kind: "polygon", points: [-6, -12, 6, -12, 10, -8, 10, 8, 6, 12, -6, 12, -10, 8, -10, -8] },
  // A body with two forward claws.
  materialHarvester: { kind: "polygon", points: [0, -6, 6, -4, 10, -11, 9, 4, 0, 9, -9, 4, -10, -11, -6, -4] },
  // A plain hexagonal hold.
  materialDepot: { kind: "polygon", points: [0, -13, 11, -6.5, 11, 6.5, 0, 13, -11, 6.5, -11, -6.5] },
  // A big drum between two smaller ones.
  refinery: { kind: "circles", circles: [{ x: 0, y: 0, r: 8 }, { x: -10, y: 2, r: 4.5 }, { x: 10, y: 2, r: 4.5 }] },
  // A ring of arms around a hub: berths for ships to charge at.
  chargingDock: {
    kind: "circles",
    circles: [{ x: 0, y: 0, r: 7 }, { x: 0, y: -12, r: 4 }, { x: 10.4, y: 6, r: 4 }, { x: -10.4, y: 6, r: 4 }],
  },
};

/** Shape of a single ship on the battlefield (the same as its icon). */
export const UNIT_MODELS = SHIP_MODELS;

/** Axis-aligned bounds [minX, minY, maxX, maxY] of a model. */
export function modelBounds(model: ShipModel): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  if (model.kind === "circles") {
    for (const c of model.circles) {
      minX = Math.min(minX, c.x - c.r);
      minY = Math.min(minY, c.y - c.r);
      maxX = Math.max(maxX, c.x + c.r);
      maxY = Math.max(maxY, c.y + c.r);
    }
  } else {
    for (let i = 0; i < model.points.length; i += 2) {
      const x = model.points[i]!, y = model.points[i + 1]!;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return [minX, minY, maxX, maxY];
}
