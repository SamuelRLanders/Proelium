import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { BattleRenderer } from "../render/battleRenderer";
import { ENEMY, PLAYER, type Phase } from "../sim/hexSim";
import type { WorldSetup } from "../sim/world";
import { TICK_RATE } from "../sim/constants";
import { fleetCost, type Fleet } from "../sim/fleet";
import { SHIP_CLASS_IDS, SHIP_CLASSES, type ShipClassId } from "../sim/shipClasses";
import { BattleClient } from "../worker/battleClient";
import type { Frame } from "../worker/protocol";
import { ShipGlyph } from "./ShipGlyph";
import { Comment, TerminalDialog } from "./TerminalDialog";

type Props = {
  fleet: Fleet;
  onHome: () => void;
};

/** Playback speeds offered by the slider, as multiples of real time. */
const SPEEDS = [0.5, 0.75, 1, 1.5, 2] as const;
const DEFAULT_SPEED = SPEEDS.indexOf(1);

/** Each "Play again" remounts a fresh battle. The playback speed carries over. */
export function BattleScreen({ fleet, onHome }: Props) {
  const [round, setRound] = useState(0);
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  return (
    <BattleView
      key={round}
      fleet={fleet}
      onHome={onHome}
      onRestart={() => setRound((r) => r + 1)}
      speed={speed}
      onSpeed={setSpeed}
    />
  );
}

/** Low-frequency HUD state. React only re-renders when this changes, never per sim frame. */
interface Hud {
  phase: Phase;
  winner: number;
  /** The player who yielded, or -1. */
  yielded: number;
  /** Whole seconds the battle lasted (only filled in once it's over). */
  elapsed: number;
  /** Groups still available to place, after placements not yet confirmed by the sim. */
  available: Fleet;
  alive: [number, number];
  hasTarget: boolean;
}

/** What a press on the battlefield does: place a ship class, remove placed groups, or (null) pan / set the target. */
type Tool = ShipClassId | "remove" | null;

/** Battlefield size in world units (ships are ~5-30 units long). */
const BATTLE_WIDTH = 7200;
const BATTLE_HEIGHT = 4500;

/** The remove tool picks groups within this many screen pixels of the pointer. */
const REMOVE_RADIUS_PX = 16;
/** A press that moves less than this (screen px) is a click, not a pan. */
const CLICK_SLOP_PX = 6;

/** Keys that pan the camera, mapped to a direction. */
const PAN_KEYS: Record<string, string> = {
  w: "up", arrowup: "up",
  s: "down", arrowdown: "down",
  a: "left", arrowleft: "left",
  d: "right", arrowright: "right",
};

/** A world of one hex at the origin, where the battle happens. */
function makeSetup(fleet: Fleet): WorldSetup {
  const setup = {
    seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
    width: BATTLE_WIDTH,
    height: BATTLE_HEIGHT,
    // No deployTicks: deployment lasts until the player readies up.
    playerFleet: fleet,
  };
  return { hexes: [{ at: { q: 0, r: 0 }, setup }] };
}

function toHud(frame: Frame, pending: readonly { classId: ShipClassId }[]): Hud {
  const available = { ...frame.stock };
  for (const p of pending) available[p.classId] = Math.max(0, available[p.classId] - 1);
  const over = frame.phase === "over";
  return {
    phase: frame.phase,
    winner: frame.winner,
    yielded: frame.yielded,
    elapsed: over && frame.battleStartTick >= 0 ? Math.floor((frame.tick - frame.battleStartTick) / TICK_RATE) : 0,
    available,
    alive: frame.aliveCount,
    hasTarget: frame.target !== null,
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
    a.elapsed === b.elapsed &&
    a.hasTarget === b.hasTarget &&
    SHIP_CLASS_IDS.every((id) => a.available[id] === b.available[id]) &&
    (ignoreAlive || (a.alive[0] === b.alive[0] && a.alive[1] === b.alive[1]))
  );
}

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

type Point = { x: number; y: number };

function local(e: PointerEvent<HTMLElement> | WheelEvent, el: HTMLElement): Point {
  const rect = el.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

type ViewProps = Props & { onRestart: () => void; speed: number; onSpeed: (speed: number) => void };

function BattleView({ fleet, onHome, onRestart, speed, onSpeed }: ViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<BattleRenderer | null>(null);
  const clientRef = useRef<BattleClient | null>(null);
  const frameRef = useRef<Frame | null>(null);
  const pendingRef = useRef<{ seq: number; classId: ShipClassId }[]>([]);
  const hudRef = useRef<Hud | null>(null);
  const hudAtRef = useRef(0);
  const speedRef = useRef(speed);
  const [hud, setHudState] = useState<Hud | null>(null);
  const [tool, setTool] = useState<Tool>(null);
  /** Ship classes in the fleet this battle started with: the only ones the picker offers (keys 1..n). */
  const [fleetClasses] = useState(() => SHIP_CLASS_IDS.filter((id) => fleet[id] > 0));
  /** The yield confirmation is open. */
  const [confirmYield, setConfirmYield] = useState(false);
  /** Seq of a ready request in flight: the button hides until the sim starts the battle (or rejects it). */
  const [readySeq, setReadySeq] = useState(0);
  const readySeqRef = useRef(0);

  /** Pointers currently down on the battlefield, in host pixels (two of them = pinch). */
  const pointersRef = useRef(new Map<number, Point>());
  /** What the current press is doing. */
  const gestureRef = useRef<"place" | "remove" | "pan" | "pinch" | null>(null);
  /** Where a pan press started, and whether it has moved far enough to stop counting as a click. */
  const pressRef = useRef<{ start: Point; moved: boolean } | null>(null);
  /** Active drag placement: the class being placed and where the last ship went (world units). */
  const dragRef = useRef<{ classId: ShipClassId; x: number; y: number } | null>(null);
  /** Active drag removal: where the last remove request went (world units). */
  const eraseRef = useRef<Point | null>(null);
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
        // The sim got the ready request but is still deploying: it was turned down.
        if (readySeqRef.current && frame.lastSeq >= readySeqRef.current && frame.phase === "deploy") {
          readySeqRef.current = 0;
          setReadySeq(0);
        }
        const next = toHud(frame, pendingRef.current);
        const prev = hudRef.current;
        // Ship counts change constantly in battle: refresh them at most 4x a second.
        if (!prev || !sameHud(prev, next, true) || (!sameHud(prev, next, false) && performance.now() - hudAtRef.current > 250)) {
          setHud(next);
        }
      });
      client.setSpeed(SPEEDS[speedRef.current]!);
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

  useEffect(() => {
    speedRef.current = speed;
    clientRef.current?.setSpeed(SPEEDS[speed]!);
  }, [speed]);

  const deploying = hud?.phase === "deploy";
  const over = hud?.phase === "over";
  const canPlace = (id: ShipClassId) => !!hud && !over && hud.available[id] > 0;
  const shipsLeft = hud ? SHIP_CLASS_IDS.reduce((n, id) => n + hud.available[id], 0) : 0;
  const canRemove = deploying && hud.alive[PLAYER] > 0;
  const showPicker = !!hud && !over && (shipsLeft > 0 || deploying);

  const select = useCallback((next: Tool) => {
    setTool(next);
    if (next === null || next === "remove") rendererRef.current?.setGhost(null);
    if (next !== "remove") rendererRef.current?.setEraser(null);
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

  /** Asks the sim to take back the group under world point p. */
  const removeAt = (p: Point) => {
    const r = rendererRef.current;
    if (r) clientRef.current?.remove(p.x, p.y, REMOVE_RADIUS_PX / r.zoom);
  };

  const startPinch = () => {
    const [a, b] = [...pointersRef.current.values()];
    if (!a || !b) return;
    gestureRef.current = "pinch";
    dragRef.current = null;
    eraseRef.current = null;
    pressRef.current = null;
    pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  // With a ship selected: click places one group, holding and dragging keeps placing along the path.
  // With the remove tool: click or drag over placed groups to take them back.
  // Otherwise (or with the right/middle mouse button): drag moves the map, and in battle a click
  // sets the target point. Two fingers pinch-zoom.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const r = rendererRef.current;
    if (!r) return;
    const s = local(e, e.currentTarget);
    pointersRef.current.set(e.pointerId, s);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (pointersRef.current.size >= 2) return startPinch();

    const panButton = e.pointerType === "mouse" && e.button !== 0;
    const p = r.screenToWorld(s.x, s.y);
    if (tool === "remove" && !panButton) {
      gestureRef.current = "remove";
      eraseRef.current = p;
      if (p) removeAt(p);
    } else if (tool && tool !== "remove" && !panButton) {
      if (p && placeAt(tool, p.x, p.y)) {
        gestureRef.current = "place";
        dragRef.current = { classId: tool, x: p.x, y: p.y };
      } else {
        gestureRef.current = null;
      }
    } else {
      gestureRef.current = "pan";
      pressRef.current = panButton ? null : { start: s, moved: false };
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = rendererRef.current;
    if (!r) return;
    const s = local(e, e.currentTarget);
    if (e.pointerType === "mouse") {
      r.setGhost(tool && tool !== "remove" ? tool : null, s.x, s.y);
      if (tool === "remove") r.setEraser(s.x, s.y, REMOVE_RADIUS_PX);
    }

    const prev = pointersRef.current.get(e.pointerId);
    if (!prev) return;
    pointersRef.current.set(e.pointerId, s);

    switch (gestureRef.current) {
      case "pan": {
        const press = pressRef.current;
        if (press && !press.moved && Math.hypot(s.x - press.start.x, s.y - press.start.y) < CLICK_SLOP_PX) break;
        if (press && !press.moved) {
          press.moved = true;
          r.panBy(s.x - press.start.x, s.y - press.start.y); // catch up on the slop
        } else {
          r.panBy(s.x - prev.x, s.y - prev.y);
        }
        break;
      }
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
      case "remove": {
        const p = r.screenToWorld(s.x, s.y);
        if (!p) break;
        // Sweep the path at steps of the pick radius, so a quick drag doesn't skip groups.
        const last = eraseRef.current ?? p;
        const step = (REMOVE_RADIUS_PX * 0.75) / r.zoom;
        const d = Math.hypot(p.x - last.x, p.y - last.y);
        if (eraseRef.current && d < step) break;
        const n = Math.max(1, Math.ceil(d / step));
        for (let k = 1; k <= n; k++) removeAt({ x: last.x + ((p.x - last.x) * k) / n, y: last.y + ((p.y - last.y) * k) / n });
        eraseRef.current = p;
        break;
      }
    }
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    const wasPress = pointersRef.current.size === 1 && gestureRef.current === "pan" && pressRef.current && !pressRef.current.moved;
    pointersRef.current.delete(e.pointerId);
    if (wasPress && e.type === "pointerup" && frameRef.current?.phase === "battle") {
      // A click (not a drag) during battle sends the fleet there.
      const s = local(e, e.currentTarget);
      const p = rendererRef.current?.screenToWorld(s.x, s.y);
      if (p) clientRef.current?.setTarget(p);
    }
    if (pointersRef.current.size === 1 && gestureRef.current === "pinch") {
      gestureRef.current = tool ? null : "pan"; // lifting one finger of a pinch keeps panning
      pressRef.current = null;
    } else if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      dragRef.current = null;
      eraseRef.current = null;
      pressRef.current = null;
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

  // Keyboard: 1-6 pick a ship type, X the remove tool, Escape clears the tool, WASD / arrows move the map.
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return; // the speed slider has its own arrow keys
      const dir = PAN_KEYS[e.key.toLowerCase()];
      if (dir) {
        e.preventDefault();
        return rendererRef.current?.setKeyHeld(dir, true);
      }
      if (e.key === "Escape") return select(null);
      const h = hudRef.current;
      if (e.key.toLowerCase() === "x") {
        if (h?.phase === "deploy" && h.alive[PLAYER] > 0) select("remove");
        return;
      }
      const id = fleetClasses[Number(e.key) - 1];
      if (id && h && h.phase !== "over" && h.available[id] > 0) select(id);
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
  }, [select, fleetClasses]);

  // The battle ended while the yield confirmation was open: nothing left to yield.
  useEffect(() => {
    if (over) setConfirmYield(false);
  }, [over]);

  // Drop tools that no longer apply: everything once it's over, removal once the battle starts
  // or nothing is left on the board.
  useEffect(() => {
    if (over || (tool === "remove" && !canRemove)) select(null);
  }, [over, tool, canRemove, select]);

  const allPlaced = shipsLeft === 0;
  const canReady = deploying && readySeq === 0 && allPlaced && hud.alive[PLAYER] > 0;
  const ready = () => {
    const seq = clientRef.current?.ready() ?? 0;
    readySeqRef.current = seq;
    setReadySeq(seq);
    select(null);
  };
  const fleetEmpty = fleetCost(fleet) === 0;

  return (
    <div className="battle">
      <div
        ref={hostRef}
        className="battle-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onPointerLeave={() => {
          rendererRef.current?.setGhost(null);
          rendererRef.current?.setEraser(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
      />

      <button type="button" className="battle-exit" onClick={onHome} aria-label="Leave battle">
        ←
      </button>

      {hud && (
        <div className="battle-clock">
          <span className="battle-phase"># {deploying ? "deploy" : over ? "ended" : "battle"}</span>
          <span className="battle-counts" aria-live="off">
            <span className="count-you">{hud.alive[PLAYER]}</span>
            <span className="count-sep">vs</span>
            <span className="count-enemy">{deploying ? "?" : hud.alive[ENEMY]}</span>
          </span>
          {deploying && !fleetEmpty && (
            <div className="battle-action">
              {readySeq !== 0 ? (
                <span className="battle-note">// starting…</span>
              ) : (
                <button
                  type="button"
                  className="code-btn"
                  onClick={ready}
                  disabled={!canReady}
                  title={canReady ? "Start the battle" : "Place every ship first"}
                >
                  ready()
                </button>
              )}
              {!allPlaced && <span className="battle-note">// {shipsLeft} left to place</span>}
            </div>
          )}
          {hud.phase === "battle" && (
            <div className="battle-action">
              {hud.hasTarget ? (
                <button type="button" className="code-btn" onClick={() => clientRef.current?.setTarget(null)} title="Clear the target point">
                  clear_target()
                </button>
              ) : (
                <span className="battle-note">// click the map to set a target</span>
              )}
              <button type="button" className="code-btn code-btn-danger" onClick={() => setConfirmYield(true)} title="Give up this battle">
                yield()
              </button>
            </div>
          )}
          <label className="battle-speed">
            <span className="battle-note">speed</span>
            <input
              type="range"
              min={0}
              max={SPEEDS.length - 1}
              step={1}
              value={speed}
              onChange={(e) => onSpeed(Number(e.target.value))}
              aria-valuetext={`${SPEEDS[speed]}×`}
            />
            <span className="battle-speed-value">{SPEEDS[speed]}×</span>
          </label>
        </div>
      )}

      {showPicker && (
        <nav className="ship-picker" aria-label="Ships to place">
          {fleetClasses.map((id, n) => {
            const left = hud.available[id];
            return (
              <button
                key={id}
                type="button"
                className={`picker-ship${tool === id ? " is-selected" : ""}`}
                disabled={!canPlace(id)}
                aria-pressed={tool === id}
                aria-label={`${SHIP_CLASSES[id].name}: ${left} left (key ${n + 1})`}
                title={`${SHIP_CLASSES[id].name} (${n + 1})`}
                onClick={() => select(tool === id ? null : id)}
              >
                <ShipGlyph classId={id} scale={1.3} />
                <span className="picker-count">{left}</span>
              </button>
            );
          })}
          {deploying && (
            <button
              type="button"
              className={`picker-ship picker-remove${tool === "remove" ? " is-selected" : ""}`}
              disabled={!canRemove}
              aria-pressed={tool === "remove"}
              aria-label="Remove placed ships (key X)"
              title="Remove placed ships (X)"
              onClick={() => select(tool === "remove" ? null : "remove")}
            >
              <svg viewBox="-10 -10 20 20" width="20" height="20" aria-hidden="true">
                <circle r="8" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2.4 2" />
                <path d="M-3.5 -3.5 L3.5 3.5 M3.5 -3.5 L-3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          )}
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

      {deploying && (hud.alive[PLAYER] === 0 || tool === "remove") && (
        <p className="battle-hint">
          {fleetEmpty
            ? "// your fleet is empty. add ships at the construction facility."
            : tool === "remove"
              ? "// click or drag over your ships to take them back"
              : "// select a ship, then click or drag to place · drag the map to move · scroll or pinch to zoom"}
        </p>
      )}

      {confirmYield && (
        <TerminalDialog
          title="yield"
          onClose={() => setConfirmYield(false)}
          actions={[
            {
              name: "confirm_yield",
              run: () => {
                clientRef.current?.yieldBattle();
                setConfirmYield(false);
              },
            },
            { name: "keep_fighting", run: () => setConfirmYield(false) },
          ]}
        >
          <Comment>give up this battle? the enemy wins and it counts as a defeat.</Comment>
        </TerminalDialog>
      )}

      {over && (
        <div className="battle-result">
          <div className="result-card">
            <p className="term-comment"># battle over · {formatTime(hud.elapsed)}</p>
            <h2 className="result-title">{hud.winner === PLAYER ? "Victory" : hud.winner === ENEMY ? "Defeat" : "Draw"}</h2>
            <p className="term-comment">
              {hud.yielded === PLAYER
                ? `// you yielded · ${hud.alive[PLAYER]} of your ships withdrew`
                : `// ${hud.alive[PLAYER]} of your ships survived · ${hud.alive[ENEMY]} enemy ships left`}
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
