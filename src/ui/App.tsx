import { useCallback, useState } from "react";
import { FleetScreen } from "./FleetScreen";
import { HomeScreen } from "./HomeScreen";
import { SideMenu } from "./SideMenu";
import { useFleet } from "./useFleet";
import { useRoute } from "./useRoute";

export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  const { route, navigate } = useRoute();
  const { fleet, setCount, adjust, clear } = useFleet();
  const closeMenu = useCallback(() => setMenuOpen(false), []);

  return (
    <>
      {route === "fleet" ? (
        <FleetScreen fleet={fleet} onSetCount={setCount} onAdjust={adjust} onClear={clear} onBack={() => navigate("home")} />
      ) : (
        <HomeScreen onFleet={() => navigate("fleet")} />
      )}
      <SideMenu open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} onClose={closeMenu} />
    </>
  );
}
