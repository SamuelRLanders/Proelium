import { useCallback, useState } from "react";
import type { GameView } from "./api";
import { GameScreen } from "./GameScreen";
import { DEFAULT_SETTINGS } from "./gameSettings";
import { JoinScreen } from "./JoinScreen";
import { NewGameScreen } from "./NewGameScreen";
import { TitleScreen } from "./TitleScreen";

type Screen =
  | { name: "title"; code: string }
  | { name: "new-game" }
  | { name: "join"; game: GameView }
  | { name: "game"; code: string };

/** The open game's code is kept in the URL (#ABC234), so a reload comes back to it. */
function initialScreen(): Screen {
  const code = location.hash.slice(1);
  return /^[A-Z0-9]{6}$/.test(code) ? { name: "game", code } : { name: "title", code: "" };
}

export function App() {
  const [screen, setScreen] = useState(initialScreen);
  // Kept here so the choices survive going back to the title screen.
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);

  const showTitle = useCallback((code = "") => {
    history.replaceState(null, "", location.pathname);
    setScreen({ name: "title", code });
  }, []);
  const enterGame = (code: string) => {
    history.replaceState(null, "", `#${code}`);
    setScreen({ name: "game", code });
  };
  const gameCode = screen.name === "game" ? screen.code : "";
  const notInGame = useCallback(() => showTitle(gameCode), [showTitle, gameCode]);

  switch (screen.name) {
    case "title":
      return (
        <TitleScreen
          initialCode={screen.code}
          onNewGame={() => setScreen({ name: "new-game" })}
          onChooseFaction={(game) => setScreen({ name: "join", game })}
          onEnterGame={enterGame}
        />
      );
    case "new-game":
      return <NewGameScreen settings={settings} onChange={setSettings} onBack={() => showTitle()} onEnterGame={enterGame} />;
    case "join":
      return <JoinScreen game={screen.game} onBack={() => showTitle(screen.game.code)} onEnterGame={enterGame} />;
    case "game":
      return <GameScreen code={screen.code} onNotInGame={notInGame} onExit={() => showTitle()} />;
  }
}
