import { useCallback, useEffect, useRef, useState } from "react";
import { importSave, type SaveMeta, type SaveStore } from "../persist/saveStore";
import { SAVE_VERSION } from "../sim/save";
import type { WorldSave } from "../sim/world";
import { Comment, TerminalDialog } from "./TerminalDialog";

type Props = {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  /** Starts a new game: a new world from a new seed. */
  onNewGame: () => void;
  /** Saves the running game in the store; resolves to lines to print. */
  onSave: () => Promise<string[]>;
  /** Downloads the running game as a file; resolves to lines to print. */
  onExport: () => Promise<string[]>;
  /** Carries on a saved game. */
  onLoad: (save: WorldSave) => void;
  store: SaveStore;
};

type MenuDialog = "account" | "settings" | "help" | "saves";

/**
 * Menu button in the top-left corner. The menu itself is a terminal dialog like every other,
 * anchored under the button; its sub-dialogs stack on top of it.
 */
export function MainMenu({ open, onToggle, onClose, onNewGame, onSave, onExport, onLoad, store }: Props) {
  const [dialog, setDialog] = useState<MenuDialog | null>(null);
  const closeDialog = () => setDialog(null);

  return (
    <>
      <button type="button" className="menu-button" aria-label="Open menu" aria-expanded={open} onClick={onToggle}>
        <span />
        <span />
        <span />
      </button>

      {open && (
        <TerminalDialog
          title="proelium menu"
          placement="corner"
          onClose={onClose}
          actions={[
            { name: "new_game", run: () => void onNewGame() },
            { name: "save_game", run: onSave },
            { name: "load_game", run: () => setDialog("saves") },
            { name: "sign_in", run: () => setDialog("account") },
            { name: "settings", run: () => setDialog("settings") },
            { name: "help", run: () => setDialog("help") },
          ]}
        >
          {/* Placeholder identity until sign-in exists. */}
          <p className="term-heading"># unnamed empire</p>
          <p className="term-heading"># not signed in</p>
        </TerminalDialog>
      )}

      {dialog === "account" && (
        <TerminalDialog title="sign in" onClose={closeDialog} actions={[{ name: "sign_in" }, { name: "create_account" }]}>
          <Comment>accounts aren't built yet. games are saved in this browser; export one to keep it elsewhere.</Comment>
        </TerminalDialog>
      )}

      {dialog === "settings" && (
        <TerminalDialog
          title="settings"
          size="large"
          onClose={closeDialog}
          actions={[{ name: "edit_star_color" }, { name: "edit_user_name" }, { name: "other_settings" }]}
        />
      )}

      {dialog === "saves" && (
        <SavesDialog
          store={store}
          onClose={closeDialog}
          onLoad={(save) => {
            closeDialog();
            onLoad(save);
          }}
          onExport={onExport}
        />
      )}

      {dialog === "help" && (
        <TerminalDialog title="help" size="large" onClose={closeDialog}>
          <Comment>you fly your flagship through an endless map of hexes. everything you own is a ship.</Comment>
          <dl className="term-readout term-help">
            <div><dt>fly</dt><dd>move the cursor away from your flagship to head that way; bring it near to hold still</dd></div>
            <div><dt>cross</dt><dd>fly into a hex edge to enter the next hex</dd></div>
            <div><dt>click</dt><dd>an enemy to mark it for your fleet, or anywhere else to set a waypoint</dd></div>
            <div><dt>M</dt><dd>the map: send ships between hexes, see your territory (pauses the game)</dd></div>
            <div><dt>space</dt><dd>pause and look around</dd></div>
          </dl>
          <Comment>your fleets stay in contact through a chain of hexes you hold, back to your flagship. cut off, they can't be ordered.</Comment>
          <Comment>the phase advances once you've moved everything out of the hexes you held when it began.</Comment>
        </TerminalDialog>
      )}
    </>
  );
}

/** The saved games in the store, to load or delete; and export to / import from a file. */
function SavesDialog({ store, onClose, onLoad, onExport }: { store: SaveStore; onClose: () => void; onLoad: (save: WorldSave) => void; onExport: () => Promise<string[]> }) {
  const [saves, setSaves] = useState<SaveMeta[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    store.list().then(setSaves, (err: unknown) => {
      setSaves([]);
      setStatus(`can't open saved games: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, [store]);
  useEffect(refresh, [refresh]);

  const load = async (meta: SaveMeta) => {
    if (meta.version !== SAVE_VERSION) return setStatus(`"${meta.name}" is from another version of the game`);
    const save = await store.read(meta.id);
    if (save) onLoad(save);
    else setStatus(`"${meta.name}" is gone`);
  };

  const remove = async (meta: SaveMeta) => {
    await store.remove(meta.id);
    setStatus(`deleted "${meta.name}"`);
    refresh();
  };

  return (
    <TerminalDialog
      title="saved games"
      size="large"
      onClose={onClose}
      actions={[
        { name: "export_save", run: onExport },
        { name: "import_save", run: () => fileRef.current?.click() },
      ]}
    >
      {saves === null ? (
        <Comment>loading…</Comment>
      ) : saves.length === 0 ? (
        <Comment>no saved games yet: save_game() in the menu saves the one you're playing.</Comment>
      ) : (
        <ul className="term-saves">
          {saves.map((m) => (
            <li key={m.id}>
              <span className="term-save-name">{m.name}</span>
              <span className="term-save-when">{new Date(m.savedAt).toLocaleString()}</span>
              <button type="button" className="code-btn" onClick={() => void load(m)}>load()</button>
              <button type="button" className="code-btn" onClick={() => void remove(m)}>delete()</button>
            </li>
          ))}
        </ul>
      )}
      {status && <Comment>{status}</Comment>}
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) importSave(file).then(onLoad, (err: unknown) => setStatus(err instanceof Error ? err.message : String(err)));
        }}
      />
    </TerminalDialog>
  );
}
