import { useCallback, useEffect, useState } from "react";

export type Route = "home" | "fleet";

function readRoute(): Route {
  return window.location.hash === "#/fleet" ? "fleet" : "home";
}

/** Tiny hash router, so the browser back button and reloads keep the current screen. */
export function useRoute() {
  const [route, setRoute] = useState<Route>(readRoute);

  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  const navigate = useCallback((to: Route) => {
    window.location.hash = to === "home" ? "" : `#/${to}`;
  }, []);

  return { route, navigate };
}
