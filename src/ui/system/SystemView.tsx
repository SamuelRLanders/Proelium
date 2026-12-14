import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { fits, type BaseLayout } from "../../base/baseLayout";
import type { Fleet } from "../../sim/fleet";
import {
  buildingAnchor,
  layoutFleet,
  ORBIT_SHIP_SCALE,
  pointToHex,
  RING,
  RINGS,
  roundHex,
  STRUCTURE_NAMES,
  VIEW_HALF,
  type Anchor,
  type OrbitShip,
  type StructureId,
} from "./layout";
import { BaseGrid, BuildingView, LaneGuides, ShipDefs, Star } from "./structures";

type Props = {
  fleet: Fleet;
  layout: BaseLayout;
  /** Edit mode: everything stops, the grid shows, and buildings can be dragged to new cells. */
  editing: boolean;
  /** Slows the orbits while a dialog is open. */
  dimmed: boolean;
  onSelect: (id: StructureId) => void;
  /** Called only with anchor cells where the building fits. */
  onMove: (id: string, q: number, r: number) => void;
};

/** What the pointer or focus is on: "b:<building id>" or "f:<ship index>". */
type HoverKey = string;

type Drag = { id: string; q: number; r: number; ok: boolean };

/** Arrow keys nudge a building one hex. Up and down alternate sides so a held key moves straight. */
const ARROWS: Record<string, [number, number]> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};

/**
 * The player's home system: a star, the base (buildings on a polar grid that turns as one piece)
 * and the fleet in orbit. Orbits animate in a requestAnimationFrame loop that writes transforms
 * directly to the DOM, so React renders this only when the fleet, layout or a drag changes.
 */
export function SystemView({ fleet, layout, editing, dimmed, onSelect, onMove }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const ringRefs = useRef<(SVGGElement | null)[]>([]);
  const labelRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HoverKey | null>(null);
  const anglesRef = useRef<number[]>(RINGS.map(() => 0));
  /** The drag in progress, and where on the building it was grabbed (pointer minus anchor, in hexes). */
  const dragRef = useRef<{ id: string; pointerId: number; dq: number; dr: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);

  const stateRef = useRef({ dimmed, editing });
  stateRef.current = { dimmed, editing };

  const fleetLayout = useMemo(() => layoutFleet(fleet), [fleet]);
  const anchorsRef = useRef<{ layout: BaseLayout; fleet: Anchor[] }>({ layout, fleet: fleetLayout.anchors });
  anchorsRef.current = { layout, fleet: fleetLayout.anchors };

  const anchorOf = (key: HoverKey): Anchor | undefined => {
    const id = key.slice(2);
    if (key.startsWith("f:")) return anchorsRef.current.fleet[Number(id)];
    const b = anchorsRef.current.layout.find((x) => x.id === id);
    return b && buildingAnchor(b);
  };

  const setHover = (key: HoverKey | null) => {
    if (hoverRef.current === key) return;
    hoverRef.current = key;
    const anchor = key ? anchorOf(key) : undefined;
    const label = labelRef.current;
    if (label) {
      label.textContent = anchor?.label ?? "";
      label.classList.toggle("is-visible", !!anchor);
    }
    const svg = svgRef.current;
    svg?.querySelectorAll(".is-hover").forEach((el) => el.classList.remove("is-hover"));
    if (key?.startsWith("b:")) svg?.querySelector(`[data-building="${key.slice(2)}"]`)?.classList.add("is-hover");
    if (key?.startsWith("f:")) svg?.querySelector(".structure-fleet")?.classList.add("is-hover");
  };

  useEffect(() => {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    // Orbits run on wall-clock time, so the system is in the same place after a reload.
    const start = Date.now() / 1000;
    const times = RINGS.map(() => start);
    const factors = RINGS.map(() => 1);
    const angles = anglesRef.current;
    let last = performance.now();
    let raf = 0;

    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const { dimmed, editing } = stateRef.current;
      const hover = hoverRef.current;
      const hoverAnchor = hover ? anchorOf(hover) : undefined;

      for (let i = 0; i < RINGS.length; i++) {
        const target = editing || reduceMotion.matches || hoverAnchor?.ring === i ? 0 : dimmed ? 0.15 : 1;
        factors[i]! += (target - factors[i]!) * Math.min(1, dt * (editing ? 8 : 4));
        times[i]! += dt * factors[i]!;
        angles[i] = (times[i]! * RINGS[i]!.speed) % 360;
        ringRefs.current[i]?.setAttribute("transform", `rotate(${angles[i]!.toFixed(3)})`);
      }

      const label = labelRef.current;
      const ctm = svgRef.current?.getScreenCTM();
      if (hoverAnchor && label && ctm) {
        const a = ((angles[hoverAnchor.ring]! + hoverAnchor.angle) * Math.PI) / 180;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const d = hoverAnchor.r + hoverAnchor.size + 8;
        const x = ctm.a * cos * d + ctm.c * sin * d + ctm.e;
        const y = ctm.b * cos * d + ctm.d * sin * d + ctm.f;
        // Labels read away from the star: right-aligned on the left half, and so on.
        const alignX = cos < -0.25 ? -100 : cos > 0.25 ? 0 : -50;
        const alignY = Math.abs(cos) <= 0.25 ? (sin < 0 ? -100 : 0) : -50;
        label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${alignX}%, ${alignY}%)`;
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // anchorOf only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving edit mode drops any drag in progress.
  useEffect(() => {
    if (!editing) {
      dragRef.current = null;
      setDrag(null);
    }
  }, [editing]);

  /** Hex position (fractional) under a client point, in the base's rotating frame. */
  const hexAt = (clientX: number, clientY: number) => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return null;
    const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    const a = (-anglesRef.current[RING.base]! * Math.PI) / 180;
    return pointToHex(p.x * Math.cos(a) - p.y * Math.sin(a), p.x * Math.sin(a) + p.y * Math.cos(a));
  };

  const hoverKey = (el: EventTarget | null): HoverKey | null => {
    const node = el instanceof Element ? el : null;
    const building = node?.closest<SVGElement>("[data-building]");
    if (building) return `b:${building.dataset.building}`;
    const ship = node?.closest<SVGElement>("[data-ship]");
    return ship ? `f:${ship.dataset.ship}` : null;
  };

  const structureOf = (el: EventTarget | null): StructureId | null => {
    const node = el instanceof Element ? el.closest<SVGElement>("[data-structure]") : null;
    return (node?.dataset.structure as StructureId | undefined) ?? null;
  };

  const onPointerOver = (e: PointerEvent) => {
    if (!dragRef.current) setHover(hoverKey(e.target));
  };

  const onClick = (e: MouseEvent) => {
    if (editing) return;
    const id = structureOf(e.target);
    if (id) onSelect(id);
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!editing || e.button > 0) return;
    const id = (e.target as Element).closest<SVGElement>("[data-building]")?.dataset.building;
    const b = id && layout.find((x) => x.id === id);
    const h = hexAt(e.clientX, e.clientY);
    if (!b || !h) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { id: b.id, pointerId: e.pointerId, dq: h.q - b.q, dr: h.r - b.r };
    setHover(null);
    setDrag({ id: b.id, q: b.q, r: b.r, ok: true });
  };

  /** The anchor cell the dragged building would snap to for this pointer event. */
  const dropTarget = (e: PointerEvent): Drag | null => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return null;
    const h = hexAt(e.clientX, e.clientY);
    if (!h) return null;
    const [q, r] = roundHex(h.q - d.dq, h.r - d.dr);
    return { id: d.id, q, r, ok: fits(layout, d.id, q, r) };
  };

  const onPointerMove = (e: PointerEvent) => {
    const t = dropTarget(e);
    if (t) setDrag((prev) => (prev && prev.q === t.q && prev.r === t.r ? prev : t));
  };

  const endDrag = (e: PointerEvent) => {
    const t = dropTarget(e);
    if (!t) return;
    dragRef.current = null;
    setDrag(null);
    if (t.ok && e.type === "pointerup") onMove(t.id, t.q, t.r);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing) {
      const step = ARROWS[e.key];
      const id = (e.target as Element).closest<SVGElement>("[data-building]")?.dataset.building;
      const b = id && layout.find((x) => x.id === id);
      if (!step || !b) return;
      e.preventDefault();
      // Up/down along r drifts sideways; alternate the q step so a held key moves straight.
      const dq = step[1] === 0 ? step[0] : b.r % 2 === 0 ? (step[1] < 0 ? 1 : 0) : step[1] < 0 ? 0 : -1;
      const q = b.q + dq;
      const r = b.r + step[1];
      if (fits(layout, b.id, q, r)) onMove(b.id, q, r);
      return;
    }
    if (e.key !== "Enter" && e.key !== " ") return;
    const id = structureOf(e.target);
    if (!id) return;
    e.preventDefault();
    onSelect(id);
  };

  // Stable callback refs, so the memoized fleet rings don't re-render with the parent.
  const ringSetters = useMemo(
    () =>
      RINGS.map((_, i) => (el: SVGGElement | null) => {
        ringRefs.current[i] = el;
      }),
    [],
  );

  const dragged = drag && layout.find((b) => b.id === drag.id);

  return (
    <>
      <svg
        ref={svgRef}
        className={`system-svg${editing ? " is-editing" : ""}${drag ? " is-dragging" : ""}`}
        viewBox={`${-VIEW_HALF} ${-VIEW_HALF} ${VIEW_HALF * 2} ${VIEW_HALF * 2}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerOver={onPointerOver}
        onPointerLeave={() => !dragRef.current && setHover(null)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onFocus={(e) => setHover(hoverKey(e.target))}
        onBlur={() => setHover(null)}
      >
        <ShipDefs />
        <LaneGuides />
        <Star />

        <g ref={ringSetters[RING.base]}>
          <BaseGrid />
          {layout.map((b) => (
            <BuildingView key={b.id} b={b} mode={drag?.id === b.id ? "lifted" : "normal"} />
          ))}
          {dragged && (drag.q !== dragged.q || drag.r !== dragged.r) && (
            <BuildingView b={{ ...dragged, q: drag.q, r: drag.r }} mode={drag.ok ? "ghost-ok" : "ghost-bad"} interactive={false} />
          )}
        </g>

        <FleetGroup hidden={fleetLayout.ships.length === 0 || editing}>
          <FleetRing ref={ringSetters[RING.fleetInner]!} ships={fleetLayout.ships} ring={RING.fleetInner} />
          <FleetRing ref={ringSetters[RING.fleetOuter]!} ships={fleetLayout.ships} ring={RING.fleetOuter} />
        </FleetGroup>
      </svg>
      <div ref={labelRef} className="system-label" aria-hidden="true" />
    </>
  );
}

function FleetGroup({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return (
    <g
      className="structure-fleet"
      data-structure="fleet"
      role="button"
      tabIndex={hidden ? -1 : 0}
      aria-label={STRUCTURE_NAMES.fleet[0]!.toUpperCase() + STRUCTURE_NAMES.fleet.slice(1)}
    >
      {children}
    </g>
  );
}

/** One fleet lane. Memoized so drags and dialogs don't touch hundreds of ship nodes. */
const FleetRing = memo(function FleetRing({
  ships,
  ring,
  ref,
}: {
  ships: OrbitShip[];
  ring: number;
  ref: (el: SVGGElement | null) => void;
}) {
  return (
    <g ref={ref}>
      {ships.map((s, i) =>
        s.ring !== ring ? null : (
          <g key={i} data-ship={i} transform={`rotate(${s.angle.toFixed(2)}) translate(${s.r.toFixed(1)} 0) rotate(180)`}>
            <circle className="hit" r={10} />
            <use className="orbit-ship" href={`#orbit-ship-${s.classId}`} transform={`scale(${ORBIT_SHIP_SCALE})`} />
          </g>
        ),
      )}
    </g>
  );
});
