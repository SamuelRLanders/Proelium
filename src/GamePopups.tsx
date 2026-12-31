import { useState } from "react";
import { errorMessage, type GameView, switchFaction, takenFactions } from "./api";
import { FactionPicker } from "./Choices";
import { FACTIONS, factionName, MAP_SIZES, TIME_FRAMES } from "./gameSettings";
import { GameStatus } from "./GameStatus";
import { IconButton } from "./Icons";
import { Popup } from "./Popup";

/** The game's code and status, the options its host chose, and who has joined. */
export function GameInfoPopup({ game, clockOffset, onClose }: { game: GameView; clockOffset: number; onClose: () => void }) {
  const size = MAP_SIZES.find((m) => m.id === game.mapSize)!;
  const timeFrame = TIME_FRAMES.find((t) => t.minutes === game.timeFrameMinutes)!;
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(game.code).then(() => setCopied(true), () => {});
  const wholePool = FACTIONS.every((f) => game.factionPool.includes(f.id));
  return (
    <Popup title="Game info" onClose={onClose}>
      <dl className="info">
        <dt>Game code</dt>
        <dd className="code">
          {game.code}
          {/* Browsers only allow copying on https pages and localhost. */}
          {navigator.clipboard && (
            <IconButton icon={copied ? "check" : "copy"} label={copied ? "Copied" : "Copy game code"} onClick={copy} />
          )}
        </dd>
        <dt>Status</dt>
        <dd className="status-text"><GameStatus game={game} clockOffset={clockOffset} showMissing /></dd>
        <dt>Map size</dt>
        <dd>{size.name}, {size.across} hexes across</dd>
        <dt>Time for each round</dt>
        <dd>{timeFrame.name}</dd>
        <dt>Start</dt>
        <dd>{game.startRule === "now" ? "As soon as every player has joined" : `At ${timeFrame.next} after every player has joined`}</dd>
        <dt>Factions</dt>
        <dd>{game.factionMode === "random" ? "Random" : "Selected"}</dd>
        <dt>Shared factions</dt>
        <dd>{game.shareFactions ? "Yes" : "No"}</dd>
        <dt>Faction pool</dt>
        <dd>{wholePool ? "All factions" : game.factionPool.map(factionName).join(", ")}</dd>
        <dt>Players ({game.seats.length} of {game.players})</dt>
        <dd>
          <ul>
            {game.seats.map(({ seat, faction }) => (
              <li key={seat}>{factionName(faction)}{seat === game.yourSeat && " (you)"}</li>
            ))}
          </ul>
        </dd>
      </dl>
    </Popup>
  );
}

/** Whether there is a faction this player could change to. */
export function canSwitchFaction(game: GameView, clockOffset: number): boolean {
  const started = game.startsAt !== null && Date.parse(game.startsAt) <= Date.now() + clockOffset;
  const own = game.seats.find((s) => s.seat === game.yourSeat)?.faction;
  const taken = takenFactions(game);
  return game.factionMode === "selected" && !started && game.factionPool.some((f) => f !== own && !taken.includes(f));
}

interface SwitchFactionPopupProps {
  game: GameView;
  onSwitched: (game: GameView) => void;
  onClose: () => void;
}

export function SwitchFactionPopup({ game, onSwitched, onClose }: SwitchFactionPopupProps) {
  const own = game.seats.find((s) => s.seat === game.yourSeat)!.faction;
  const taken = takenFactions(game);
  const [faction, setFaction] = useState(own);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setSwitching(true);
    setError(null);
    try {
      onSwitched(await switchFaction(game.code, faction));
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setSwitching(false);
    }
  };

  return (
    <Popup title="Switch faction" onClose={onClose}>
      <FactionPicker factions={game.factionPool} taken={taken} selected={faction} onSelect={setFaction} />
      <div className="actions">
        <p className="problem" role="status">{error}</p>
        <button type="button" className="primary" disabled={faction === own || taken.includes(faction) || switching} onClick={confirm}>Switch</button>
      </div>
    </Popup>
  );
}
