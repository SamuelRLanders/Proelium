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
  // Three small circles: one drone bundle, laid out as the sim places them (DRONE_OFFSETS in battle.ts).
  drone: {
    kind: "circles",
    circles: [
      { x: 0, y: -4.5, r: 2 },
      { x: -4, y: 2.5, r: 2 },
      { x: 4, y: 2.5, r: 2 },
    ],
  },
  // Slim notched dart.
  interceptor: { kind: "polygon", points: [0, -7, 3.5, 5, 0, 2.5, -3.5, 5] },
  fighter: { kind: "polygon", points: [0, -7, 5, 6, -5, 6] },
  heavyFighter: { kind: "polygon", points: [0, -10, 7.5, 9, -7.5, 9] },
  // Pointed pentagon.
  missileBoat: { kind: "polygon", points: [0, -9, 6.5, -2, 6.5, 8, -6.5, 8, -6.5, -2] },
  // Long diamond.
  frigate: { kind: "polygon", points: [0, -16, 7, 0, 0, 13, -7, 0] },
};

/**
 * Shape of a single ship on the battlefield. Same as the icon, except drones: they are bought
 * and placed as a bundle of three, but each one flies on its own as a single circle.
 */
export const UNIT_MODELS: Readonly<Record<ShipClassId, ShipModel>> = {
  ...SHIP_MODELS,
  drone: { kind: "circles", circles: [{ x: 0, y: 0, r: 2 }] },
};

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
