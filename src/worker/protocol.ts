import type { BattleSetup, Phase } from "../sim/battle";
import type { Fleet } from "../sim/fleet";
import type { ShipClassId } from "../sim/shipClasses";

/** Main thread -> sim worker. */
export type ToWorker =
  | { type: "start"; setup: BattleSetup }
  /** Place a group for the human player. `seq` increases with each request. */
  | { type: "place"; seq: number; classId: ShipClassId; x: number; y: number }
  /** The human player is done deploying: start the battle now (ignored with ships left to place). */
  | { type: "ready"; seq: number }
  /** During deployment, take back the player's group nearest (x, y), within `radius`. */
  | { type: "remove"; seq: number; x: number; y: number; radius: number }
  /** During battle, set (or with null, clear) the point idle ships head for. */
  | { type: "target"; seq: number; point: { x: number; y: number } | null }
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
  /** Goes up when deployment removals shift ship indices: don't interpolate across a change. */
  rosterVersion: number;
  /** The human player's target point, or null. */
  target: { x: number; y: number } | null;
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
  /** Missiles in flight: x, y, velocity x, velocity y (world units per tick), team. */
  missiles: Float32Array;
  /** Missile detonations since the previous frame: x, y, radius, team. */
  blasts: Float32Array;
  /** Debris created since the previous frame: index, x, y, radius. Indices count up from 0. */
  debrisAdded: Float32Array;
  /** Debris destroyed by a ship since the previous frame (indices). */
  debrisRemoved: Int32Array;
  /** Debris that reached the end of its life since the previous frame (indices). */
  debrisExpired: Int32Array;
  /** The human player's unplaced groups. */
  stock: Fleet;
  aliveCount: [number, number];
  /** Highest request seq (place, ready, remove, target) the sim has applied or rejected. */
  lastSeq: number;
}
