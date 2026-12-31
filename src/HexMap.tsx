import { hexCenter, mapHexes } from "./hexes";

const CORNERS = Array.from({ length: 6 }, (_, i) => ({
  x: Math.cos((i * Math.PI) / 3),
  y: Math.sin((i * Math.PI) / 3),
}));

/** The outlines of every hex, scaled to fit the space it's given. */
export function HexMap({ across }: { across: number }) {
  const width = 1.5 * (across - 1) + 2;
  const height = Math.sqrt(3) * across;
  return (
    <svg className="hex-map" role="img" aria-label={`Hex map, ${across} hexes across`} viewBox={`${-width / 2} ${-height / 2} ${width} ${height}`}>
      {mapHexes(across).map((hex) => {
        const { x, y } = hexCenter(hex);
        return <polygon key={`${hex.q},${hex.r}`} points={CORNERS.map((c) => `${x + c.x},${y + c.y}`).join(" ")} />;
      })}
    </svg>
  );
}
