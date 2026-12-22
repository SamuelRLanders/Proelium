import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent } from "react";
import { BattleRenderer } from "../render/battleRenderer";
import { ENEMY, PLAYER } from "../sim/hexSim";
import { MATERIALS } from "../sim/bodies";
import { sameHex, type HexCoord } from "../sim/map";
import { STARTING_STORES, type MoveCommand, type WorldSave, type WorldSetup, type WorldSummary } from "../sim/world";
import { MapView } from "./MapView";
import { TICK_RATE } from "../sim/constants";
import { SQRT3 } from "../sim/arena";
import type { Fleet } from "../sim/fleet";
import { SHIP_CLASSES, type FleetClassId } from "../sim/shipClasses";
import { BattleClient } from "../worker/battleClient";
import type { Frame } from "../worker/protocol";

type Props = {
  /** The player's starting fleet, read once when the game starts. */
  fleet: Fleet;
  /** A saved game to carry on instead of starting a new one (read once). */
  save?: WorldSave;
  /** Filled in with what the rest of the app can ask of the running game. */
  controlRef?: MutableRefObject<GameControl | null>;
};

/** What the app can ask of the running game. */
export interface GameControl {
  /** The game as it is now (null if it hasn't started). */
  save(): Promise<WorldSave | null>;
}

/** Playback speeds offered by the slider, as multiples of real time. */
const SPEEDS = [0.5, 0.75, 1, 1.5, 2] as const;
const DEFAULT_SPEED = SPEEDS.indexOf(1);

/** A new game on the hex map, flying the flagship. */
export function BattleScreen(props: Props) {
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  return <BattleView {...props} speed={speed} onSpeed={setSpeed} />;
}

/** Low-frequency HUD state. React only re-renders when this changes, never per sim frame. */
interface Hud {
  /** The shown hex, as "q, r". */
  hex: string;
  /** Both sides have ships in the shown hex. */
  battle: boolean;
  /** The first few seconds: show how to fly. */
  early: boolean;
  alive: [number, number];
  hasWaypoint: boolean;
  hasMark: boolean;
  phase: number;
  /** Other hexes in contact where a battle is on, as "q, r". */
  battles: string[];
  /** While the flagship is lost: whole seconds until it can recover (0: now). -1 while it's alive. */
  recoverIn: number;
  /** The hexes where the player has ships: where a lost flagship can recover. */
  holds: HexCoord[];
  /** Energy the player can spend, and what their depots could hold, in whole units. */
  energy: [number, number];
  /** Ships in contact that are out of charge, drifting. */
  depleted: number;
  /** Refined materials the player can spend (MATERIALS order), and raw mix waiting, in whole units. */
  materials: number[];
  /** Every class that can be built, with why not now, or null if it can. */
  build: [FleetClassId, string | null][];
  raw: number;
}

const hexLabel = (at: HexCoord) => `${at.q}, ${at.r}`;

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

/** How long the how-to-fly hint shows, in ticks. */
const HINT_TICKS = 10 * TICK_RATE;

/** A new world: the player's fleet in its home hex, on an endless map from a random seed. */
function makeSetup(fleet: Fleet): WorldSetup {
  return { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, radius: ARENA_RADIUS, playerFleet: fleet, stores: STARTING_STORES };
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
  const w = frame.world;
  return {
    hex: hexLabel(frame.hex),
    battle: frame.battle,
    early: frame.tick < HINT_TICKS,
    alive: frame.aliveCount,
    hasWaypoint: intents.waypoint ? intents.waypoint.value !== null : frame.waypoint !== null,
    hasMark: intents.mark ? intents.mark.value >= 0 : frame.mark >= 0,
    phase: w.phase,
    battles: w.hexes.filter((h) => h.battle && !sameHex(h.at, frame.hex)).map((h) => hexLabel(h.at)),
    recoverIn: w.recoverIn < 0 ? -1 : Math.ceil(w.recoverIn / TICK_RATE),
    holds: w.hexes.map((h) => h.at),
    energy: [Math.floor(w.stores.energy), Math.round(w.stores.energyCapacity)],
    depleted: w.hexes.reduce((n, h) => n + (h.depleted ?? 0), 0),
    materials: w.stores.materials.map((m) => Math.floor(m)),
    raw: Math.floor(w.stores.raw),
    build: Object.entries(w.build) as [FleetClassId, string | null][],
  };
}

/** What a class costs to build, as "20 metals · 30 energy". */
function describeCost(id: FleetClassId): string {
  const cost = SHIP_CLASSES[id].buildCost ?? {};
  return [...MATERIALS.map((m) => [m, cost[m] ?? 0] as const), ["energy", cost.energy ?? 0] as const]
    .filter(([, n]) => n > 0)
    .map(([m, n]) => `${n} ${m}`)
    .join(" · ");
}

/** Whether two HUD states show the same; with `ignoreAlive`, ship counts and stored energy (which change constantly) don't count. */
function sameHud(a: Hud, b: Hud, ignoreAlive: boolean): boolean {
  return (
    a.hex === b.hex &&
    a.battle === b.battle &&
    a.early === b.early &&
    a.hasWaypoint === b.hasWaypoint &&
    a.hasMark === b.hasMark &&
    a.phase === b.phase &&
    a.recoverIn === b.recoverIn &&
    a.depleted === b.depleted &&
    a.build.map(([id, why]) => `${id}:${why}`).join() === b.build.map(([id, why]) => `${id}:${why}`).join() &&
    a.energy[1] === b.energy[1] &&
    a.battles.join(" ") === b.battles.join(" ") &&
    a.holds.map(hexLabel).join(" ") === b.holds.map(hexLabel).join(" ") &&
    (ignoreAlive ||
      (a.alive[0] === b.alive[0] &&
        a.alive[1] === b.alive[1] &&
        a.energy[0] === b.energy[0] &&
        a.raw === b.raw &&
        a.materials.every((m, k) => m === b.materials[k])))
  );
}

type Point = { x: number; y: number };

function local(e: PointerEvent<HTMLElement> | WheelEvent, el: HTMLElement): Point {
  const rect = el.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

type ViewProps = Props & { speed: number; onSpeed: (speed: number) => void };

function BattleView({ fleet, save, controlRef, speed, onSpeed }: ViewProps) {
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
  /** The open map shows the world as it was when it opened (the game is paused meanwhile). */
  const [map, setMap] = useState<{ summary: WorldSummary; shown: HexCoord } | null>(null);
  const mapOpenRef = useRef(false);
  /** The build panel is open. */
  const [building, setBuilding] = useState(false);
  /** Whether the game was already paused when the map opened: if so, closing it doesn't resume. */
  const pausedBeforeMapRef = useRef(false);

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

  const setPaused = useCallback((next: boolean) => {
    if (!frameRef.current || next === pausedRef.current) return;
    pausedRef.current = next;
    clientRef.current?.setPaused(next);
    // Paused, the camera is free to look around; resumed, it snaps back to the flagship.
    rendererRef.current?.setFree(next);
    updateSteer();
    setPausedState(next);
  }, [updateSteer]);

  const togglePause = useCallback(() => setPaused(!pausedRef.current), [setPaused]);

  /** Opens the map, pausing the game, or closes it, resuming unless it was paused before. */
  const toggleMap = useCallback(() => {
    const f = frameRef.current;
    if (!f) return;
    if (mapOpenRef.current) {
      mapOpenRef.current = false;
      setMap(null);
      if (!pausedBeforeMapRef.current) setPaused(false);
    } else {
      mapOpenRef.current = true;
      pausedBeforeMapRef.current = pausedRef.current;
      setPaused(true);
      setMap({ summary: f.world, shown: f.hex });
    }
  }, [setPaused]);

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
      client = new BattleClient(save ? { save } : { setup: makeSetup(fleet) }, (frame) => {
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
    if (controlRef) controlRef.current = { save: () => clientRef.current?.save() ?? Promise.resolve(null) };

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
      if (controlRef) controlRef.current = null;
    };
    // The fleet and the save are read once, when the game starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    speedRef.current = speed;
    clientRef.current?.setSpeed(SPEEDS[speed]!);
  }, [speed]);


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
    if (wasPress && e.type === "pointerup" && frameRef.current) {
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
      if ((e.key === "m" || e.key === "M") && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleMap();
        return;
      }
      if ((e.key === "b" || e.key === "B") && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !mapOpenRef.current) {
        e.preventDefault();
        setBuilding((b) => !b);
        return;
      }
      if (mapOpenRef.current) {
        if (e.key === "Escape") {
          e.preventDefault();
          toggleMap();
        }
        return; // the map takes no other keys
      }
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
  }, [togglePause, toggleMap]);

  const recover = (at: HexCoord) => clientRef.current?.recover(at);
  const move = (from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]) => clientRef.current?.move(from, dest, ships);
  const recall = (from: HexCoord) => clientRef.current?.recall(from);
  const refine = (at: HexCoord, material: number) => clientRef.current?.refine(at, material);
  const build = (id: FleetClassId) => clientRef.current?.build(id);
  const debugBots = (at: HexCoord) => clientRef.current?.debugBots(at, 40);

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

      {hud && (
        <div className="battle-clock">
          <span className="battle-phase">
            # hex {hud.hex} · phase {hud.phase}{paused ? " · paused" : hud.battle ? " · battle" : ""}
          </span>
          <span className="battle-counts" aria-live="off">
            <span className="count-you">{hud.alive[PLAYER]}</span>
            {hud.alive[ENEMY] > 0 && (
              <>
                <span className="count-sep">vs</span>
                <span className="count-enemy">{hud.alive[ENEMY]}</span>
              </>
            )}
          </span>
          <span className="battle-note" title="Energy in your depots in contact, and what they can hold">
            energy {hud.energy[0].toLocaleString("en-US")} / {hud.energy[1].toLocaleString("en-US")}
          </span>
          <span className="battle-note" title="Refined materials you can spend, and raw mix waiting for a refinery">
            {MATERIALS.map((m, k) => [m, hud.materials[k]!] as const)
              .filter(([, n]) => n > 0)
              .map(([m, n]) => `${m} ${n.toLocaleString("en-US")}`)
              .join(" · ") || "no materials"}
            {hud.raw > 0 ? ` · raw ${hud.raw.toLocaleString("en-US")}` : ""}
          </span>
          {hud.depleted > 0 && (
            <span className="battle-warning" title="They drift and take damage until a dock charges them">
              ! {hud.depleted} {hud.depleted === 1 ? "ship" : "ships"} out of charge
            </span>
          )}
          {hud.battles.map((at) => (
            <span key={at} className="battle-warning">! battle in hex {at}</span>
          ))}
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
          <div className="battle-action">
            <button type="button" className="code-btn" onClick={() => setBuilding((b) => !b)} title="Build ships next to the flagship (B)" aria-pressed={building}>
              build()
            </button>
            <button type="button" className="code-btn" onClick={toggleMap} title="Open the map (M); the game pauses">
              map()
            </button>
            <button type="button" className="code-btn" onClick={togglePause} title={paused ? "Resume (Space)" : "Pause (Space)"} aria-pressed={paused}>
              {paused ? "resume()" : "pause()"}
            </button>
          </div>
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

      {hud && hud.recoverIn >= 0 && (
        <div className="battle-lost" role="status">
          <span className="battle-lost-title"># flagship lost</span>
          {hud.holds.length === 0 ? (
            <span className="battle-note">
              // no ships left: it recovers alone in the nearest empty hex{hud.recoverIn > 0 ? ` in ${hud.recoverIn} s` : ""}
            </span>
          ) : hud.recoverIn > 0 ? (
            <span className="battle-note">// it can recover in {hud.recoverIn} s, in a hex where you still have ships</span>
          ) : (
            <>
              <span className="battle-note">// choose where it recovers: your other fleets reconnect from there</span>
              <div className="battle-lost-choices">
                {hud.holds.map((at) => (
                  <button key={hexLabel(at)} type="button" className="code-btn" onClick={() => recover(at)}>
                    recover({hexLabel(at)})
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {hud && building && (
        <div className="battle-build" role="region" aria-label="Build">
          <span className="battle-lost-title"># build</span>
          <span className="battle-note">// new ships appear next to the flagship, paid from depots in contact</span>
          {hud.build.map(([id, why]) => (
            <div key={id} className="battle-build-row">
              <span className="battle-build-name">{SHIP_CLASSES[id].name}</span>
              <span className="battle-note">{describeCost(id)}</span>
              <button
                type="button"
                className="code-btn"
                disabled={why !== null}
                title={why ?? `Build a ${SHIP_CLASSES[id].name.toLowerCase()}`}
                onClick={() => build(id)}
              >
                build()
              </button>
              {why && <span className="battle-note battle-build-why">// {why}</span>}
            </div>
          ))}
          <div className="battle-action">
            <button type="button" className="code-btn" onClick={() => setBuilding(false)} title="Close (B)">
              close()
            </button>
          </div>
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

      {paused ? (
        <p className="battle-hint">// paused: drag, WASD or the minimap to look around; click an enemy to mark it or the map to set a waypoint. space resumes.</p>
      ) : hud?.early && (
        <p className="battle-hint">
          // move the cursor away from your flagship to fly toward it; bring it back near to hold still. fly into an edge to cross into the next hex. M opens the map.
        </p>
      )}

      {map && (
        <MapView
          summary={map.summary}
          shown={map.shown}
          onMove={move}
          onRecall={recall}
          onRecover={recover}
          onRefine={refine}
          onDebugBots={debugBots}
          onClose={toggleMap}
        />
      )}
    </div>
  );
}
