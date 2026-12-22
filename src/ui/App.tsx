import { useCallback, useState } from "react";
import { defaultFleet } from "../sim/fleet";
import { BattleScreen } from "./BattleScreen";
import { MainMenu } from "./MainMenu";

/** The game: a world on the hex map, flown from the flagship, with the menu in the corner. */
export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  /** Bumped to start a new game (a new world from a new seed). */
  const [game, setGame] = useState(0);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const newGame = useCallback(() => {
    setMenuOpen(false);
    setGame((g) => g + 1);
  }, []);

  return (
    <>
      <BattleScreen key={game} fleet={defaultFleet()} />
      <MainMenu open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} onClose={closeMenu} onNewGame={newGame} />
    </>
  );
}
