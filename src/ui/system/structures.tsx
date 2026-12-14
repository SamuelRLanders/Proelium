import type { ReactNode } from "react";
import { SHIP_MODELS } from "../../render/shipModels";
import { SHIP_CLASS_IDS } from "../../sim/shipClasses";
import { RADIUS, SOLAR_CELL_DEG, SOLAR_CELLS, STRUCTURE_SCALE } from "./layout";

/*
 * Structure art. Each piece is drawn in a local frame where +x points away from the star and +y
 * along the orbit, so `rotate(angle) translate(r 0)` places it. Fills use currentColor, which the
 * CSS sets per layer (see Lit).
 */

/**
 * Draws a silhouette twice: once nudged toward the star in the rim color, then the dark hull on
 * top, leaving a thin lit edge on the side that faces the star.
 */
function Lit({ children, rim = 1.6 }: { children: ReactNode; rim?: number }) {
  return (
    <>
      <g className="rim" transform={`translate(${-rim} 0)`}>{children}</g>
      <g className="hull">{children}</g>
    </>
  );
}

function place(angle: number, r: number, scale: number) {
  return `rotate(${angle}) translate(${r} 0) scale(${scale})`;
}

function polygon(sides: number, r: number, cx = 0, cy = 0, startDeg = 0): string {
  const pts: string[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((startDeg + (360 * i) / sides) * Math.PI) / 180;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(" ");
}

function arcPath(r: number, fromDeg: number, toDeg: number): string {
  const a0 = (fromDeg * Math.PI) / 180;
  const a1 = (toDeg * Math.PI) / 180;
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M ${r * Math.cos(a0)} ${r * Math.sin(a0)} A ${r} ${r} 0 ${large} 1 ${r * Math.cos(a1)} ${r * Math.sin(a1)}`;
}

/** Ship shapes as reusable defs, without fill so each <use> picks its own. */
export function ShipDefs() {
  return (
    <defs>
      {SHIP_CLASS_IDS.map((id) => {
        const m = SHIP_MODELS[id];
        return (
          <g key={id} id={`orbit-ship-${id}`}>
            {m.kind === "circles" ? (
              m.circles.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={c.r} />)
            ) : (
              <polygon points={m.points.join(" ")} />
            )}
          </g>
        );
      })}
      <radialGradient id="star-glow">
        <stop offset="0.28" stopColor="#ffffff" />
        <stop offset="0.34" stopColor="#ffe2d6" stopOpacity="0.85" />
        <stop offset="0.5" stopColor="#ff7a5c" stopOpacity="0.35" />
        <stop offset="0.75" stopColor="#ff3b2a" stopOpacity="0.12" />
        <stop offset="1" stopColor="#ff2a1a" stopOpacity="0" />
      </radialGradient>
    </defs>
  );
}

export function Star() {
  return (
    <g className="star" aria-hidden="true">
      <circle className="star-glow" r={RADIUS.star * 3.4} fill="url(#star-glow)" />
      <circle className="star-core" r={RADIUS.star} />
    </g>
  );
}

/** Faint orbit paths behind everything. */
export function OrbitGuides() {
  const structural = [RADIUS.solar, RADIUS.battery, RADIUS.storage, RADIUS.shipyard, RADIUS.hq];
  return (
    <g className="orbit-guides" aria-hidden="true">
      {structural.map((r) => <circle key={r} r={r} />)}
      <circle className="lane" r={RADIUS.fleetInner} />
      <circle className="lane" r={RADIUS.fleetOuter} />
    </g>
  );
}

/** One wing of solar panels: a curved row of cells on a thin spine. */
export function SolarWing({ angle, part }: { angle: number; part: number }) {
  const half = ((SOLAR_CELLS - 1) / 2) * SOLAR_CELL_DEG;
  return (
    <g data-part={part}>
      <path className="solar-spine" d={arcPath(RADIUS.solar, angle - half - 3, angle + half + 3)} />
      {Array.from({ length: SOLAR_CELLS }, (_, k) => (
        <g key={k} transform={place(angle + (k - (SOLAR_CELLS - 1) / 2) * SOLAR_CELL_DEG, RADIUS.solar, STRUCTURE_SCALE.solar)}>
          <Lit rim={1.4}>
            <rect x={-6.5} y={-4.6} width={13} height={9.2} rx={1} />
          </Lit>
          <path className="solar-grid" d="M -6.5 0 H 6.5 M 0 -4.6 V 4.6" />
        </g>
      ))}
    </g>
  );
}

/** Power line from a solar wing out to its battery, with energy pulses flowing outward. */
export function Conduit({ angle }: { angle: number }) {
  return (
    <g transform={`rotate(${angle})`} aria-hidden="true">
      <line className="conduit" x1={RADIUS.solar + 8} y1={0} x2={RADIUS.battery - 8} y2={0} />
      <line className="conduit-flow" x1={RADIUS.solar + 8} y1={0} x2={RADIUS.battery - 8} y2={0} />
    </g>
  );
}

export function Battery({ angle, part }: { angle: number; part: number }) {
  return (
    <g data-part={part} transform={place(angle, RADIUS.battery, STRUCTURE_SCALE.battery)}>
      <circle className="hit" r={14} />
      <Lit>
        <rect x={-5.5} y={-11} width={11} height={22} rx={3} />
        <rect x={-2.2} y={11} width={4.4} height={2.6} rx={0.8} />
      </Lit>
      {[-7.5, -2.5, 2.5, 7.5].map((y, i) => (
        <rect
          key={y}
          className="charge"
          style={{ animationDelay: `${(part * 0.37 + i * 0.18).toFixed(2)}s` }}
          x={-3}
          y={y - 1.6}
          width={6}
          height={3.2}
          rx={0.6}
        />
      ))}
    </g>
  );
}

/** A storage depot: three hexagonal containers on a truss. */
export function StorageDepot({ angle, part }: { angle: number; part: number }) {
  return (
    <g data-part={part} transform={place(angle, RADIUS.storage, STRUCTURE_SCALE.storage)}>
      <circle className="hit" r={20} />
      <Lit>
        <rect x={-1.5} y={-21} width={3} height={42} rx={1} />
        {[-12.5, 0, 12.5].map((y) => <polygon key={y} points={polygon(6, 7.2, 0, y)} />)}
      </Lit>
      <circle className="light-amber" cx={0} cy={-12.5} r={1.4} />
      <circle className="light-amber" cx={0} cy={12.5} r={1.4} style={{ animationDelay: "1.3s" }} />
    </g>
  );
}

/** Construction facility: an open gantry with a wireframe ship being built inside. */
export function Shipyard({ angle }: { angle: number }) {
  return (
    <g data-part={0} transform={place(angle, RADIUS.shipyard, STRUCTURE_SCALE.shipyard)}>
      <circle className="hit" r={32} />
      <Lit>
        <rect x={-13} y={-28} width={3.2} height={56} rx={1} />
        <rect x={9.8} y={-28} width={3.2} height={56} rx={1} />
        {[-28, -10, 8, 26].map((y) => <rect key={y} x={-13} y={y} width={26} height={2.2} />)}
        <rect x={13} y={-4} width={9} height={2.4} />
        <rect x={20} y={-4} width={2.4} height={9} />
      </Lit>
      <use className="yard-ship" href="#orbit-ship-heavyFighter" transform="rotate(180) scale(1.05)" />
      <circle className="spark" cx={4.5} cy={-5} r={1.5} />
      <circle className="spark" cx={-5} cy={7} r={1.1} style={{ animationDelay: "0.9s" }} />
    </g>
  );
}

/** Headquarters: a command hub inside a habitat ring, with a mast and beacon pointing outward. */
export function Headquarters({ angle }: { angle: number }) {
  return (
    <g data-part={0} transform={place(angle, RADIUS.hq, STRUCTURE_SCALE.hq)}>
      <circle className="hit" r={42} />
      <Lit rim={1.8}>
        <circle r={24} fill="none" stroke="currentColor" strokeWidth={4} />
        {[45, 135, 225, 315].map((a) => <rect key={a} transform={`rotate(${a})`} x={8} y={-1.3} width={15} height={2.6} />)}
        <polygon points={polygon(8, 12, 0, 0, 22.5)} />
        <rect x={24} y={-1.6} width={15} height={3.2} />
        <rect x={-34} y={-6} width={10} height={12} rx={1.5} />
        <rect x={-3} y={-34} width={6} height={10} rx={1.5} />
        <rect x={-3} y={24} width={6} height={10} rx={1.5} />
      </Lit>
      <circle className="hq-core" r={4.2} />
      <circle className="beacon" cx={40} cy={0} r={2.2} />
    </g>
  );
}
