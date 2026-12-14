import { useCallback, useState } from "react";
import { BattleScreen } from "./BattleScreen";
import { FleetScreen } from "./FleetScreen";
import { HomeScreen } from "./HomeScreen";
import { MainMenu } from "./MainMenu";
import { useFleet } from "./useFleet";
import { useRoute } from "./useRoute";

export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  const { route, navigate } = useRoute();
  const { fleet, setCount, adjust, clear } = useFleet();
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const goHome = useCallback(() => navigate("home"), [navigate]);
  const goFleet = useCallback(() => navigate("fleet"), [navigate]);
  const goBattle = useCallback(() => navigate("battle"), [navigate]);

  if (route === "battle") return <BattleScreen fleet={fleet} onHome={goHome} />;

  return (
    <>
      {route === "fleet" ? (
        <FleetScreen fleet={fleet} onSetCount={setCount} onAdjust={adjust} onClear={clear} onBack={goHome} />
      ) : (
        <HomeScreen fleet={fleet} onFleet={goFleet} onBattle={goBattle} />
      )}
      <MainMenu open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} onClose={closeMenu} />
    </>
  );
}
