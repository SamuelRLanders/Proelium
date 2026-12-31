import { useState } from "react";
import { createGame, errorMessage } from "./api";
import { Choice, FactionPicker } from "./Choices";
import {
  FACTIONS, factionPool, type GameSettings, MAP_SIZES, MAX_PLAYERS, MIN_PLAYERS, settingsProblem, TIME_FRAMES,
} from "./gameSettings";
import { mapHexes } from "./hexes";

interface NewGameScreenProps {
  settings: GameSettings;
  onChange: (settings: GameSettings) => void;
  onBack: () => void;
  onEnterGame: (code: string) => void;
}

export function NewGameScreen({ settings, onChange, onBack, onEnterGame }: NewGameScreenProps) {
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { players, chosenPool } = settings;
  const problem = settingsProblem(settings);
  const pool = factionPool(settings);

  const set = (change: Partial<GameSettings>) => onChange({ ...settings, ...change });
  const togglePool = (id: string) =>
    set({ chosenPool: chosenPool.includes(id) ? chosenPool.filter((f) => f !== id) : [...chosenPool, id] });

  const generate = async () => {
    setGenerating(true);
    setError(null);
    try {
      onEnterGame(await createGame(settings));
    } catch (e) {
      setError(errorMessage(e));
      setGenerating(false);
    }
  };

  return (
    <main className="page">
      <h1>New Game</h1>

      <fieldset>
        <legend>Players</legend>
        <div className="stepper">
          <button type="button" aria-label="Fewer players" disabled={players <= MIN_PLAYERS} onClick={() => set({ players: players - 1 })}>−</button>
          <output>{players}</output>
          <button type="button" aria-label="More players" disabled={players >= MAX_PLAYERS} onClick={() => set({ players: players + 1 })}>+</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Map size</legend>
        <div className="choices five">
          {MAP_SIZES.map(({ id, name, across }) => (
            <Choice key={id} group="map-size" checked={settings.mapSize === id} onSelect={() => set({ mapSize: id })}>
              {name}
              <small>{across} across</small>
              <small>{mapHexes(across).length} hexes</small>
            </Choice>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Time for each round</legend>
        <div className="choices seven">
          {TIME_FRAMES.map(({ minutes, name }) => (
            <Choice key={minutes} group="time-frame" checked={settings.timeFrameMinutes === minutes} onSelect={() => set({ timeFrameMinutes: minutes })}>
              {name}
            </Choice>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Start</legend>
        <div className="choices two">
          <Choice group="start" checked={settings.startRule === "now"} onSelect={() => set({ startRule: "now" })}>
            Now
            <small>As soon as every player has joined</small>
          </Choice>
          <Choice group="start" checked={settings.startRule === "next"} onSelect={() => set({ startRule: "next" })}>
            Next time frame
            <small>At {TIME_FRAMES.find((t) => t.minutes === settings.timeFrameMinutes)!.next} after every player has joined</small>
          </Choice>
        </div>
      </fieldset>

      <fieldset>
        <legend>Factions</legend>
        <div className="choices two">
          <Choice group="faction-mode" checked={settings.factionMode === "random"} onSelect={() => set({ factionMode: "random" })}>
            Random
            <small>Each player is dealt one</small>
          </Choice>
          <Choice group="faction-mode" checked={settings.factionMode === "selected"} onSelect={() => set({ factionMode: "selected" })}>
            Selected
            <small>Each player picks their own</small>
          </Choice>
        </div>
      </fieldset>

      <fieldset>
        <legend>Can players share a faction?</legend>
        <div className="choices two">
          <Choice group="share" checked={!settings.shareFactions} onSelect={() => set({ shareFactions: false })}>
            No
            <small>Every player has a different one</small>
          </Choice>
          <Choice group="share" checked={settings.shareFactions} onSelect={() => set({ shareFactions: true })}>
            Yes
            <small>Several players can have the same one</small>
          </Choice>
        </div>
      </fieldset>

      <fieldset>
        <legend>Faction pool</legend>
        <div className="choices two">
          <Choice group="pool-mode" checked={settings.poolMode === "all"} onSelect={() => set({ poolMode: "all" })}>
            All factions
          </Choice>
          <Choice group="pool-mode" checked={settings.poolMode === "chosen"} onSelect={() => set({ poolMode: "chosen" })}>
            Choose the pool
          </Choice>
        </div>
      </fieldset>

      {settings.poolMode === "chosen" && (
        <fieldset>
          <legend>Factions in the pool ({pool.length} of {FACTIONS.length})</legend>
          <div className="choices factions">
            {FACTIONS.map(({ id, name }) => (
              <Choice key={id} type="checkbox" group="pool" checked={chosenPool.includes(id)} onSelect={() => togglePool(id)}>
                {name}
              </Choice>
            ))}
          </div>
        </fieldset>
      )}

      {settings.factionMode === "selected" && pool.length > 0 && (
        <FactionPicker factions={pool} selected={settings.faction} onSelect={(faction) => set({ faction })} />
      )}

      <p className="problem" role="status">{problem ?? error}</p>
      <div className="actions">
        <button type="button" className="secondary" onClick={onBack}>Back</button>
        <button type="button" className="primary" disabled={problem !== null || generating} onClick={generate}>Generate Game</button>
      </div>
    </main>
  );
}
