import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { BattleRenderer } from "../render/battleRenderer";
import { ENEMY, PLAYER, type BattleSetup, type Phase } from "../sim/battle";
import { DEPLOY_SECONDS, TICK_RATE } from "../sim/constants";
import { fleetCost, type Fleet } from "../sim/fleet";
import { SHIP_CLASS_IDS, SHIP_CLASSES, type ShipClassId } from "../sim/shipClasses";
import { BattleClient } from "../worker/battleClient";
import type { Frame } from "../worker/protocol";
import { ShipGlyph } from "./ShipGlyph";

type Props = {
  fleet: Fleet;
  onHome: () => void;
};

/** Each "Play again" remounts a fresh battle. */
export function BattleScreen({ fleet, onHome }: Props) {
  const [round, setRound] = useState(0);
  return <BattleView key={round} fleet={fleet} onHome={onHome} onRestart={() => setRound((r) => r + 1)} />;
}

/** Low-frequency HUD state. React only re-renders when this changes, never per sim frame. */
interface Hud {
  phase: Phase;
  winner: number;
  /** Whole seconds: countdown during deployment, elapsed battle time after. */
  clock: number;
  /** Groups still available to place, after placements not yet confirmed by the sim. */
  available: Fleet;
  alive: [number, number];
}

const BATTLE_HEIGHT = 800;

function makeSetup(fleet: Fleet, host: HTMLElement): BattleSetup {
  const aspect = host.clientWidth / Math.max(1, host.clientHeight);
  return {
    seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
    width: Math.round(Math.min(Math.max(BATTLE_HEIGHT * aspect, 300), 2000)),
    height: BATTLE_HEIGHT,
    deployTicks: DEPLOY_SECONDS * TICK_RATE,
    playerFleet: fleet,
  };
}

function toHud(frame: Frame, pending: readonly { classId: ShipClassId }[]): Hud {
  const available = { ...frame.stock };
  for (const p of pending) available[p.classId] = Math.max(0, available[p.classId] - 1);
  const deploying = frame.phase === "deploy";
  const ticks = deploying ? frame.deployTicks - frame.tick : frame.tick - frame.deployTicks;
  return {
    phase: frame.phase,
    winner: frame.winner,
    clock: deploying ? Math.ceil(ticks / TICK_RATE) : Math.floor(Math.max(0, ticks) / TICK_RATE),
    available,
    alive: frame.aliveCount,
  };
}

/** Distance between ships laid down by dragging, in world units: about one ship width plus a gap. */
function dragSpacing(id: ShipClassId): number {
  const c = SHIP_CLASSES[id];
  return c.groupSize > 1 ? 16 : c.radius * 2 + 8;
}

function sameHud(a: Hud, b: Hud, ignoreAlive: boolean): boolean {
  return (
    a.phase === b.phase &&
    a.winner === b.winner &&
    a.clock === b.clock &&
    SHIP_CLASS_IDS.every((id) => a.available[id] === b.available[id]) &&
    (ignoreAlive || (a.alive[0] === b.alive[0] && a.alive[1] === b.alive[1]))
  );
}

function BattleView({ fleet, onHome, onRestart }: Props & { onRestart: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<BattleRenderer | null>(null);
  const clientRef = useRef<BattleClient | null>(null);
  const frameRef = useRef<Frame | null>(null);
  const pendingRef = useRef<{ seq: number; classId: ShipClassId }[]>([]);
  const hudRef = useRef<Hud | null>(null);
  const hudAtRef = useRef(0);
  const [hud, setHudState] = useState<Hud | null>(null);
  const [selected, setSelected] = useState<ShipClassId | null>(null);
  /** Active drag placement: the class being placed and where the last ship went (world units). */
  const dragRef = useRef<{ classId: ShipClassId; x: number; y: number } | null>(null);

  const setHud = useCallback((next: Hud) => {
    hudRef.current = next;
    hudAtRef.current = performance.now();
    setHudState(next);
  }, []);

  // Start the renderer, then the sim worker. Cleans up both on unmount.
  useEffect(() => {
    const host = hostRef.current!;
    let disposed = false;
    let renderer: BattleRenderer | null = null;
    let client: BattleClient | null = null;

    void BattleRenderer.create(host).then((r) => {
      if (disposed) return r.destroy();
      renderer = r;
      rendererRef.current = r;
      client = new BattleClient(makeSetup(fleet, host), (frame) => {
        frameRef.current = frame;
        r.setFrame(frame);
        pendingRef.current = pendingRef.current.filter((p) => p.seq > frame.lastSeq);
        const next = toHud(frame, pendingRef.current);
        const prev = hudRef.current;
        // Ship counts change constantly in battle: refresh them at most 4x a second.
        if (!prev || !sameHud(prev, next, true) || (!sameHud(prev, next, false) && performance.now() - hudAtRef.current > 250)) {
          setHud(next);
        }
      });
      clientRef.current = client;
    });

    return () => {
      disposed = true;
      client?.dispose();
      renderer?.destroy();
      rendererRef.current = null;
      clientRef.current = null;
    };
    // The fleet is read once at battle start; later edits apply to the next battle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const over = hud?.phase === "over";
  const canPlace = (id: ShipClassId) => !!hud && !over && hud.available[id] > 0;

  const select = useCallback(
    (id: ShipClassId | null) => {
      setSelected(id);
      if (!id) rendererRef.current?.setGhost(null);
    },
    [],
  );

  /** Places one group. Returns false when that class is used up (or the battle is over). */
  const placeAt = (classId: ShipClassId, x: number, y: number): boolean => {
    const client = clientRef.current, frame = frameRef.current;
    if (!client || !frame || frame.phase === "over") return false;
    if (toHud(frame, pendingRef.current).available[classId] <= 0) return false;
    pendingRef.current.push({ seq: client.place(classId, x, y), classId });
    const next = toHud(frame, pendingRef.current);
    setHud(next);
    if (next.available[classId] > 0) return true;
    select(null); // used up: pick another type
    return false;
  };

  const toWorld = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return rendererRef.current?.screenToWorld(e.clientX - rect.left, e.clientY - rect.top) ?? null;
  };

  // Click places one group; holding and dragging keeps placing along the path.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!selected || (e.pointerType === "mouse" && e.button !== 0)) return;
    const p = toWorld(e);
    if (!p || !placeAt(selected, p.x, p.y)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { classId: selected, x: p.x, y: p.y };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") {
      const rect = e.currentTarget.getBoundingClientRect();
      rendererRef.current?.setGhost(selected, e.clientX - rect.left, e.clientY - rect.top);
    }
    const drag = dragRef.current;
    const p = drag && toWorld(e);
    if (!drag || !p) return;
    // Fill the path from the last ship to the pointer at even spacing, so fast drags leave no gaps.
    const step = dragSpacing(drag.classId);
    for (;;) {
      const dx = p.x - drag.x, dy = p.y - drag.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < step) return;
      drag.x += (dx / d) * step;
      drag.y += (dy / d) * step;
      if (!placeAt(drag.classId, drag.x, drag.y)) {
        dragRef.current = null;
        return;
      }
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  // Keyboard: 1-6 pick a ship type, Escape clears the selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return select(null);
      const id = SHIP_CLASS_IDS[Number(e.key) - 1];
      if (id && hudRef.current && hudRef.current.phase !== "over" && hudRef.current.available[id] > 0) select(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);

  useEffect(() => {
    if (over) select(null);
  }, [over, select]);

  const deploying = hud?.phase === "deploy";
  const clock = hud ? `${Math.floor(hud.clock / 60)}:${String(hud.clock % 60).padStart(2, "0")}` : "";
  const fleetEmpty = fleetCost(fleet) === 0;

  return (
    <div className="battle">
      <div
        ref={hostRef}
        className={`battle-canvas${selected ? " is-placing" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => rendererRef.current?.setGhost(null)}
      />

      <button type="button" className="battle-exit" onClick={onHome} aria-label="Leave battle">
        ←
      </button>

      {hud && (
        <div className="battle-clock" aria-live="off">
          <span className="battle-phase">{deploying ? "Deploy" : over ? "Ended" : "Battle"}</span>
          <span className="battle-time">{clock}</span>
          <span className="battle-counts">
            <span className="count-you">{hud.alive[PLAYER]}</span>
            <span className="count-sep">vs</span>
            <span className="count-enemy">{deploying ? "?" : hud.alive[ENEMY]}</span>
          </span>
        </div>
      )}

      <nav className="ship-picker" aria-label="Ships to place">
        {SHIP_CLASS_IDS.map((id, n) => {
          const left = hud?.available[id] ?? 0;
          return (
            <button
              key={id}
              type="button"
              className={`picker-ship${selected === id ? " is-selected" : ""}`}
              disabled={!canPlace(id)}
              aria-pressed={selected === id}
              aria-label={`${SHIP_CLASSES[id].name}: ${left} left (key ${n + 1})`}
              title={`${SHIP_CLASSES[id].name} (${n + 1})`}
              onClick={() => select(selected === id ? null : id)}
            >
              <ShipGlyph classId={id} scale={1.3} />
              <span className="picker-count">{left}</span>
            </button>
          );
        })}
      </nav>

      {deploying && hud.alive[PLAYER] === 0 && (
        <p className="battle-hint">
          {fleetEmpty ? "Your fleet is empty. Add ships in My Fleet." : "Select a ship, then click or drag to place"}
        </p>
      )}

      {over && (
        <div className="battle-result">
          <h2 className="result-title">{hud.winner === PLAYER ? "Victory" : hud.winner === ENEMY ? "Defeat" : "Draw"}</h2>
          <div className="result-actions">
            <button type="button" className="pill" onClick={onRestart}>
              Play again
            </button>
            <button type="button" className="pill" onClick={onHome}>
              Home
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
