/// <reference lib="webworker" />
// Hosts the headless sim off the main thread. Steps the world on a fixed timestep using the
// wall clock (fine here: timing only decides *when* ticks run, never what they compute), turns
// requests from the UI into inputs scheduled for the next tick, and posts a Frame of the shown
// hex (the one the flagship is in) after each batch.

import { makeArena } from "../sim/arena";
import { TICK_RATE } from "../sim/constants";
import { PLAYER, type Input } from "../sim/hexSim";
import { sameHex, type HexCoord } from "../sim/map";
import { SHIP_CLASS_IDS, SHIP_CLASSES } from "../sim/shipClasses";
import { HOME, World, type HexInput } from "../sim/world";
import type { Frame, SavedMessage, ToWorker } from "./protocol";

const TICK_MS = 1000 / TICK_RATE;
const MAX_STEPS_PER_LOOP = 4;
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;

/** Playback speed multiplier: only changes how often ticks run, never what they compute. */
let speed = 1;
/** No ticks run while paused. */
let paused = false;
let world: World | null = null;
/** The hex the renderer shows: the flagship's, or while it has none, the last one it was in. */
let shownAt: HexCoord = HOME;
let timer: ReturnType<typeof setInterval> | undefined;
let last = 0;
let acc = 0;
let lastSeq = 0;
/** The steering the UI wants, and the steering last passed on to the sim. */
const steerWanted = { dx: 0, dy: 0 };
const steerSent = { dx: 0, dy: 0 };
const shots: number[] = [];
const deaths: number[] = [];
const rams: number[] = [];
const blasts: number[] = [];

/** A hex input before it's given a tick and a hex. */
type Untimed<T> = T extends unknown ? Omit<T, "tick"> : never;

/** Schedules a hex input for the shown hex at the next tick. */
function send(input: Untimed<Input>): void {
  world!.queue({ ...input, tick: world!.tick, to: shownAt } as HexInput);
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  switch (msg.type) {
    case "start":
      begin(new World(msg.setup));
      break;
    case "load":
      try {
        begin(World.load(msg.save));
      } catch (err) {
        console.error(err);
      }
      break;
    case "save": {
      const reply: SavedMessage = { type: "saved", id: msg.id, save: world ? world.save() : null };
      self.postMessage(reply);
      break;
    }
    case "waypoint":
      lastSeq = msg.seq;
      if (world) {
        send(
          msg.point
            ? { kind: "waypoint", player: PLAYER, x: msg.point.x, y: msg.point.y }
            : { kind: "clearWaypoint", player: PLAYER },
        );
      }
      break;
    case "mark":
      lastSeq = msg.seq;
      if (world) send(msg.gid === null ? { kind: "clearMark", player: PLAYER } : { kind: "mark", player: PLAYER, gid: msg.gid });
      break;
    case "move":
      world?.queue({ to: "world", kind: "move", tick: world.tick, player: PLAYER, from: msg.from, dest: msg.dest, ships: msg.ships });
      break;
    case "recall":
      world?.queue({ to: "world", kind: "recall", tick: world.tick, player: PLAYER, from: msg.from });
      break;
    case "refine":
      world?.queue({ to: msg.at, kind: "refine", tick: world.tick, player: PLAYER, material: msg.material });
      break;
    case "build":
      world?.queue({ to: "world", kind: "build", tick: world.tick, player: PLAYER, classId: msg.classId });
      break;
    case "debugBots":
      world?.queue({ to: "world", kind: "debugBots", tick: world.tick, player: PLAYER, at: msg.at, points: msg.points });
      break;
    case "recover":
      world?.queue({ to: "world", kind: "recover", tick: world.tick, player: PLAYER, at: msg.at });
      break;
    case "steer":
      steerWanted.dx = msg.dx;
      steerWanted.dy = msg.dy;
      break;
    case "pause":
      paused = msg.paused;
      // Time spent paused doesn't count toward the next ticks.
      last = performance.now();
      acc = 0;
      break;
    case "speed":
      speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, msg.value));
      break;
    case "stop":
      clearInterval(timer);
      world = null;
      break;
  }
};

/** Starts running `w`: a new game or a loaded one. */
function begin(w: World): void {
  world = w;
  const f = w.flagshipHex();
  shownAt = f ? w.coordOf(f) : w.flagshipAt;
  lastSeq = 0;
  paused = false;
  steerWanted.dx = steerSent.dx = w.steer[PLAYER][0];
  steerWanted.dy = steerSent.dy = w.steer[PLAYER][1];
  shots.length = deaths.length = rams.length = blasts.length = 0;
  acc = 0;
  last = performance.now();
  clearInterval(timer);
  timer = setInterval(loop, 1000 / 60);
  post();
}

function loop(): void {
  if (!world || paused) return;
  const now = performance.now();
  acc += now - last;
  last = now;
  const tickMs = TICK_MS / speed;
  let steps = 0;
  while (acc >= tickMs && steps < MAX_STEPS_PER_LOOP) {
    // Steering changes with every pointer move: pass on only the latest, at most once a tick.
    if (steerWanted.dx !== steerSent.dx || steerWanted.dy !== steerSent.dy) {
      steerSent.dx = steerWanted.dx;
      steerSent.dy = steerWanted.dy;
      world.queue({ to: "world", kind: "steer", tick: world.tick, player: PLAYER, dx: steerSent.dx, dy: steerSent.dy });
    }
    world.step();
    // Follow the flagship into whatever hex it's in now. Events from the old hex don't carry over.
    const flagshipHex = world.flagshipHex();
    if (flagshipHex) {
      const at = world.coordOf(flagshipHex);
      if (!sameHex(at, shownAt)) {
        shownAt = at;
        shots.length = deaths.length = rams.length = blasts.length = 0;
      }
    }
    const b = world.hexAt(shownAt);
    if (b) {
      shots.push(...b.shots);
      deaths.push(...b.deaths);
      rams.push(...b.rams);
      blasts.push(...b.blasts);
    }
    acc -= tickMs;
    steps++;
  }
  if (steps === MAX_STEPS_PER_LOOP) acc = Math.min(acc, tickMs); // fell behind: slow down, don't spiral
  if (steps > 0) post();
}

function post(): void {
  const w = world!;
  const b = w.hexAt(shownAt);
  const arena = b?.arena ?? makeArena(w.radius);
  const n = b ? b.count : 0;
  const pos = new Float32Array(n * 4);
  const charge = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const cap = SHIP_CLASSES[SHIP_CLASS_IDS[b!.cls[i]!]!]!.charge ?? 0;
    charge[i] = cap > 0 ? Math.round((255 * b!.charge[i]!) / cap) : 255;
    pos[i * 4] = b!.x[i]!;
    pos[i * 4 + 1] = b!.y[i]!;
    pos[i * 4 + 2] = b!.hx[i]!;
    pos[i * 4 + 3] = b!.hy[i]!;
  }
  const frame: Frame = {
    type: "frame",
    tick: w.tick,
    hex: { q: shownAt.q, r: shownAt.r },
    battle: b?.battle ?? false,
    tickMs: TICK_MS / speed,
    waypoint: b?.hasWaypoint[PLAYER] ? { x: b.waypointX[PLAYER], y: b.waypointY[PLAYER] } : null,
    mark: b ? b.mark[PLAYER] : -1,
    radius: arena.radius,
    width: arena.width,
    height: arena.height,
    count: n,
    pos,
    team: b ? b.team.slice(0, n) : new Uint8Array(0),
    gid: b ? b.gid.slice(0, n) : new Int32Array(0),
    cls: b ? b.cls.slice(0, n) : new Uint8Array(0),
    alive: b ? b.alive.slice(0, n) : new Uint8Array(0),
    charge,
    shots: Int32Array.from(shots),
    deaths: Float32Array.from(deaths),
    rams: Float32Array.from(rams),
    blasts: Float32Array.from(blasts),
    aliveCount: b ? [b.aliveCount[0], b.aliveCount[1]] : [0, 0],
    flagship: b ? b.flagship[PLAYER] : -1,
    lastSeq,
    world: w.summary(),
    bodies: (b?.bodies ?? w.knownBodies(shownAt) ?? []).map(({ id, kind, type, x, y, radius, amount, total }) => ({
      id, kind, type, x, y, radius, amount, total,
    })),
  };
  shots.length = 0;
  deaths.length = 0;
  rams.length = 0;
  blasts.length = 0;
  self.postMessage(frame, [
    frame.pos.buffer, frame.team.buffer, frame.gid.buffer, frame.cls.buffer, frame.alive.buffer, frame.charge.buffer, frame.shots.buffer,
    frame.deaths.buffer, frame.rams.buffer, frame.blasts.buffer,
  ]);
}
