import type { BattleSetup } from "../sim/battle";
import type { ShipClassId } from "../sim/shipClasses";
import type { Frame, ToWorker } from "./protocol";

/** Main-thread handle to a battle running in the sim worker. */
export class BattleClient {
  private readonly worker: Worker;
  private seq = 0;

  constructor(setup: BattleSetup, onFrame: (frame: Frame) => void) {
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<Frame>) => onFrame(e.data);
    this.send({ type: "start", setup });
  }

  /** Requests a placement; returns its seq so callers can track it until a frame acknowledges it. */
  place(classId: ShipClassId, x: number, y: number): number {
    const seq = ++this.seq;
    this.send({ type: "place", seq, classId, x, y });
    return seq;
  }

  /** Ends deployment (the sim ignores it while ships are left to place). Returns its seq. */
  ready(): number {
    const seq = ++this.seq;
    this.send({ type: "ready", seq });
    return seq;
  }

  /** During deployment, takes back the player's group nearest (x, y), within `radius` world units. */
  remove(x: number, y: number, radius: number): number {
    const seq = ++this.seq;
    this.send({ type: "remove", seq, x, y, radius });
    return seq;
  }

  /** During battle, sets the point idle ships head for (null clears it). */
  setTarget(point: { x: number; y: number } | null): number {
    const seq = ++this.seq;
    this.send({ type: "target", seq, point });
    return seq;
  }

  /** During battle, gives up: the enemy wins. */
  yieldBattle(): void {
    this.send({ type: "yield", seq: ++this.seq });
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
