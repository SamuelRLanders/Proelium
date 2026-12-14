import { useCallback, useEffect, useState } from "react";
import { defaultLayout, parseLayout, upgradeLayout, type BaseLayout } from "../base/baseLayout";

const STORAGE_KEY = "proelium.base.v1";

function load(): BaseLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    // upgradeLayout keeps the player's placements when new buildings have been added since.
    if (raw) return upgradeLayout(JSON.parse(raw)) ?? defaultLayout();
  } catch {
    // Corrupt or unavailable storage: fall through to the default.
  }
  return defaultLayout();
}

/** The player's base layout, saved in localStorage. Only legal layouts are ever stored. */
export function useBaseLayout() {
  const [layout, setLayoutState] = useState<BaseLayout>(load);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Storage full or blocked (private mode): the layout still works for this session.
    }
  }, [layout]);

  const setLayout = useCallback((next: BaseLayout) => {
    if (parseLayout(next)) setLayoutState(next);
  }, []);

  return { layout, setLayout };
}
