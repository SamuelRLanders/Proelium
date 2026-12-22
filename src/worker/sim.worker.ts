/// <reference lib="webworker" />
// Hosts the headless sim off the main thread. Steps the world on a fixed timestep using the
// wall clock (fine here: timing only decides *when* ticks run, never what they compute), turns
// requests from the UI into inputs scheduled for the next tick, and posts a Frame of the shown
// hex after each batch.

import { TICK_RATE } from "../sim/constants";
import { PLAYER, type HexSim, type Input } from "../sim/hexSim";
import { World, type HexInput } from "../sim/world";
import type { Frame, ToWorker } from "./protocol";

const TICK_MS = 1000 / TICK_RATE;
const MAX_STEPS_PER_LOOP = 4;
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;

/** Playback speed multiplier: only changes how often ticks run, never what they compute. */
let speed = 1;
let world: World | null = null;
/** The hex the player is in, which the renderer shows: for now the world's first hex. */
let battle: HexSim | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let last = 0;
let acc = 0;
let lastSeq = 0;
const shots: number[] = [];
const deaths: number[] = [];
const blasts: number[] = [];

/** A hex input before it's given a tick. */
type Untimed<T> = T extends unknown ? Omit<T, "tick"> : never;

/** Schedules a hex input for the shown hex at the next tick. */
function send(input: Untimed<Input>): void {
  world!.queue({ ...input, tick: world!.tick, to: world!.coords[0]! } as HexInput);
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  switch (msg.type) {
    case "start":
      world = new World(msg.setup);
      battle = world.hexes[0]!;
      lastSeq = 0;
      acc = 0;
      last = performance.now();
      clearInterval(timer);
      timer = setInterval(loop, 1000 / 60);
      post();
      break;
    case "place":
      lastSeq = msg.seq;
      if (battle && battle.phase !== "over") send({ player: PLAYER, classId: msg.classId, x: msg.x, y: msg.y });
      break;
    case "ready":
      lastSeq = msg.seq;
      if (battle && battle.phase === "deploy") send({ kind: "ready", player: PLAYER });
      break;
    case "remove":
      lastSeq = msg.seq;
      if (battle && battle.phase === "deploy") send({ kind: "remove", player: PLAYER, x: msg.x, y: msg.y, radius: msg.radius });
      break;
    case "target":
      lastSeq = msg.seq;
      if (battle && battle.phase === "battle") {
        send(
          msg.point
            ? { kind: "target", player: PLAYER, x: msg.point.x, y: msg.point.y }
            : { kind: "clearTarget", player: PLAYER },
        );
      }
      break;
    case "yield":
      lastSeq = msg.seq;
      if (battle && battle.phase === "battle") send({ kind: "yield", player: PLAYER });
      break;
    case "speed":
      speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, msg.value));
      break;
    case "stop":
      clearInterval(timer);
      world = null;
      battle = null;
      break;
  }
};

function loop(): void {
  if (!world || !battle) return;
  const now = performance.now();
  acc += now - last;
  last = now;
  const tickMs = TICK_MS / speed;
  let steps = 0;
  while (acc >= tickMs && steps < MAX_STEPS_PER_LOOP) {
    world.step();
    shots.push(...battle.shots);
    deaths.push(...battle.deaths);
    blasts.push(...battle.blasts);
    acc -= tickMs;
    steps++;
  }
  if (steps === MAX_STEPS_PER_LOOP) acc = Math.min(acc, tickMs); // fell behind: slow down, don't spiral
  if (steps > 0) post();
  // The prototype has one battle: once it's over there's nothing left to run.
  if (battle.phase === "over") clearInterval(timer);
}

function post(): void {
  const b = battle!;
  const n = b.count;
  const pos = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    pos[i * 4] = b.x[i]!;
    pos[i * 4 + 1] = b.y[i]!;
    pos[i * 4 + 2] = b.hx[i]!;
    pos[i * 4 + 3] = b.hy[i]!;
  }
  const missiles = new Float32Array(b.missileCount * 5);
  for (let m = 0; m < b.missileCount; m++) {
    missiles[m * 5] = b.mx[m]!;
    missiles[m * 5 + 1] = b.my[m]!;
    missiles[m * 5 + 2] = b.mvx[m]!;
    missiles[m * 5 + 3] = b.mvy[m]!;
    missiles[m * 5 + 4] = b.mteam[m]!;
  }
  const frame: Frame = {
    type: "frame",
    tick: b.tick,
    phase: b.phase,
    winner: b.winner,
    yielded: b.yielded,
    battleStartTick: b.battleStartTick,
    tickMs: TICK_MS / speed,
    rosterVersion: b.rosterVersion,
    target: b.hasTarget[PLAYER] ? { x: b.targetX[PLAYER], y: b.targetY[PLAYER] } : null,
    width: b.width,
    height: b.height,
    count: n,
    pos,
    team: b.team.slice(0, n),
    cls: b.cls.slice(0, n),
    alive: b.alive.slice(0, n),
    shots: Int32Array.from(shots),
    deaths: Int32Array.from(deaths),
    missiles,
    blasts: Float32Array.from(blasts),
    stock: { ...b.stock[PLAYER] },
    aliveCount: [b.aliveCount[0], b.aliveCount[1]],
    lastSeq,
  };
  shots.length = 0;
  deaths.length = 0;
  blasts.length = 0;
  self.postMessage(frame, [
    frame.pos.buffer, frame.team.buffer, frame.cls.buffer, frame.alive.buffer, frame.shots.buffer,
    frame.deaths.buffer, frame.missiles.buffer, frame.blasts.buffer,
  ]);
}
