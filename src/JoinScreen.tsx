import { useState } from "react";
import { errorMessage, type GameView, getGame, joinGame } from "./api";
import { FactionPicker } from "./Choices";

interface JoinScreenProps {
  game: GameView;
  onBack: () => void;
  onEnterGame: (code: string) => void;
}

/** Choosing a faction before joining a game whose factions are selected. */
export function JoinScreen({ game: initialGame, onBack, onEnterGame }: JoinScreenProps) {
  const [game, setGame] = useState(initialGame);
  const [faction, setFaction] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taken = game.shareFactions ? [] : game.seats.map((s) => s.faction);

  const join = async () => {
    setJoining(true);
    setError(null);
    try {
      return onEnterGame(await joinGame(game.code, faction));
    } catch (e) {
      setError(errorMessage(e));
    }
    // Someone may have taken the faction in the meantime: show what's left.
    const latest = await getGame(game.code).catch(() => null);
    if (latest) {
      setGame(latest);
      if (!latest.shareFactions && latest.seats.some((s) => s.faction === faction)) setFaction(null);
    }
    setJoining(false);
  };

  return (
    <main className="page">
      <h1>Join game {game.code}</h1>
      <FactionPicker factions={game.factionPool} taken={taken} selected={faction} onSelect={setFaction} />
      <p className="problem" role="status">{error}</p>
      <div className="actions">
        <button type="button" className="secondary" onClick={onBack}>Back</button>
        <button type="button" className="primary" disabled={faction === null || joining} onClick={join}>Join Game</button>
      </div>
    </main>
  );
}
