import type { HexCoord } from "../sim/map";
import type { FleetClassId } from "../sim/shipClasses";
import type { MoveCommand, WorldSave, WorldSetup } from "../sim/world";
import type { Frame, FromWorker, ToWorker } from "./protocol";

/** Main-thread handle to a battle running in the sim worker. */
export class BattleClient {
  private readonly worker: Worker;
  private seq = 0;
  private steerX = 0;
  private steerY = 0;

  private saveId = 0;
  private readonly saving = new Map<number, (save: WorldSave | null) => void>();

  /** Starts a new game from `start.setup`, or carries on the saved game `start.save`. */
  constructor(start: { setup: WorldSetup } | { save: WorldSave }, onFrame: (frame: Frame) => void) {
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const msg = e.data;
      if (msg.type === "saved") {
        this.saving.get(msg.id)?.(msg.save);
        this.saving.delete(msg.id);
      } else {
        onFrame(msg);
      }
    };
    this.send("setup" in start ? { type: "start", setup: start.setup } : { type: "load", save: start.save });
  }

  /** The game as it is now, saved between two ticks (null if none is running). */
  save(): Promise<WorldSave | null> {
    const id = ++this.saveId;
    return new Promise((resolve) => {
      this.saving.set(id, resolve);
      this.send({ type: "save", id });
    });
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
    for (const resolve of this.saving.values()) resolve(null);
    this.saving.clear();
  }

  private send(msg: ToWorker): void {
    this.worker.postMessage(msg);
  }
}
