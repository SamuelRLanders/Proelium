import { useCallback, useEffect, useState } from "react";
import { defaultFleet, emptyFleet, parseFleet, setShipCount, type Fleet } from "../sim/fleet";
import type { FleetClassId } from "../sim/shipClasses";

/** v2: the Milestone 1 roster (fighters and rammers); older saves are left behind. */
const STORAGE_KEY = "proelium.fleet.v2";

function load(): Fleet {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return parseFleet(JSON.parse(raw)) ?? defaultFleet();
  } catch {
    // Corrupt or unavailable storage: fall through to the default.
  }
  return defaultFleet();
}

/** The player's fleet, saved in localStorage. All changes are clamped to the point cap. */
export function useFleet() {
  const [fleet, setFleet] = useState<Fleet>(load);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fleet));
    } catch {
      // Storage full or blocked (private mode): the fleet still works for this session.
    }
  }, [fleet]);

  const setCount = useCallback((id: FleetClassId, count: number) => setFleet((f) => setShipCount(f, id, count)), []);
  const adjust = useCallback((id: FleetClassId, delta: number) => setFleet((f) => setShipCount(f, id, f[id] + delta)), []);
  const clear = useCallback(() => setFleet(emptyFleet()), []);

  return { fleet, setCount, adjust, clear };
}
