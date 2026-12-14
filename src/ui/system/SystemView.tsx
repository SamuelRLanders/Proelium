import { memo, useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import type { Fleet } from "../../sim/fleet";
import {
  HQ_ANGLE,
  layoutFleet,
  ORBIT_SHIP_SCALE,
  RING,
  RINGS,
  SHIPYARD_ANGLE,
  SOLAR_WINGS,
  STORAGE_ANGLES,
  STRUCTURE_ANCHORS,
  STRUCTURE_NAMES,
  VIEW_HALF,
  type Anchor,
  type OrbitShip,
  type StructureId,
} from "./layout";
import { Battery, Conduit, Headquarters, OrbitGuides, ShipDefs, Shipyard, SolarWing, Star, StorageDepot } from "./structures";

type Props = {
  fleet: Fleet;
  /** Slows the orbits while a dialog is open. */
  dimmed: boolean;
  onSelect: (id: StructureId) => void;
};

type Hover = { id: StructureId; part: number };

/**
 * The player's home system: a star with structures and the fleet in orbit. Orbits animate in a
 * requestAnimationFrame loop that writes transforms directly to the DOM, so React renders this
 * only when the fleet changes, never per frame.
 */
export function SystemView({ fleet, dimmed, onSelect }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const ringRefs = useRef<(SVGGElement | null)[]>([]);
  const labelRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<Hover | null>(null);
  const dimmedRef = useRef(dimmed);
  dimmedRef.current = dimmed;

  const layout = useMemo(() => layoutFleet(fleet), [fleet]);
  const fleetAnchors = useRef<Anchor[]>(layout.anchors);
  fleetAnchors.current = layout.anchors;

  const anchorOf = (h: Hover): Anchor | undefined =>
    h.id === "fleet" ? fleetAnchors.current[h.part] : STRUCTURE_ANCHORS[h.id][h.part];

  const setHover = (h: Hover | null) => {
    const prev = hoverRef.current;
    if (prev?.id === h?.id && prev?.part === h?.part) return;
    hoverRef.current = h;
    const label = labelRef.current;
    if (!label) return;
    const anchor = h && anchorOf(h);
    label.textContent = anchor ? anchor.label : "";
    label.classList.toggle("is-visible", !!anchor);
    svgRef.current?.querySelectorAll(".structure.is-hover").forEach((el) => el.classList.remove("is-hover"));
    if (h) svgRef.current?.querySelector(`[data-structure="${h.id}"]`)?.classList.add("is-hover");
  };

  useEffect(() => {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    // Orbits run on wall-clock time, so the system is in the same place after a reload.
    const start = Date.now() / 1000;
    const times = RINGS.map(() => start);
    const factors = RINGS.map(() => 1);
    const angles = RINGS.map(() => 0);
    let last = performance.now();
    let raf = 0;

    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const hover = hoverRef.current;
      const hoverAnchor = hover && anchorOf(hover);

      for (let i = 0; i < RINGS.length; i++) {
        const target = reduceMotion.matches || hoverAnchor?.ring === i ? 0 : dimmedRef.current ? 0.15 : 1;
        factors[i]! += (target - factors[i]!) * Math.min(1, dt * 4);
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
        // Right-align labels on the left half, so they always read away from the star.
        const alignX = cos < -0.25 ? -100 : cos > 0.25 ? 0 : -50;
        const alignY = Math.abs(cos) <= 0.25 ? (sin < 0 ? -100 : 0) : -50;
        label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${alignX}%, ${alignY}%)`;
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const target = (el: EventTarget | null): Hover | null => {
    const node = el instanceof Element ? el : null;
    const structure = node?.closest<SVGElement>("[data-structure]");
    if (!structure) return null;
    const part = node?.closest<SVGElement>("[data-part]");
    return { id: structure.dataset.structure as StructureId, part: Number(part?.dataset.part ?? 0) };
  };

  const onPointerOver = (e: PointerEvent) => setHover(target(e.target));
  const onClick = (e: MouseEvent) => {
    const t = target(e.target);
    if (t) onSelect(t.id);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const t = target(e.target);
    if (!t) return;
    e.preventDefault();
    onSelect(t.id);
  };

  // Stable callback refs, so the memoized fleet rings don't re-render with the parent.
  const ringSetters = useMemo(
    () =>
      RINGS.map((_, i) => (el: SVGGElement | null) => {
        ringRefs.current[i] = el;
      }),
    [],
  );
  const ring = (i: number) => ringSetters[i]!;

  return (
    <>
      <svg
        ref={svgRef}
        className="system-svg"
        viewBox={`${-VIEW_HALF} ${-VIEW_HALF} ${VIEW_HALF * 2} ${VIEW_HALF * 2}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerOver={onPointerOver}
        onPointerLeave={() => setHover(null)}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onFocus={(e) => setHover(target(e.target))}
        onBlur={() => setHover(null)}
      >
        <ShipDefs />
        <OrbitGuides />
        <Star />

        <g ref={ring(RING.energy)}>
          {SOLAR_WINGS.map((a) => <Conduit key={a} angle={a} />)}
          <Structure id="solar">
            {SOLAR_WINGS.map((a, i) => <SolarWing key={a} angle={a} part={i} />)}
          </Structure>
          <Structure id="batteries">
            {SOLAR_WINGS.map((a, i) => <Battery key={a} angle={a} part={i} />)}
          </Structure>
        </g>

        <g ref={ring(RING.storage)}>
          <Structure id="storage">
            {STORAGE_ANGLES.map((a, i) => <StorageDepot key={a} angle={a} part={i} />)}
          </Structure>
        </g>

        <g ref={ring(RING.shipyard)}>
          <Structure id="shipyard">
            <Shipyard angle={SHIPYARD_ANGLE} />
          </Structure>
        </g>

        <g ref={ring(RING.hq)}>
          <Structure id="hq">
            <Headquarters angle={HQ_ANGLE} />
          </Structure>
        </g>

        <Structure id="fleet" hidden={layout.ships.length === 0}>
          <FleetRing ref={ring(RING.fleetInner)} ships={layout.ships} ring={RING.fleetInner} />
          <FleetRing ref={ring(RING.fleetOuter)} ships={layout.ships} ring={RING.fleetOuter} />
        </Structure>
      </svg>
      <div ref={labelRef} className="system-label" aria-hidden="true" />
    </>
  );
}

function Structure({ id, hidden, children }: { id: StructureId; hidden?: boolean; children: ReactNode }) {
  const name = STRUCTURE_NAMES[id];
  return (
    <g
      className={`structure structure-${id}`}
      data-structure={id}
      role="button"
      tabIndex={hidden ? -1 : 0}
      aria-label={name[0]!.toUpperCase() + name.slice(1)}
    >
      {children}
    </g>
  );
}

/** One fleet lane. Memoized so opening a dialog doesn't touch hundreds of ship nodes. */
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
          <g key={i} data-part={i} transform={`rotate(${s.angle.toFixed(2)}) translate(${s.r.toFixed(1)} 0) rotate(180)`}>
            <circle className="hit" r={10} />
            <use className="orbit-ship" href={`#orbit-ship-${s.classId}`} transform={`scale(${ORBIT_SHIP_SCALE})`} />
          </g>
        ),
      )}
    </g>
  );
});
