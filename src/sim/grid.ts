/**
 * Uniform spatial grid over the battlefield, rebuilt every tick with a counting sort.
 * Used for nearest-enemy targeting and neighbor (separation) queries.
 * Iteration order is fully determined by ship indices, so queries are deterministic.
 */
export class SpatialGrid {
  readonly cols: number;
  readonly rows: number;
  /** Ships in cell c are items[cellStart[c] .. cellStart[c + 1]). */
  readonly cellStart: Int32Array;
  readonly items: Int32Array;
  private readonly cellOf: Int32Array;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly cellSize: number,
    capacity: number,
  ) {
    this.cols = Math.max(1, Math.ceil(width / cellSize));
    this.rows = Math.max(1, Math.ceil(height / cellSize));
    this.cellStart = new Int32Array(this.cols * this.rows + 1);
    this.items = new Int32Array(capacity);
    this.cellOf = new Int32Array(capacity);
  }

  cellX(x: number): number {
    const c = Math.floor(x / this.cellSize);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  cellY(y: number): number {
    const c = Math.floor(y / this.cellSize);
    return c < 0 ? 0 : c >= this.rows ? this.rows - 1 : c;
  }

  /** Rebuilds the grid from the ships with alive[i] != 0, for i < count. */
  build(x: Float64Array, y: Float64Array, alive: Uint8Array, count: number): void {
    const start = this.cellStart;
    start.fill(0);
    for (let i = 0; i < count; i++) {
      if (!alive[i]) continue;
      const c = this.cellY(y[i]!) * this.cols + this.cellX(x[i]!);
      this.cellOf[i] = c;
      start[c + 1]!++;
    }
    for (let c = 0; c < this.cols * this.rows; c++) start[c + 1]! += start[c]!;
    // Fill using a running cursor per cell (reuses cellOf order => ascending ship index per cell).
    const cursor = start.slice(0, this.cols * this.rows);
    for (let i = 0; i < count; i++) {
      if (!alive[i]) continue;
      this.items[cursor[this.cellOf[i]!]!++] = i;
    }
  }
}
