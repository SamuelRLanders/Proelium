import { useEffect, useState } from "react";
import { errorMessage, type GameView, getGame } from "./api";
import { factionName, MAP_SIZES } from "./gameSettings";
import { HexMap } from "./HexMap";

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
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <main className="game">
      {game && <HexMap across={MAP_SIZES.find((m) => m.id === game.mapSize)!.across} />}

      <button type="button" className="secondary menu-button" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
        {menuOpen ? "Close" : "Menu"}
      </button>
      {menuOpen && <Sidebar code={code} game={game} onExit={onExit} />}

      <div className="status" role="status">
        {game && <Status game={game} clockOffset={clockOffset} />}
        {error && <span className="problem">{error}</span>}
      </div>
    </main>
  );
}

function Status({ game, clockOffset }: { game: GameView; clockOffset: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (game.startsAt === null) {
    const missing = game.players - game.seats.length;
    return (
      <>
        <strong>Not started</strong>
        <span>Waiting for {missing} more {missing === 1 ? "player" : "players"}</span>
      </>
    );
  }
  const startsAt = Date.parse(game.startsAt);
  const seconds = Math.ceil((startsAt - now - clockOffset) / 1000);
  if (seconds <= 0) return <strong>Started</strong>;
  const at = new Date(startsAt).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <strong>Not started</strong>
      <span>Waiting for the time frame to start</span>
      <span>{at}, in {duration(seconds)}</span>
    </>
  );
}

/** The two largest units, e.g. "3h 12m". */
function duration(seconds: number): string {
  const units = [
    [Math.floor(seconds / 86400), "d"],
    [Math.floor(seconds / 3600) % 24, "h"],
    [Math.floor(seconds / 60) % 60, "m"],
    [seconds % 60, "s"],
  ] as const;
  const first = units.findIndex(([n]) => n > 0);
  return units.slice(first, first + 2).map(([n, unit]) => `${n}${unit}`).join(" ");
}

function Sidebar({ code, game, onExit }: { code: string; game: GameView | null; onExit: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(code).then(() => setCopied(true), () => {});

  return (
    <aside className="sidebar">
      <section>
        <h2>Game code</h2>
        <p className="code">{code}</p>
        {/* Browsers only allow copying on https pages and localhost. */}
        {navigator.clipboard && (
          <button type="button" className="secondary" onClick={copy}>{copied ? "Copied" : "Copy code"}</button>
        )}
        <p className="hint">Other players can join with this code from the title screen.</p>
      </section>
      {game && (
        <section>
          <h2>Players ({game.seats.length} of {game.players})</h2>
          <ol>
            {game.seats.map(({ seat, faction }) => (
              <li key={seat}>{factionName(faction)}{seat === game.yourSeat && " (you)"}</li>
            ))}
          </ol>
        </section>
      )}
      <button type="button" className="secondary" onClick={onExit}>Exit to title</button>
    </aside>
  );
}
