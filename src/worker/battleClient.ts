import type { HexCoord } from "../sim/map";
import type { FleetClassId } from "../sim/shipClasses";
import type { MoveCommand, WorldSetup } from "../sim/world";
import type { Frame, ToWorker } from "./protocol";

/** Main-thread handle to a battle running in the sim worker. */
export class BattleClient {
  private readonly worker: Worker;
  private seq = 0;
  private steerX = 0;
  private steerY = 0;

  constructor(setup: WorldSetup, onFrame: (frame: Frame) => void) {
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<Frame>) => onFrame(e.data);
    this.send({ type: "start", setup });
  }

  /** Sets the waypoint idle ships head for (null clears it). Returns its seq. */
  setWaypoint(point: { x: number; y: number } | null): number {
    const seq = ++this.seq;
    this.send({ type: "waypoint", seq, point });
    return seq;
  }

  /** Marks the enemy ship with this global id (null clears the mark). Returns its seq. */
  mark(gid: number | null): number {
    const seq = ++this.seq;
    this.send({ type: "mark", seq, gid });
    return seq;
  }

  /** Steers the flagship toward (dx, dy); (0, 0) holds it still. Repeats of the same value aren't sent. */
  steer(dx: number, dy: number): void {
    if (dx === this.steerX && dy === this.steerY) return;
    this.steerX = dx;
    this.steerY = dy;
    this.send({ type: "steer", dx, dy });
  }

  /** Orders ships in hex `from` to the neighbouring hex `dest`; null ships sends them all. */
  move(from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]): void {
    this.send({ type: "move", from, dest, ships });
  }

  /** Cancels the moves ordered in hex `from`. */
  recall(from: HexCoord): void {
    this.send({ type: "recall", from });
  }

  /** Builds a ship next to the flagship. */
  build(classId: FleetClassId): void {
    this.send({ type: "build", classId });
  }

  /** Debug: drops a random bot fleet worth `points` into hex `at`. */
  debugBots(at: HexCoord, points: number): void {
    this.send({ type: "debugBots", at, points });
  }

  /** Sets what the player's refineries in hex `at` make (an index into MATERIALS). */
  refine(at: HexCoord, material: number): void {
    this.send({ type: "refine", at, material });
  }

  /** Brings the lost flagship back in hex `at`, where the player still has ships. */
  recover(at: HexCoord): void {
    this.send({ type: "recover", at });
  }

  /** Pauses or resumes the whole game. */
  setPaused(paused: boolean): void {
    this.send({ type: "pause", paused });
  }

  /** Playback speed multiplier (1 = real time). */
  setSpeed(value: number): void {
    this.send({ type: "speed", value });
  }

  dispose(): void {
    this.send({ type: "stop" });
    this.worker.terminate();
  }

  private send(msg: ToWorker): void {
    this.worker.postMessage(msg);
  }
}
