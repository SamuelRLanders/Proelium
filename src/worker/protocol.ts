import type { Phase } from "../sim/hexSim";
import type { WorldSetup } from "../sim/world";

/** Main thread -> sim worker. */
export type ToWorker =
  /** Start a world. The prototype shows its first hex, where the human player fights. */
  | { type: "start"; setup: WorldSetup }
  /** Set (or with null, clear) the point idle ships head for. `seq` increases with each request. */
  | { type: "target"; seq: number; point: { x: number; y: number } | null }
  /**
   * Steer the flagship toward (dx, dy), or hold still with (0, 0). Sent as often as the pointer
   * moves: the worker passes on at most one change per tick.
   */
  | { type: "steer"; dx: number; dy: number }
  /** During battle, give up: the enemy wins. */
  | { type: "yield"; seq: number }
  /** Playback speed: sim ticks run this many times faster than real time. Not a sim input. */
  | { type: "speed"; value: number }
  | { type: "stop" };

/** Sim worker -> main thread: the state after one or more sim steps. */
export interface Frame {
  type: "frame";
  tick: number;
  phase: Phase;
  winner: number;
  /** The player who yielded, or -1. */
  yielded: number;
  /** Tick the battle phase began (-1 until then). */
  battleStartTick: number;
  /** Real milliseconds per sim tick at the current playback speed (for interpolation). */
  tickMs: number;
  /** The human player's target point, or null. */
  target: { x: number; y: number } | null;
  /** Arena size: centre to vertex. The arena is a pointy-top hexagon centred in its bounding box. */
  radius: number;
  /** The arena's bounding box. */
  width: number;
  height: number;
  count: number;
  /** Per ship: x, y, heading x, heading y. */
  pos: Float32Array;
  team: Uint8Array;
  cls: Uint8Array;
  alive: Uint8Array;
  /** [shooter, target] pairs since the previous frame. */
  shots: Int32Array;
  /** Ships destroyed since the previous frame. */
  deaths: Int32Array;
  /** Ram hits since the previous frame: x, y where the hulls met. */
  rams: Float32Array;
  aliveCount: [number, number];
  /** Slot of the human player's flagship, or -1 once it's destroyed. */
  flagship: number;
  /** Highest request seq (target, yield) the worker has passed on to the sim. */
  lastSeq: number;
}
