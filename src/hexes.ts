export interface Hex {
  q: number;
  r: number;
}

/** Every hex of a hexagon-shaped map that is `across` (an odd number) hexes across its middle. */
export function mapHexes(across: number): Hex[] {
  const radius = (across - 1) / 2;
  const hexes: Hex[] = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) hexes.push({ q, r });
  }
  return hexes;
}

/** Centre of a flat-topped hex whose sides are 1 long. */
export function hexCenter({ q, r }: Hex): { x: number; y: number } {
  return { x: 1.5 * q, y: Math.sqrt(3) * (r + q / 2) };
}
