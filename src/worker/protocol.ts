import type { BattleSetup, Phase } from "../sim/battle";
import type { Fleet } from "../sim/fleet";
import type { ShipClassId } from "../sim/shipClasses";

/** Main thread -> sim worker. */
export type ToWorker =
  | { type: "start"; setup: BattleSetup }
  /** Place a group for the human player. `seq` increases with each request. */
  | { type: "place"; seq: number; classId: ShipClassId; x: number; y: number }
  /** The human player is done deploying: start the battle now. */
  | { type: "ready" }
  | { type: "stop" };

/** Sim worker -> main thread: the state after one or more sim steps. */
export interface Frame {
  type: "frame";
  tick: number;
  phase: Phase;
  winner: number;
  deployTicks: number;
  /** Tick the battle phase began (deployTicks until then, earlier if the player readied up). */
  battleStartTick: number;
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
  /** Debris destroyed since the previous frame (indices). */
  debrisRemoved: Int32Array;
  /** The human player's unplaced groups. */
  stock: Fleet;
  aliveCount: [number, number];
  /** Highest `place` seq the sim has received; later ones are still in flight. */
  lastSeq: number;
}
