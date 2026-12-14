import { emptyFleet, POINT_CAP, type Fleet } from "./fleet";
import type { Rng } from "./rng";
import { SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClassId } from "./shipClasses";

/** A random fleet that spends the point cap down to less than the cheapest ship. */
export function randomFleet(rng: Rng, cap = POINT_CAP): Fleet {
  const fleet = emptyFleet();
  let left = cap;
  for (;;) {
    const options = SHIP_CLASS_IDS.filter((id) => SHIP_CLASSES[id].cost <= left);
    if (options.length === 0) return fleet;
    const id = options[rng.int(options.length)]!;
    fleet[id]++;
    left -= SHIP_CLASSES[id].cost;
  }
}

export interface Placement {
  classId: ShipClassId;
  x: number;
  y: number;
}

/** Scatters a fleet over the map in a few random clusters. */
export function randomDeployment(rng: Rng, fleet: Fleet, width: number, height: number): Placement[] {
  const spread = Math.min(160, width / 8, height / 8);
  const margin = spread * 1.5;
  const clusters = Array.from({ length: 3 + rng.int(4) }, () => ({
    x: rng.range(margin, width - margin),
    y: rng.range(margin, height - margin),
  }));
  const placements: Placement[] = [];
  for (const classId of SHIP_CLASS_IDS) {
    for (let n = 0; n < fleet[classId]; n++) {
      const c = clusters[rng.int(clusters.length)]!;
      // Sum of two uniforms: denser toward the cluster center.
      const x = c.x + (rng.next() + rng.next() - 1) * spread;
      const y = c.y + (rng.next() + rng.next() - 1) * spread;
      placements.push({ classId, x: Math.min(Math.max(x, 0), width), y: Math.min(Math.max(y, 0), height) });
    }
  }
  return placements;
}
