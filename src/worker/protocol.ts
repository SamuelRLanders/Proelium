import type { Body } from "../sim/bodies";
import type { HexCoord } from "../sim/map";
import type { FleetClassId } from "../sim/shipClasses";
import type { MoveCommand, WorldSave, WorldSetup, WorldSummary } from "../sim/world";

/** Main thread -> sim worker. */
export type ToWorker =
  /** Start a world. Frames show the hex the player's flagship is in. */
  | { type: "start"; setup: WorldSetup }
  /** Carry on a saved game instead (see World.load). */
  | { type: "load"; save: WorldSave }
  /** Save the game as it is between ticks: the worker answers with a `saved` message with this id. */
  | { type: "save"; id: number }
  /** Set (or with null, clear) the waypoint idle ships head for. `seq` increases with each request. */
  | { type: "waypoint"; seq: number; point: { x: number; y: number } | null }
  /** Order ships in hex `from` to the neighbouring hex `dest` (see MoveCommand); null ships: all of them. */
  | { type: "move"; from: HexCoord; dest: HexCoord; ships: MoveCommand["ships"] }
  /** Cancel the moves ordered in hex `from`. */
  | { type: "recall"; from: HexCoord }
  /** Set what the player's refineries in hex `at` make (an index into MATERIALS). */
  | { type: "refine"; at: HexCoord; material: number }
  /** Build a ship next to the flagship (see BuildCommand). */
  | { type: "build"; classId: FleetClassId }
  /** Debug: drop a random bot fleet worth `points` into hex `at` (see DebugBotsCommand). */
  | { type: "debugBots"; at: HexCoord; points: number }
  /** Bring the lost flagship back in hex `at` (see RecoverCommand). */
  | { type: "recover"; at: HexCoord }
  /** Mark the enemy ship with this global id (or with null, clear the mark). */
  | { type: "mark"; seq: number; gid: number | null }
  /**
   * Steer the flagship toward (dx, dy), or hold still with (0, 0). Sent as often as the pointer
   * moves: the worker passes on at most one change per tick.
   */
  | { type: "steer"; dx: number; dy: number }
  /**
   * Pause or resume the whole game: no ticks run while paused. Inputs sent meanwhile apply on the
   * first tick after resuming.
   */
  | { type: "pause"; paused: boolean }
  /** Playback speed: sim ticks run this many times faster than real time. Not a sim input. */
  | { type: "speed"; value: number }
  | { type: "stop" };

/** Sim worker -> main thread: the state after one or more sim steps. */
export interface Frame {
  type: "frame";
  tick: number;
  /** The hex shown: the one the flagship is in, or while it has none, the last one it was in. */
  hex: HexCoord;
  /** Both sides have ships in the shown hex. */
  battle: boolean;
  /** Real milliseconds per sim tick at the current playback speed (for interpolation). */
  tickMs: number;
  /** The human player's waypoint, or null. */
  waypoint: { x: number; y: number } | null;
  /** Slot of the enemy ship the human player marked, or -1. */
  mark: number;
  /** Arena size: centre to vertex. The arena is a pointy-top hexagon centred in its bounding box. */
  radius: number;
  /** The arena's bounding box. */
  width: number;
  height: number;
  count: number;
  /** Per slot: x, y, heading x, heading y. Slots are reused: `gid` says which ship is in one. */
  pos: Float32Array;
  team: Uint8Array;
  /** Each ship's global id. */
  gid: Int32Array;
  cls: Uint8Array;
  alive: Uint8Array;
  /** Each ship's charge as a share of full, 0-255 (255 for ships that need none, like the flagship). */
  charge: Uint8Array;
  /** [shooter, target] pairs since the previous frame. */
  shots: Int32Array;
  /** Ships destroyed since the previous frame: x, y, class, team. */
  deaths: Float32Array;
  /** Ram hits since the previous frame: x, y where the hulls met. */
  rams: Float32Array;
  /** Exploding depots since the previous frame: x, y, radius. */
  blasts: Float32Array;
  aliveCount: [number, number];
  /** Slot of the human player's flagship, or -1 once it's destroyed. */
  flagship: number;
  /** Highest request seq (waypoint, mark) the worker has passed on to the sim. */
  lastSeq: number;
  /** The player's view of the whole world: their hexes, the phase, flagship recovery. */
  world: WorldSummary;
  /** The stars and planets in the shown hex. */
  bodies: FrameBody[];
}

export type FrameBody = Pick<Body, "id" | "kind" | "type" | "x" | "y" | "radius" | "amount" | "total">;

/** The worker's answer to a `save` request. */
export interface SavedMessage {
  type: "saved";
  id: number;
  /** The save, or null if there's no game running. */
  save: WorldSave | null;
}

/** Everything the worker posts. */
export type FromWorker = Frame | SavedMessage;
