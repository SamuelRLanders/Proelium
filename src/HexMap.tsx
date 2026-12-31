import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hexCenter, mapHexes } from "./hexes";

const CORNERS = Array.from({ length: 6 }, (_, i) => ({
  x: Math.cos((i * Math.PI) / 3),
  y: Math.sin((i * Math.PI) / 3),
}));

/** At zoom 1 the whole map fits the screen. The closest zoom fits one hex, top to bottom. */
const MIN_ZOOM = 0.5;
const HEX_HEIGHT = Math.sqrt(3);
/** How fast the arrow keys move the view, in pixels per second. */
const KEY_SPEED = 800;

/** Which way each arrow key moves the view. */
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

interface Point {
  x: number;
  y: number;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The middle of the pointers that are down, and how far apart they are (1 for a single one). */
function grip(pointers: Point[]): { at: Point; spread: number } {
  const [a, b] = pointers as [Point, Point?];
  if (!b) return { at: a, spread: 1 };
  return { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}

interface HexMapProps {
  across: number;
  /** Whether the arrow keys move the map; off while a popup is open. */
  keysActive: boolean;
}

/** The outlines of every hex. Drag or use the arrow keys to move, scroll or pinch to zoom. */
export function HexMap({ across, keysActive }: HexMapProps) {
  const width = 1.5 * (across - 1) + 2;
  const height = HEX_HEIGHT * across;
  const area = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const [dragging, setDragging] = useState(false);
  /** Where the map's centre is, in hex sides from the middle of the screen, and its zoom. */
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });

  /** Moves what's under one screen position to another, zooming by `factor` around it. */
  const move = useCallback((from: Point, to: Point, factor = 1) => {
    const toScreen = svg.current?.getScreenCTM();
    if (!toScreen) return;
    const toMap = toScreen.inverse();
    const maxZoom = area.current!.clientHeight / (HEX_HEIGHT * toScreen.a);
    const a = new DOMPoint(from.x, from.y).matrixTransform(toMap);
    const b = new DOMPoint(to.x, to.y).matrixTransform(toMap);
    setView((v) => {
      const zoom = clamp(v.zoom * factor, MIN_ZOOM, maxZoom);
      const k = zoom / v.zoom;
      // The middle of the screen always stays on the map, so it can't get lost.
      const maxX = (width / 2) * zoom;
      const maxY = (height / 2) * zoom;
      return { x: clamp(b.x - (a.x - v.x) * k, -maxX, maxX), y: clamp(b.y - (a.y - v.y) * k, -maxY, maxY), zoom };
    });
  }, [width, height]);

  // React's own wheel listeners can't stop the browser from scrolling or zooming the page.
  useEffect(() => {
    const element = area.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const pixels = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * 33;
      const at = { x: e.clientX, y: e.clientY };
      move(at, at, Math.exp(-clamp(pixels, -200, 200) * 0.002));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [move]);

  useEffect(() => {
    if (!keysActive) return;
    const held = new Set<string>();
    let frame = 0;
    let last = 0;
    const step = (now: number) => {
      // The step is capped so that a slow frame doesn't make the map jump.
      const distance = (KEY_SPEED * Math.min(now - last, 50)) / 1000;
      last = now;
      let x = 0, y = 0;
      for (const key of held) {
        x += ARROWS[key]![0];
        y += ARROWS[key]![1];
      }
      move({ x: x * distance, y: y * distance }, { x: 0, y: 0 });
      frame = held.size > 0 ? requestAnimationFrame(step) : 0;
    };
    const onDown = (e: KeyboardEvent) => {
      if (!(e.key in ARROWS) || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      held.add(e.key);
      if (frame === 0) {
        last = performance.now();
        frame = requestAnimationFrame(step);
      }
    };
    const onUp = (e: KeyboardEvent) => held.delete(e.key);
    const release = () => held.clear();
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", release);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", release);
    };
  }, [keysActive, move]);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || pointers.current.size === 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const before = grip([...pointers.current.values()]);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const after = grip([...pointers.current.values()]);
    move(before.at, after.at, after.spread / before.spread);
  };
  const onPointerEnd = (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    setDragging(pointers.current.size > 0);
  };

  const hexes = useMemo(() => mapHexes(across).map((hex) => {
    const { x, y } = hexCenter(hex);
    return <polygon key={`${hex.q},${hex.r}`} points={CORNERS.map((c) => `${x + c.x},${y + c.y}`).join(" ")} />;
  }), [across]);

  return (
    <div
      ref={area}
      className={`map-area ${dragging ? "dragging" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      <svg ref={svg} className="hex-map" role="img" aria-label={`Hex map, ${across} hexes across`} viewBox={`${-width / 2} ${-height / 2} ${width} ${height}`}>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>{hexes}</g>
      </svg>
    </div>
  );
}
