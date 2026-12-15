/// <reference lib="webworker" />
// Hosts the headless battle sim off the main thread. Steps it on a fixed timestep using the
// wall clock (fine here: timing only decides *when* ticks run, never what they compute), turns
// placement requests into inputs scheduled for the next tick, and posts a Frame after each batch.

import { Battle, PLAYER } from "../sim/battle";
import { TICK_RATE } from "../sim/constants";
import type { Frame, ToWorker } from "./protocol";

const TICK_MS = 1000 / TICK_RATE;
const MAX_STEPS_PER_LOOP = 4;
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;

/** Playback speed multiplier: only changes how often ticks run, never what they compute. */
let speed = 1;
let battle: Battle | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let last = 0;
let acc = 0;
let lastSeq = 0;
const shots: number[] = [];
const deaths: number[] = [];
const blasts: number[] = [];
const debrisAdded: number[] = [];
const debrisRemoved: number[] = [];
const debrisExpired: number[] = [];

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  switch (msg.type) {
    case "start":
      battle = new Battle(msg.setup);
      lastSeq = 0;
      acc = 0;
      last = performance.now();
      clearInterval(timer);
      timer = setInterval(loop, 1000 / 60);
      post();
      break;
    case "place":
      lastSeq = msg.seq;
      if (battle && battle.phase !== "over") {
        battle.queue({ tick: battle.tick, player: PLAYER, classId: msg.classId, x: msg.x, y: msg.y });
      }
      break;
    case "ready":
      lastSeq = msg.seq;
      if (battle && battle.phase === "deploy") battle.queue({ kind: "ready", tick: battle.tick, player: PLAYER });
      break;
    case "remove":
      lastSeq = msg.seq;
      if (battle && battle.phase === "deploy") {
        battle.queue({ kind: "remove", tick: battle.tick, player: PLAYER, x: msg.x, y: msg.y, radius: msg.radius });
      }
      break;
    case "target":
      lastSeq = msg.seq;
      if (battle && battle.phase === "battle") {
        battle.queue(
          msg.point
            ? { kind: "target", tick: battle.tick, player: PLAYER, x: msg.point.x, y: msg.point.y }
            : { kind: "clearTarget", tick: battle.tick, player: PLAYER },
        );
      }
      break;
    case "yield":
      lastSeq = msg.seq;
      if (battle && battle.phase === "battle") battle.queue({ kind: "yield", tick: battle.tick, player: PLAYER });
      break;
    case "speed":
      speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, msg.value));
      break;
    case "stop":
      clearInterval(timer);
      battle = null;
      break;
  }
};

function loop(): void {
  if (!battle) return;
  const now = performance.now();
  acc += now - last;
  last = now;
  const tickMs = TICK_MS / speed;
  let steps = 0;
  while (acc >= tickMs && steps < MAX_STEPS_PER_LOOP) {
    battle.step();
    shots.push(...battle.shots);
    deaths.push(...battle.deaths);
    blasts.push(...battle.blasts);
    for (const d of battle.debrisAdded) debrisAdded.push(d, battle.dx[d]!, battle.dy[d]!, battle.dr[d]!);
    debrisRemoved.push(...battle.debrisRemoved);
    debrisExpired.push(...battle.debrisExpired);
    acc -= tickMs;
    steps++;
  }
  if (steps === MAX_STEPS_PER_LOOP) acc = Math.min(acc, tickMs); // fell behind: slow down, don't spiral
  if (steps > 0) post();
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
    debrisAdded: Float32Array.from(debrisAdded),
    debrisRemoved: Int32Array.from(debrisRemoved),
    debrisExpired: Int32Array.from(debrisExpired),
    stock: { ...b.stock[PLAYER] },
    aliveCount: [b.aliveCount[0], b.aliveCount[1]],
    lastSeq,
  };
  shots.length = 0;
  deaths.length = 0;
  blasts.length = 0;
  debrisAdded.length = 0;
  debrisRemoved.length = 0;
  debrisExpired.length = 0;
  self.postMessage(frame, [
    frame.pos.buffer, frame.team.buffer, frame.cls.buffer, frame.alive.buffer, frame.shots.buffer,
    frame.deaths.buffer, frame.missiles.buffer, frame.blasts.buffer, frame.debrisAdded.buffer, frame.debrisRemoved.buffer,
    frame.debrisExpired.buffer,
  ]);
}
