import { useEffect, useState } from "react";
import { errorMessage, type GameView, getGame } from "./api";
import { canSwitchFaction, GameInfoPopup, SwitchFactionPopup } from "./GamePopups";
import { MAP_SIZES } from "./gameSettings";
import { GameStatus } from "./GameStatus";
import { HexMap } from "./HexMap";
import { IconButton } from "./Icons";

const POLL_MS = 3000;

interface GameScreenProps {
  code: string;
  /** The game is gone, or this browser isn't one of its players. */
  onNotInGame: () => void;
  onExit: () => void;
}

export function GameScreen({ code, onNotInGame, onExit }: GameScreenProps) {
  const [game, setGame] = useState<GameView | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** How far the server's clock is ahead of this one, in ms. */
  const [clockOffset, setClockOffset] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chosenPopup, setPopup] = useState<"info" | "switch" | null>(null);
  const canSwitch = game !== null && canSwitchFaction(game, clockOffset);
  // Switching can become impossible while its popup is open.
  const popup = chosenPopup === "switch" && !canSwitch ? null : chosenPopup;

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const latest = await getGame(code);
        if (stopped) return;
        if (latest === null || latest.yourSeat === null) return onNotInGame();
        setGame(latest);
        setClockOffset(Date.parse(latest.now) - Date.now());
        setError(null);
      } catch (e) {
        if (stopped) return;
        setError(errorMessage(e));
      }
      timer = window.setTimeout(poll, POLL_MS);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [code, onNotInGame]);

  useEffect(() => {
    if (popup) return; // Escape closes the popup first
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [popup]);

  return (
    <main className="game">
      {game && <HexMap across={MAP_SIZES.find((m) => m.id === game.mapSize)!.across} keysActive={popup === null} />}

      <IconButton
        icon={menuOpen ? "close" : "menu"}
        label={menuOpen ? "Close menu" : "Menu"}
        className="menu-button"
        expanded={menuOpen}
        onClick={() => setMenuOpen(!menuOpen)}
      />
      {menuOpen && (
        <Sidebar
          onInfo={game && (() => setPopup("info"))}
          onSwitchFaction={canSwitch ? () => setPopup("switch") : null}
          onExit={onExit}
        />
      )}

      {game && popup === "info" && <GameInfoPopup game={game} clockOffset={clockOffset} onClose={() => setPopup(null)} />}
      {game && popup === "switch" && (
        <SwitchFactionPopup game={game} onSwitched={setGame} onClose={() => setPopup(null)} />
      )}

      <div className="status" role="status">
        {game && <GameStatus game={game} clockOffset={clockOffset} />}
        {error && <span className="problem">{error}</span>}
      </div>
    </main>
  );
}

interface SidebarProps {
  /** Null while the game is loading. */
  onInfo: (() => void) | null;
  /** Null when there is no faction to switch to. */
  onSwitchFaction: (() => void) | null;
  onExit: () => void;
}

function Sidebar({ onInfo, onSwitchFaction, onExit }: SidebarProps) {
  return (
    <aside className="sidebar">
      {onInfo && <IconButton icon="info" label="Game info" onClick={onInfo} />}
      {onSwitchFaction && <IconButton icon="swap" label="Switch faction" onClick={onSwitchFaction} />}
      <IconButton icon="exit" label="Exit to title" onClick={onExit} />
    </aside>
  );
}
