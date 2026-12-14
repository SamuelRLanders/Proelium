import { useCallback, useEffect, useState } from "react";
import { BattleScreen } from "./BattleScreen";
import { FleetScreen } from "./FleetScreen";
import { HomeScreen } from "./HomeScreen";
import { MainMenu } from "./MainMenu";
import { useBaseLayout } from "./useBaseLayout";
import { useFleet } from "./useFleet";
import { useRoute } from "./useRoute";

export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  const { route, navigate } = useRoute();
  const { fleet, setCount, adjust, clear } = useFleet();
  const { layout, setLayout } = useBaseLayout();
  const [editingLayout, setEditingLayout] = useState(false);
  const endEdit = useCallback(() => setEditingLayout(false), []);
  const startEdit = useCallback(() => {
    setMenuOpen(false);
    navigate("home");
    setEditingLayout(true);
  }, [navigate]);
  // Leaving the home page ends edit mode (unsaved changes are dropped).
  useEffect(() => {
    if (route !== "home") setEditingLayout(false);
  }, [route]);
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
        <HomeScreen
          fleet={fleet}
          layout={layout}
          onLayoutChange={setLayout}
          editing={editingLayout && route === "home"}
          onEditDone={endEdit}
          onFleet={goFleet}
          onBattle={goBattle}
        />
      )}
      {!(editingLayout && route === "home") && (
        <MainMenu open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} onClose={closeMenu} onEditLayout={startEdit} />
      )}
    </>
  );
}
