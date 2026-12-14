import { useCallback, useEffect, useState } from "react";
import { defaultLayout, moveBuilding, type BaseLayout } from "../base/baseLayout";
import { fleetShipCount, type Fleet } from "../sim/fleet";
import type { StructureId } from "./system/layout";
import { Starfield } from "./system/Starfield";
import { StructureDialog } from "./system/StructureDialog";
import { SystemView } from "./system/SystemView";

type Props = {
  fleet: Fleet;
  layout: BaseLayout;
  onLayoutChange: (layout: BaseLayout) => void;
  /** Edit-layout mode, started from the menu. */
  editing: boolean;
  onEditDone: () => void;
  onFleet: () => void;
  onBattle: () => void;
};

/** The landing page: the player's home star system. Clicking a structure opens its dialog. */
export function HomeScreen({ fleet, layout, onLayoutChange, editing, onEditDone, onFleet, onBattle }: Props) {
  const [selected, setSelected] = useState<StructureId | null>(null);
  /** Unsaved layout while editing. */
  const [draft, setDraft] = useState<BaseLayout | null>(null);
  const close = useCallback(() => setSelected(null), []);
  const ships = fleetShipCount(fleet);

  useEffect(() => {
    setDraft(editing ? layout : null);
    if (editing) setSelected(null);
    // Only when entering or leaving edit mode, not when the saved layout changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const shown = draft ?? layout;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(layout);

  const onMove = useCallback((id: string, q: number, r: number) => {
    setDraft((d) => (d && moveBuilding(d, id, q, r)) ?? d);
  }, []);

  const save = () => {
    if (draft) onLayoutChange(draft);
    onEditDone();
  };

  // Esc leaves edit mode without saving.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) onEditDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, onEditDone]);

  return (
    <main className={`system${editing ? " is-editing" : ""}`}>
      <Starfield />
      <SystemView fleet={fleet} layout={shown} editing={editing} dimmed={selected !== null} onSelect={setSelected} onMove={onMove} />

      {editing ? (
        <div className="edit-bar" role="toolbar" aria-label="Edit layout">
          <p className="term-title"># edit layout</p>
          <p className="term-comment">// drag structures to move them · arrow keys nudge the focused one</p>
          <div className="edit-actions">
            <button type="button" className="code-btn" onClick={save}>
              {dirty ? "save()" : "done()"}
            </button>
            <button type="button" className="code-btn" onClick={onEditDone}>
              cancel()
            </button>
            <button type="button" className="code-btn" onClick={() => setDraft(defaultLayout())}>
              reset_layout()
            </button>
          </div>
        </div>
      ) : (
        <div className="system-readout" aria-hidden="true">
          <p># home system</p>
          <p>// {ships} ships in orbit · select a structure</p>
        </div>
      )}

      {selected && (
        <StructureDialog id={selected} fleet={fleet} layout={layout} onClose={close} onBattle={onBattle} onFleet={onFleet} />
      )}
    </main>
  );
}
