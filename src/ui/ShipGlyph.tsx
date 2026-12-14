import { modelBounds, SHIP_MODELS } from "../render/shipModels";
import type { ShipClassId } from "../sim/shipClasses";

type Props = {
  classId: ShipClassId;
  /** Screen pixels per world unit. */
  scale?: number;
  className?: string;
};

/** A ship's model as an inline SVG, drawn in the current text color. */
export function ShipGlyph({ classId, scale = 1, className }: Props) {
  const model = SHIP_MODELS[classId];
  const [minX, minY, maxX, maxY] = modelBounds(model);
  const w = maxX - minX;
  const h = maxY - minY;

  return (
    <svg
      className={className}
      width={w * scale}
      height={h * scale}
      viewBox={`${minX} ${minY} ${w} ${h}`}
      fill="currentColor"
      aria-hidden="true"
    >
      {model.kind === "circles" ? (
        model.circles.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={c.r} />)
      ) : (
        <polygon points={model.points.join(" ")} />
      )}
    </svg>
  );
}
