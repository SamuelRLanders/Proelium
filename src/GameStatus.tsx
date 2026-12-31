import { useEffect, useState } from "react";
import type { GameView } from "./api";

interface GameStatusProps {
  game: GameView;
  clockOffset: number;
  /** Also say how many players are still missing. */
  showMissing?: boolean;
}

/** Whether the game has started and, if not, what it's waiting for. */
export function GameStatus({ game, clockOffset, showMissing = false }: GameStatusProps) {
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
        {showMissing && <span>Waiting for {missing} more {missing === 1 ? "player" : "players"}</span>}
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
