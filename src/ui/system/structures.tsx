import { baseCells, footprintCells, HEX_DIRS, type Building } from "../../base/baseLayout";
import { SHIP_MODELS } from "../../render/shipModels";
import { SHIP_CLASS_IDS } from "../../sim/shipClasses";
import { hexCenter, hexCorners, RADIUS, STRUCTURE_NAMES } from "./layout";

/*
 * Base art. Buildings are placeholders for now: flat grey shapes made of their hex cells,
 * outlined along their outer edge so neighbours stay distinct. Real models come later.
 */

const f2 = (n: number) => n.toFixed(2);

/** One path of closed hexagons. */
function hexesPath(cells: readonly (readonly [number, number])[]): string {
  return cells
    .map(([q, r]) => {
      const c = hexCenter(q, r);
      const pts = hexCorners(c.x, c.y);
      return `M ${pts.map(([x, y]) => `${f2(x)} ${f2(y)}`).join(" L ")} Z`;
    })
    .join(" ");
}

/** The outer edge of a group of cells: every hex edge not shared with another cell of the group. */
function outlinePath(cells: readonly (readonly [number, number])[]): string {
  const inGroup = new Set(cells.map(([q, r]) => `${q},${r}`));
  const segments: string[] = [];
  for (const [q, r] of cells) {
    const c = hexCenter(q, r);
    const pts = hexCorners(c.x, c.y);
    HEX_DIRS.forEach(([dq, dr], i) => {
      if (inGroup.has(`${q + dq},${r + dr}`)) return;
      const [x0, y0] = pts[i]!;
      const [x1, y1] = pts[(i + 1) % 6]!;
      segments.push(`M ${f2(x0)} ${f2(y0)} L ${f2(x1)} ${f2(y1)}`);
    });
  }
  return segments.join(" ");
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

/** Faint fleet lanes. */
export function LaneGuides() {
  return (
    <g className="orbit-guides" aria-hidden="true">
      <circle className="lane" r={RADIUS.fleetInner} />
      <circle className="lane" r={RADIUS.fleetOuter} />
    </g>
  );
}

/** The build grid: every hex of the base. A faint hint normally, revealed in edit mode. */
const GRID_PATH = hexesPath(baseCells());

export function BaseGrid() {
  return (
    <g className="base-grid" aria-hidden="true">
      <path d={GRID_PATH} />
    </g>
  );
}

export type BuildingMode = "normal" | "lifted" | "ghost-ok" | "ghost-bad";

/** One building on the grid. `mode` styles it while dragging in edit mode. */
export function BuildingView({ b, mode = "normal", interactive = true }: { b: Building; mode?: BuildingMode; interactive?: boolean }) {
  const cells = footprintCells(b.type, b.q, b.r);
  const name = STRUCTURE_NAMES[b.type];

  return (
    <g
      className={`building building-${b.type} is-${mode}`}
      {...(interactive
        ? {
            "data-structure": b.type,
            "data-building": b.id,
            role: "button",
            tabIndex: 0,
            "aria-label": name[0]!.toUpperCase() + name.slice(1),
          }
        : { "aria-hidden": true })}
    >
      <path className="hull" d={hexesPath(cells)} />
      <path className="outline" d={outlinePath(cells)} />
    </g>
  );
}
