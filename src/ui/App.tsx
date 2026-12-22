import { useCallback, useMemo, useRef, useState } from "react";
import { exportSave, IndexedDbSaveStore } from "../persist/saveStore";
import { TICK_RATE } from "../sim/constants";
import { startingFleet } from "../sim/fleet";
import type { WorldSave } from "../sim/world";
import { BattleScreen, type GameControl } from "./BattleScreen";
import { MainMenu } from "./MainMenu";

/** Game time as "h:mm:ss" or "m:ss", from a tick. */
function gameTime(tick: number): string {
  const s = Math.floor(tick / TICK_RATE);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

/** The game: a world on the hex map, flown from the flagship, with the menu in the corner. */
export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  /** Bumped to start a game: a new world from a new seed, or a saved one carried on. */
  const [game, setGame] = useState<{ n: number; save?: WorldSave }>({ n: 0 });
  const control = useRef<GameControl | null>(null);
  const store = useMemo(() => new IndexedDbSaveStore(), []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const newGame = useCallback(() => {
    setMenuOpen(false);
    setGame((g) => ({ n: g.n + 1 }));
  }, []);
  const loadGame = useCallback((save: WorldSave) => {
    setMenuOpen(false);
    setGame((g) => ({ n: g.n + 1, save }));
  }, []);

  const saveGame = useCallback(async (): Promise<string[]> => {
    const save = await control.current?.save();
    if (!save) return ["// no game running"];
    const meta = await store.write(`phase ${save.phase} · ${gameTime(save.tick)}`, save);
    return [`// saved "${meta.name}"`];
  }, [store]);

  const exportGame = useCallback(async (): Promise<string[]> => {
    const save = await control.current?.save();
    if (!save) return ["// no game running"];
    const name = `proelium-phase${save.phase}-${gameTime(save.tick).replace(/:/g, "-")}.json`;
    exportSave(save, name);
    return [`// downloaded ${name}`];
  }, []);

  return (
    <>
      <BattleScreen key={game.n} fleet={startingFleet()} save={game.save} controlRef={control} />
      <MainMenu
        open={menuOpen}
        onToggle={() => setMenuOpen((o) => !o)}
        onClose={closeMenu}
        onNewGame={newGame}
        onSave={saveGame}
        onExport={exportGame}
        onLoad={loadGame}
        store={store}
      />
    </>
  );
}
