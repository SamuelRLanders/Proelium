import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { BattleRenderer } from "../render/battleRenderer";
import { ENEMY, PLAYER, type Phase } from "../sim/hexSim";
import type { WorldSetup } from "../sim/world";
import { TICK_RATE } from "../sim/constants";
import { SQRT3 } from "../sim/arena";
import { fleetCost, type Fleet } from "../sim/fleet";
import { BattleClient } from "../worker/battleClient";
import type { Frame } from "../worker/protocol";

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
  /** Whole seconds the battle lasted (only filled in once it's over). */
  elapsed: number;
  alive: [number, number];
  hasWaypoint: boolean;
  hasMark: boolean;
}

/** Arena size: centre to vertex, in world units (ships are ~5-30 units long). */
const ARENA_RADIUS = 3000;

/**
 * Flagship steering: the cursor in a circle around the screen centre (where the flagship is) taking
 * up this share of the screen holds the flagship still; outside it, the flagship heads for the cursor.
 */
const DEAD_ZONE_SHARE = 0.2;
/** Steering directions are rounded to this many around the circle, sent as integers. */
const STEER_DIRECTIONS = 256;
const STEER_LENGTH = 1000;

/** The steering for a cursor at (x, y) on a w × h screen: a direction as integers, or (0, 0) to hold still. */
function steerFor(x: number, y: number, w: number, h: number): [number, number] {
  const dx = x - w / 2, dy = y - h / 2;
  const deadZone = (DEAD_ZONE_SHARE * w * h) / Math.PI; // radius squared
  if (dx * dx + dy * dy <= deadZone) return [0, 0];
  const step = (2 * Math.PI) / STEER_DIRECTIONS;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  return [Math.round(Math.cos(a) * STEER_LENGTH), Math.round(Math.sin(a) * STEER_LENGTH)];
}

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
    radius: ARENA_RADIUS,
    playerFleet: fleet,
  };
  return { hexes: [{ at: { q: 0, r: 0 }, setup }] };
}

/**
 * Orders sent to the sim but not yet taken up, with the request seq that acknowledges them:
 * shown at once (even while paused) instead of what the last frame says.
 */
interface Intents {
  waypoint?: { seq: number; value: Point | null };
  /** The marked slot, or -1 for a cleared mark. */
  mark?: { seq: number; value: number };
}

function toHud(frame: Frame, intents: Intents): Hud {
  const over = frame.phase === "over";
  return {
    phase: frame.phase,
    winner: frame.winner,
    elapsed: over && frame.battleStartTick >= 0 ? Math.floor((frame.tick - frame.battleStartTick) / TICK_RATE) : 0,
    alive: frame.aliveCount,
    hasWaypoint: intents.waypoint ? intents.waypoint.value !== null : frame.waypoint !== null,
    hasMark: intents.mark ? intents.mark.value >= 0 : frame.mark >= 0,
  };
}

function sameHud(a: Hud, b: Hud, ignoreAlive: boolean): boolean {
  return (
    a.phase === b.phase &&
    a.winner === b.winner &&
    a.elapsed === b.elapsed &&
    a.hasWaypoint === b.hasWaypoint &&
    a.hasMark === b.hasMark &&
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
  const hudRef = useRef<Hud | null>(null);
  const hudAtRef = useRef(0);
  const speedRef = useRef(speed);
  const [hud, setHudState] = useState<Hud | null>(null);
  /** The whole game is paused: the camera is free, and clicks still mark and set waypoints. */
  const [paused, setPausedState] = useState(false);
  const pausedRef = useRef(false);
  const intentsRef = useRef<Intents>({});

  /** Pointers currently down on the battlefield, in host pixels (two of them = pinch). */
  const pointersRef = useRef(new Map<number, Point>());
  /** What the current press is doing. */
  const gestureRef = useRef<"pan" | "pinch" | null>(null);
  /** Where a pan press started, and whether it has moved far enough to stop counting as a click. */
  const pressRef = useRef<{ start: Point; moved: boolean } | null>(null);
  const pinchRef = useRef<{ dist: number; mid: Point } | null>(null);
  /** The cursor, in host pixels, or null when it's off the window. Steers the flagship. */
  const cursorRef = useRef<Point | null>(null);

  /** Steers the flagship from the cursor, while the camera follows it; otherwise holds it still. */
  const updateSteer = useCallback(() => {
    const r = rendererRef.current, client = clientRef.current, host = hostRef.current, c = cursorRef.current;
    if (!r || !client || !host) return;
    if (!c || !r.following) return client.steer(0, 0);
    client.steer(...steerFor(c.x, c.y, host.clientWidth, host.clientHeight));
  }, []);

  const setHud = useCallback((next: Hud) => {
    hudRef.current = next;
    hudAtRef.current = performance.now();
    setHudState(next);
  }, []);

  /** Drops the orders this frame acknowledges, shows the rest, and returns the HUD state for it. */
  const syncIntents = useCallback((frame: Frame): Hud => {
    const it = intentsRef.current;
    if (it.waypoint && it.waypoint.seq <= frame.lastSeq) it.waypoint = undefined;
    if (it.mark && it.mark.seq <= frame.lastSeq) it.mark = undefined;
    rendererRef.current?.setIntent({ waypoint: it.waypoint?.value, mark: it.mark?.value });
    return toHud(frame, it);
  }, []);

  /** After an order: show it now, without waiting for a frame (none come while paused). */
  const showOrders = useCallback(() => {
    const f = frameRef.current;
    if (f) setHud(syncIntents(f));
  }, [setHud, syncIntents]);

  const orderWaypoint = useCallback((p: Point | null) => {
    const client = clientRef.current;
    if (!client) return;
    intentsRef.current.waypoint = { seq: client.setWaypoint(p), value: p };
    showOrders();
  }, [showOrders]);

  /** Marks the enemy ship in this slot, or with -1 clears the mark. */
  const orderMark = useCallback((slot: number) => {
    const client = clientRef.current, f = frameRef.current;
    if (!client || !f) return;
    intentsRef.current.mark = { seq: client.mark(slot >= 0 ? f.gid[slot]! : null), value: slot };
    showOrders();
  }, [showOrders]);

  const togglePause = useCallback(() => {
    const f = frameRef.current;
    if (!f || f.phase === "over") return;
    const next = !pausedRef.current;
    pausedRef.current = next;
    clientRef.current?.setPaused(next);
    // Paused, the camera is free to look around; resumed, it snaps back to the flagship.
    rendererRef.current?.setFree(next);
    updateSteer();
    setPausedState(next);
  }, [updateSteer]);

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
        updateSteer(); // whether the camera follows the flagship can change with any frame
        const next = syncIntents(frame);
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

  const approaching = hud?.phase === "approach";
  const over = hud?.phase === "over";

  const startPinch = () => {
    const [a, b] = [...pointersRef.current.values()];
    if (!a || !b) return;
    gestureRef.current = "pinch";
    pressRef.current = null;
    pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  // Drag (or the right/middle mouse button) moves the map when the camera is free. A click on an
  // enemy ship marks it, and anywhere else sets the waypoint. Two fingers pinch-zoom.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!rendererRef.current) return;
    const s = local(e, e.currentTarget);
    pointersRef.current.set(e.pointerId, s);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pointersRef.current.size >= 2) return startPinch();
    const panButton = e.pointerType === "mouse" && e.button !== 0;
    gestureRef.current = "pan";
    pressRef.current = panButton ? null : { start: s, moved: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = rendererRef.current;
    if (!r) return;
    const s = local(e, e.currentTarget);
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
    }
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    const wasPress = pointersRef.current.size === 1 && gestureRef.current === "pan" && pressRef.current && !pressRef.current.moved;
    pointersRef.current.delete(e.pointerId);
    if (wasPress && e.type === "pointerup" && frameRef.current && frameRef.current.phase !== "over") {
      // A click (not a drag): mark the enemy ship under it, or else send the fleet there.
      const s = local(e, e.currentTarget);
      const r = rendererRef.current;
      const enemy = r ? r.pickEnemy(s.x, s.y) : -1;
      if (enemy >= 0) orderMark(enemy);
      else {
        const p = r?.screenToWorld(s.x, s.y);
        if (p) orderWaypoint(p);
      }
    }
    if (pointersRef.current.size === 1 && gestureRef.current === "pinch") {
      gestureRef.current = "pan"; // lifting one finger of a pinch keeps panning
      pressRef.current = null;
    } else if (pointersRef.current.size === 0) {
      gestureRef.current = null;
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

  // The cursor steers the flagship wherever it is on the window, HUD included.
  useEffect(() => {
    const onMove = (e: globalThis.PointerEvent) => {
      const host = hostRef.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      cursorRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      updateSteer();
    };
    const onLost = () => {
      cursorRef.current = null;
      updateSteer();
    };
    // A finger lifted, or the mouse left the window: hold still.
    const onUp = (e: globalThis.PointerEvent) => {
      if (e.pointerType === "touch") onLost();
    };
    const onOut = (e: MouseEvent) => {
      if (!e.relatedTarget) onLost();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onLost);
    window.addEventListener("mouseout", onOut);
    window.addEventListener("blur", onLost);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onLost);
      window.removeEventListener("mouseout", onOut);
      window.removeEventListener("blur", onLost);
    };
  }, [updateSteer]);

  // Keyboard: WASD / arrows move the map (when the camera isn't following the flagship).
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return; // the speed slider has its own arrow keys
      // Space pauses, unless a focused button would take it as a press.
      if (e.code === "Space") {
        if (e.target instanceof HTMLElement && e.target.closest("button, textarea, select")) return;
        e.preventDefault();
        if (!e.repeat) togglePause();
        return;
      }
      const dir = PAN_KEYS[e.key.toLowerCase()];
      if (dir) {
        e.preventDefault();
        rendererRef.current?.setKeyHeld(dir, true);
      }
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
  }, [togglePause]);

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
        onContextMenu={(e) => e.preventDefault()}
      />

      <button type="button" className="battle-exit" onClick={onHome} aria-label="Leave battle">
        ←
      </button>

      {hud && (
        <div className="battle-clock">
          <span className="battle-phase"># {over ? "ended" : paused ? "paused" : approaching ? "inbound" : "battle"}</span>
          <span className="battle-counts" aria-live="off">
            <span className="count-you">{hud.alive[PLAYER]}</span>
            <span className="count-sep">vs</span>
            <span className="count-enemy">{approaching ? "?" : hud.alive[ENEMY]}</span>
          </span>
          {!over && (
            <div className="battle-action">
              {hud.hasMark && (
                <button type="button" className="code-btn" onClick={() => orderMark(-1)} title="Clear the marked enemy">
                  clear_mark()
                </button>
              )}
              {hud.hasWaypoint && (
                <button type="button" className="code-btn" onClick={() => orderWaypoint(null)} title="Clear the waypoint">
                  clear_waypoint()
                </button>
              )}
              {!hud.hasMark && !hud.hasWaypoint && <span className="battle-note">// click an enemy to mark it, or the map to set a waypoint</span>}
            </div>
          )}
          {!over && (
            <div className="battle-action">
              <button type="button" className="code-btn" onClick={togglePause} title={paused ? "Resume (Space)" : "Pause (Space)"} aria-pressed={paused}>
                {paused ? "resume()" : "pause()"}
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

      <canvas
        ref={minimapRef}
        className="minimap"
        style={{ aspectRatio: `${SQRT3} / 2` }}
        aria-label="Minimap: press to move the view"
        onPointerDown={onMinimapPointer}
        onPointerMove={onMinimapPointer}
      />

      {paused && !over ? (
        <p className="battle-hint">// paused: drag, WASD or the minimap to look around; click an enemy to mark it or the map to set a waypoint. space resumes.</p>
      ) : approaching && (
        <p className="battle-hint">
          {fleetEmpty
            ? "// your fleet is empty: your flagship fights alone. move the cursor away from it to fly."
            : "// move the cursor away from your flagship to fly toward it; bring it back near to hold still."}
        </p>
      )}

      {over && (
        <div className="battle-result">
          <div className="result-card">
            <p className="term-comment"># battle over · {formatTime(hud.elapsed)}</p>
            <h2 className="result-title">{hud.winner === PLAYER ? "Victory" : hud.winner === ENEMY ? "Defeat" : "Draw"}</h2>
            <p className="term-comment">
              {`// ${hud.alive[PLAYER]} of your ships survived · ${hud.alive[ENEMY]} enemy ships left`}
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
