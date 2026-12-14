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

  /** Ends deployment early. */
  ready(): void {
    this.send({ type: "ready" });
  }

  dispose(): void {
    this.send({ type: "stop" });
    this.worker.terminate();
  }

  private send(msg: ToWorker): void {
    this.worker.postMessage(msg);
  }
}
