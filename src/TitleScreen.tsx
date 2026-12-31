import { type FormEvent, useState } from "react";
import { errorMessage, type GameView, getGame, joinGame } from "./api";

interface TitleScreenProps {
  initialCode: string;
  onNewGame: () => void;
  onChooseFaction: (game: GameView) => void;
  onEnterGame: (code: string) => void;
}

export function TitleScreen({ initialCode, onNewGame, onChooseFaction, onEnterGame }: TitleScreenProps) {
  const [code, setCode] = useState(initialCode);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = async (event: FormEvent) => {
    event.preventDefault();
    setJoining(true);
    setError(null);
    try {
      const game = await getGame(code);
      if (!game) setError("There is no game with that code.");
      else if (game.yourSeat !== null) return onEnterGame(code); // already in it: go back to it
      else if (game.seats.length >= game.players) setError("This game is full.");
      else if (game.factionMode === "selected") return onChooseFaction(game);
      else return onEnterGame(await joinGame(code, null));
    } catch (e) {
      setError(errorMessage(e));
    }
    setJoining(false);
  };

  return (
    <main className="title-screen">
      <h1>Proelium</h1>
      <div className="title-actions">
        <form className="join" onSubmit={join}>
          <input
            aria-label="Game code"
            placeholder="Game code"
            autoComplete="off"
            spellCheck={false}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
          />
          <button type="submit" className="secondary" disabled={joining}>Join Game</button>
        </form>
        <button type="button" className="primary" onClick={onNewGame}>New Game</button>
        <p className="problem" role="status">{error}</p>
      </div>
    </main>
  );
}
