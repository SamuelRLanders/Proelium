import { emptyFleet, POINT_CAP, type Fleet } from "./fleet";
import type { Rng } from "./rng";
import { FLEET_CLASS_IDS, SHIP_CLASSES } from "./shipClasses";

/** A random fleet that spends the point cap down to less than the cheapest ship. */
export function randomFleet(rng: Rng, cap = POINT_CAP): Fleet {
  const fleet = emptyFleet();
  let left = cap;
  for (;;) {
    const options = FLEET_CLASS_IDS.filter((id) => SHIP_CLASSES[id].cost <= left);
    if (options.length === 0) return fleet;
    const id = options[rng.int(options.length)]!;
    fleet[id]++;
    left -= SHIP_CLASSES[id].cost;
  }
}
