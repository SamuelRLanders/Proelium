import { useCallback, useEffect, useState } from "react";

export type Route = "home" | "fleet" | "battle";

const ROUTES: readonly Route[] = ["fleet", "battle"];

function readRoute(): Route {
  return ROUTES.find((r) => window.location.hash === `#/${r}`) ?? "home";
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
