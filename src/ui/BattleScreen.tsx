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

/** Battlefield size in world units (ships are ~5-30 units long). */
const BATTLE_WIDTH = 12000;
const BATTLE_HEIGHT = 7500;

/** Keys that pan the camera, mapped to a direction. */
const PAN_KEYS: Record<string, string> = {
  w: "up", arrowup: "up",
  s: "down", arrowdown: "down",
  a: "left", arrowleft: "left",
  d: "right", arrowright: "right",
};

function makeSetup(fleet: Fleet): BattleSetup {
  return {
    seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
    width: BATTLE_WIDTH,
    height: BATTLE_HEIGHT,
    deployTicks: DEPLOY_SECONDS * TICK_RATE,
    playerFleet: fleet,
  };
}

function toHud(frame: Frame, pending: readonly { classId: ShipClassId }[]): Hud {
  const available = { ...frame.stock };
  for (const p of pending) available[p.classId] = Math.max(0, available[p.classId] - 1);
  const deploying = frame.phase === "deploy";
  const ticks = deploying ? frame.deployTicks - frame.tick : frame.tick - frame.battleStartTick;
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

type Point = { x: number; y: number };

function local(e: PointerEvent<HTMLElement> | WheelEvent, el: HTMLElement): Point {
  const rect = el.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

function BattleView({ fleet, onHome, onRestart }: Props & { onRestart: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<BattleRenderer | null>(null);
  const clientRef = useRef<BattleClient | null>(null);
  const frameRef = useRef<Frame | null>(null);
  const pendingRef = useRef<{ seq: number; classId: ShipClassId }[]>([]);
  const hudRef = useRef<Hud | null>(null);
  const hudAtRef = useRef(0);
  const [hud, setHudState] = useState<Hud | null>(null);
  const [selected, setSelected] = useState<ShipClassId | null>(null);
  /** Ready was pressed: hide the button until the sim starts the battle. */
  const [readySent, setReadySent] = useState(false);

  /** Pointers currently down on the battlefield, in host pixels (two of them = pinch). */
  const pointersRef = useRef(new Map<number, Point>());
  /** What the current press is doing. */
  const gestureRef = useRef<"place" | "pan" | "pinch" | null>(null);
  /** Active drag placement: the class being placed and where the last ship went (world units). */
  const dragRef = useRef<{ classId: ShipClassId; x: number; y: number } | null>(null);
  const pinchRef = useRef<{ dist: number; mid: Point } | null>(null);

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
      r.attachMinimap(minimapRef.current);
      client = new BattleClient(makeSetup(fleet), (frame) => {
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

    // Wheel zoom (a native listener so we can stop the page from scrolling or zooming).
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e, host);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      rendererRef.current?.zoomAt(p.x, p.y, Math.exp(-dy * 0.0015));
    };
    host.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      disposed = true;
      host.removeEventListener("wheel", onWheel);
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
  const anyLeft = !!hud && !over && SHIP_CLASS_IDS.some((id) => hud.available[id] > 0);

  const select = useCallback((id: ShipClassId | null) => {
    setSelected(id);
    if (!id) rendererRef.current?.setGhost(null);
  }, []);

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

  const startPinch = () => {
    const [a, b] = [...pointersRef.current.values()];
    if (!a || !b) return;
    gestureRef.current = "pinch";
    dragRef.current = null;
    pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  // With a ship selected: click places one group, holding and dragging keeps placing along the path.
  // With nothing selected (or with the right/middle mouse button): drag moves the map. Two fingers pinch-zoom.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const r = rendererRef.current;
    if (!r) return;
    const s = local(e, e.currentTarget);
    pointersRef.current.set(e.pointerId, s);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (pointersRef.current.size >= 2) return startPinch();

    const panButton = e.pointerType === "mouse" && e.button !== 0;
    if (selected && !panButton) {
      const p = r.screenToWorld(s.x, s.y);
      if (p && placeAt(selected, p.x, p.y)) {
        gestureRef.current = "place";
        dragRef.current = { classId: selected, x: p.x, y: p.y };
      } else {
        gestureRef.current = null;
      }
    } else {
      gestureRef.current = "pan";
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = rendererRef.current;
    if (!r) return;
    const s = local(e, e.currentTarget);
    if (e.pointerType === "mouse") r.setGhost(selected, s.x, s.y);

    const prev = pointersRef.current.get(e.pointerId);
    if (!prev) return;
    pointersRef.current.set(e.pointerId, s);

    switch (gestureRef.current) {
      case "pan":
        r.panBy(s.x - prev.x, s.y - prev.y);
        break;
      case "pinch": {
        const [a, b] = [...pointersRef.current.values()];
        const pinch = pinchRef.current;
        if (!a || !b || !pinch) break;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        r.panBy(mid.x - pinch.mid.x, mid.y - pinch.mid.y);
        if (pinch.dist > 0) r.zoomAt(mid.x, mid.y, dist / pinch.dist);
        pinchRef.current = { dist, mid };
        break;
      }
      case "place": {
        const drag = dragRef.current;
        const p = drag && r.screenToWorld(s.x, s.y);
        if (!drag || !p) break;
        // Fill the path from the last ship to the pointer at even spacing, so fast drags leave no gaps.
        const step = dragSpacing(drag.classId);
        for (;;) {
          const dx = p.x - drag.x, dy = p.y - drag.y;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < step) break;
          drag.x += (dx / d) * step;
          drag.y += (dy / d) * step;
          if (!placeAt(drag.classId, drag.x, drag.y)) {
            dragRef.current = null;
            gestureRef.current = null;
            break;
          }
        }
        break;
      }
    }
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size === 1 && gestureRef.current === "pinch") {
      gestureRef.current = selected ? null : "pan"; // lifting one finger of a pinch keeps panning
    } else if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      dragRef.current = null;
    }
  };

  // Minimap: press or drag to move the view there.
  const onMinimapPointer = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    else if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const r = rendererRef.current;
    const p = r?.minimapToWorld(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
    if (r && p) r.centerOn(p.x, p.y);
  };

  // Keyboard: 1-6 pick a ship type, Escape clears the selection, WASD / arrows move the map.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      const dir = PAN_KEYS[e.key.toLowerCase()];
      if (dir) {
        e.preventDefault();
        return rendererRef.current?.setKeyHeld(dir, true);
      }
      if (e.key === "Escape") return select(null);
      const id = SHIP_CLASS_IDS[Number(e.key) - 1];
      if (id && hudRef.current && hudRef.current.phase !== "over" && hudRef.current.available[id] > 0) select(id);
    };
    const onUp = (e: KeyboardEvent) => {
      const dir = PAN_KEYS[e.key.toLowerCase()];
      if (dir) rendererRef.current?.setKeyHeld(dir, false);
    };
    const onBlur = () => {
      for (const dir of ["up", "down", "left", "right"]) rendererRef.current?.setKeyHeld(dir, false);
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [select]);

  useEffect(() => {
    if (over) select(null);
  }, [over, select]);

  const deploying = hud?.phase === "deploy";
  const canReady = deploying && !readySent && hud.alive[PLAYER] > 0;
  const ready = () => {
    clientRef.current?.ready();
    setReadySent(true);
    select(null);
  };
  const clock = hud ? `${Math.floor(hud.clock / 60)}:${String(hud.clock % 60).padStart(2, "0")}` : "";
  const fleetEmpty = fleetCost(fleet) === 0;

  return (
    <div className="battle">
      <div
        ref={hostRef}
        className={`battle-canvas${selected ? " is-placing" : " is-panning"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onPointerLeave={() => rendererRef.current?.setGhost(null)}
        onContextMenu={(e) => e.preventDefault()}
      />

      <button type="button" className="battle-exit" onClick={onHome} aria-label="Leave battle">
        ←
      </button>

      {hud && (
        <div className="battle-clock" aria-live="off">
          <span className="battle-phase"># {deploying ? "deploy" : over ? "ended" : "battle"}</span>
          <div className="battle-time-row">
            {canReady && (
              <button type="button" className="code-btn" onClick={ready} title="Start the battle now">
                ready()
              </button>
            )}
            <span className="battle-time">{clock}</span>
          </div>
          <span className="battle-counts">
            <span className="count-you">{hud.alive[PLAYER]}</span>
            <span className="count-sep">vs</span>
            <span className="count-enemy">{deploying ? "?" : hud.alive[ENEMY]}</span>
          </span>
        </div>
      )}

      {anyLeft && (
        <nav className="ship-picker" aria-label="Ships to place">
          {SHIP_CLASS_IDS.map((id, n) => {
            const left = hud.available[id];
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
      )}

      <canvas
        ref={minimapRef}
        className="minimap"
        style={{ aspectRatio: `${BATTLE_WIDTH} / ${BATTLE_HEIGHT}` }}
        aria-label="Minimap: press to move the view"
        onPointerDown={onMinimapPointer}
        onPointerMove={onMinimapPointer}
      />

      {deploying && hud.alive[PLAYER] === 0 && (
        <p className="battle-hint">
          {fleetEmpty
            ? "// your fleet is empty. add ships at the construction facility."
            : "// select a ship, then click or drag to place · drag the map to move · scroll or pinch to zoom"}
        </p>
      )}

      {over && (
        <div className="battle-result">
          <div className="result-card">
            <p className="term-comment"># battle over · {clock}</p>
            <h2 className="result-title">{hud.winner === PLAYER ? "Victory" : hud.winner === ENEMY ? "Defeat" : "Draw"}</h2>
            <p className="term-comment">
              // {hud.alive[PLAYER]} of your ships survived · {hud.alive[ENEMY]} enemy ships left
            </p>
            <div className="term-actions">
              <button type="button" className="code-btn" onClick={onRestart}>
                play_again()
              </button>
              <button type="button" className="code-btn" onClick={onHome}>
                return_home()
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
