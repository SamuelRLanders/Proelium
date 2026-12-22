import { describe, expect, it } from "vitest";
import { defaultFleet, emptyFleet } from "./fleet";
import { ENEMY, PLAYER, stateHash } from "./hexSim";
import type { HexCoord } from "./map";
import { HOME, RECOVERY_TICKS, World, type HexInput, type ScheduledInput, type WorldSetup } from "./world";

const EAST = { q: 1, r: 0 };
const FAR = { q: 3, r: -2 };

/** Small arenas, so the flagship crosses one in a few seconds. */
// Moves are free here: these tests are about where ships go, not what moving costs (economy.test.ts).
const setup = (over: Partial<WorldSetup> = {}): WorldSetup => ({ seed: 5, radius: 600, playerFleet: defaultFleet(), moveEnergy: 0, ...over });
/** The player's fleet at home, and a lone enemy fighter in a far hex. */
const withFar = () => setup({ ships: [{ at: FAR, ships: [{ team: ENEMY, classId: "fighter", x: 500, y: 600 }] }] });

const fighterAt = (x: number, y: number) => ({ team: PLAYER, classId: "fighter" as const, x, y });
const waypoint = (to: HexCoord, tick: number, x: number, y: number): HexInput => ({ to, kind: "waypoint", tick, player: PLAYER, x, y });
const steer = (tick: number, dx: number, dy: number): ScheduledInput => ({ to: "world", kind: "steer", tick, player: PLAYER, dx, dy });

function run(s: WorldSetup, inputs: ScheduledInput[], ticks: number): World {
  const w = new World(s);
  for (const input of inputs) w.queue(input);
  for (let t = 0; t < ticks; t++) w.step();
  return w;
}

/** Steps until the flagship is in hex `at` (or gives up after `maxTicks`). */
function flyTo(w: World, at: HexCoord, maxTicks = 600): void {
  for (let t = 0; t < maxTicks && !((w.hexAt(at)?.flagship[PLAYER] ?? -1) >= 0); t++) w.step();
}

describe("World", () => {
  it("starts with the player's fleet in formation around the flagship at home", () => {
    const w = new World(setup());
    expect(w.coords).toEqual([HOME]);
    const home = w.hexAt(HOME)!;
    expect(home.flagship[PLAYER]).toBe(0);
    expect(home.aliveCount).toEqual([41, 0]);
    expect(w.flagshipHex()).toBe(home);
  });

  it("places extra ships in other hexes, and routes each input to the hex it's addressed to", () => {
    const s = setup({ ships: [{ at: EAST, ships: [fighterAt(500, 600)] }] });
    const w = run(s, [waypoint(HOME, 0, 100, 900), waypoint(EAST, 1, 300, 700)], 5);
    expect(w.coords).toEqual([HOME, EAST]);
    const home = w.hexAt(HOME)!, east = w.hexAt(EAST)!;
    expect([home.waypointX[PLAYER], home.waypointY[PLAYER]]).toEqual([100, 900]);
    expect([east.waypointX[PLAYER], east.waypointY[PLAYER]]).toEqual([300, 700]);
    expect(w.inputLog).toHaveLength(2);
    for (const h of w.hexes) expect(h.tick).toBe(5);
  });

  it("drops inputs for a hex that isn't simulated", () => {
    const w = run(setup(), [waypoint({ q: 5, r: 5 }, 0, 100, 100)], 5);
    expect(w.inputLog).toHaveLength(0);
  });

  it("carries the flagship into the neighbouring hex it flies into, with its steering", () => {
    const w = run(setup(), [steer(0, 1, 0)], 0);
    flyTo(w, EAST);
    const east = w.hexAt(EAST)!, home = w.hexAt(HOME)!;
    expect(east.flagship[PLAYER]).toBeGreaterThanOrEqual(0);
    expect(home.flagship[PLAYER]).toBe(-1);
    expect(home.aliveCount[PLAYER]).toBe(40); // the fleet stays behind
    expect(w.flagshipHex()).toBe(east);
    expect([east.steerX[PLAYER], east.steerY[PLAYER]]).toEqual([1, 0]);
    // It came in on the left-hand edge, and keeps going.
    const f = east.flagship[PLAYER];
    expect(east.x[f]).toBeLessThan(40);
    expect(east.vx[f]).toBeGreaterThan(3);
    expect(east.tick).toBe(w.tick);
    expect([w.registry.hexOf(east.gid[f]!), w.registry.slotOf(east.gid[f]!)]).toEqual([east.hexId, f]);
  });

  it("stops simulating a hex once it's empty, and starts it afresh when ships come back", () => {
    const w = run(setup({ playerFleet: emptyFleet() }), [steer(0, 1, 0)], 0);
    flyTo(w, EAST);
    expect(w.coords).toEqual([EAST]); // home was left empty
    w.queue(steer(w.tick, -1, 0));
    flyTo(w, HOME);
    expect(w.coords).toEqual([HOME]);
    expect(w.hexAt(HOME)!.hexId).toBe(2); // a new arena, with a new id
  });

  it("gives ships in different hexes different global ids", () => {
    const w = run(withFar(), [], 50);
    const ids = w.hexes.flatMap((h) => Array.from(h.gid.subarray(0, h.count)));
    expect(new Set(ids).size).toBe(ids.length);
    for (const h of w.hexes) {
      for (let i = 0; i < h.count; i++) {
        if (h.alive[i]) expect([w.registry.hexOf(h.gid[i]!), w.registry.slotOf(h.gid[i]!)]).toEqual([h.hexId, i]);
      }
    }
  });

  it("logs only steering that changes something", () => {
    const w = run(setup(), [steer(0, 0, 0), steer(0, 2, 0), steer(1, 5, 0), steer(2, 0, NaN)], 5);
    expect(w.inputLog).toEqual([steer(0, 2, 0)]);
    expect(w.steer[PLAYER]).toEqual([1, 0]);
  });

  it("replays exactly from the setup and its input log", () => {
    const inputs: ScheduledInput[] = [
      steer(0, 1, 0),
      waypoint(HOME, 10, 300, 500),
      steer(200, 0.5, -1),
      { to: FAR, kind: "clearWaypoint", tick: 5, player: PLAYER }, // ignored: no waypoint there
      steer(400, -1, 0),
    ];
    const a = run(withFar(), inputs, 700);
    const b = run(withFar(), a.inputLog, 700);
    expect(a.inputLog.map((i) => i.kind)).toEqual(["steer", "waypoint", "steer", "steer"]);
    expect(a.coords.length).toBeGreaterThan(2); // the flagship went somewhere
    expect(b.coords).toEqual(a.coords);
    expect(b.hexes.map(stateHash)).toEqual(a.hexes.map(stateHash));
  });

  describe("moves", () => {
    const move = (tick: number, from: HexCoord, dest: HexCoord, ships: Record<string, number> | null): ScheduledInput =>
      ({ to: "world", kind: "move", tick, player: PLAYER, from, dest, ships });
    const fleetIn = (w: World, at: HexCoord) => {
      const h = w.hexAt(at);
      const n = { fighter: 0, rammer: 0, flagship: 0 };
      if (h) for (let i = 0; i < h.count; i++) if (h.alive[i] && h.team[i] === PLAYER) n[(["flagship", "fighter", "rammer"] as const)[h.cls[i]!]!]++;
      return n;
    };

    it("sends the ships asked for to the neighbouring hex, nearest to the edge first", () => {
      const w = new World(setup());
      const home = w.hexAt(HOME)!;
      // The 10 fighters nearest the east edge.
      const near = Array.from({ length: home.count }, (_, i) => i)
        .filter((i) => home.cls[i] === 1)
        .sort((a, b) => home.x[b]! - home.x[a]! || a - b)
        .slice(0, 10)
        .map((i) => home.gid[i]!);
      w.queue(move(0, HOME, EAST, { fighter: 10, rammer: 2 }));
      w.step();
      const sent = Array.from({ length: home.count }, (_, i) => i).filter((i) => home.exitEdge[i] === 0);
      expect(sent).toHaveLength(12);
      for (const gid of near) expect(home.exitEdge[w.registry.slotOf(gid)]).toBe(0);
      for (let t = 0; t < 30 * 10; t++) w.step();
      expect(fleetIn(w, EAST)).toEqual({ fighter: 10, rammer: 2, flagship: 0 });
      expect(fleetIn(w, HOME)).toEqual({ fighter: 20, rammer: 8, flagship: 1 });
    });

    it("sends everything but the flagship when no counts are given, and all there are when asked for more", () => {
      const w = run(setup(), [move(0, HOME, { q: 0, r: -1 }, null), move(0, HOME, EAST, { fighter: 999 })], 30 * 10);
      expect(fleetIn(w, EAST)).toEqual({ fighter: 30, rammer: 0, flagship: 0 }); // redirected
      expect(fleetIn(w, { q: 0, r: -1 })).toEqual({ fighter: 0, rammer: 10, flagship: 0 });
      expect(fleetIn(w, HOME)).toEqual({ fighter: 0, rammer: 0, flagship: 1 });
      expect(w.inputLog).toHaveLength(2);
    });

    it("recalls ships still on their way", () => {
      const w = run(setup(), [move(0, HOME, EAST, null), { to: "world", kind: "recall", tick: 30, player: PLAYER, from: HOME }], 30 * 10);
      expect(fleetIn(w, HOME)).toEqual({ fighter: 30, rammer: 10, flagship: 1 });
      expect(w.coords).toEqual([HOME]);
    });

    it("ignores moves to a hex that isn't next door, from an empty hex, or of no ships", () => {
      const w = run(setup(), [
        move(0, HOME, { q: 2, r: 0 }, null),
        move(0, EAST, HOME, null),
        move(0, HOME, EAST, { fighter: 0, rammer: -3 }),
        move(0, HOME, EAST, {}),
        { to: "world", kind: "recall", tick: 0, player: PLAYER, from: HOME }, // nothing to recall
      ], 5);
      expect(w.inputLog).toEqual([]);
    });
  });

  describe("connection", () => {
    it("connects hexes next to each other back to the flagship, and cuts off the rest", () => {
      const s = setup({
        ships: [
          { at: EAST, ships: [fighterAt(500, 600)] },
          { at: { q: 2, r: 0 }, ships: [fighterAt(500, 600)] }, // linked through EAST
          { at: { q: -2, r: 0 }, ships: [fighterAt(500, 600)] }, // nothing in between
          { at: FAR, ships: [{ team: ENEMY, classId: "fighter", x: 500, y: 600 }] },
        ],
      });
      const w = new World(s);
      expect(w.heldHexes()).toEqual([HOME, EAST, { q: 2, r: 0 }]);
      expect(w.isConnected({ q: -2, r: 0 })).toBe(false);
      expect(w.isConnected(FAR)).toBe(false);
      // A cut-off hex takes no orders.
      w.queue(waypoint({ q: -2, r: 0 }, 0, 100, 100));
      w.queue({ to: "world", kind: "move", tick: 0, player: PLAYER, from: { q: -2, r: 0 }, dest: { q: -1, r: 0 }, ships: null });
      w.step();
      expect(w.inputLog).toEqual([]);
    });

    it("cuts off the fleet when the flagship flies two hexes away, and reconnects it when it comes back", () => {
      const w = run(setup(), [steer(0, 1, 0)], 0);
      flyTo(w, EAST);
      expect(w.isConnected(HOME)).toBe(true);
      flyTo(w, { q: 2, r: 0 });
      expect(w.isConnected(HOME)).toBe(false);
      w.queue(steer(w.tick, -1, 0));
      flyTo(w, EAST);
      expect(w.isConnected(HOME)).toBe(true);
    });
  });

  describe("phases", () => {
    it("advances once the whole fleet has left the hexes it held when the phase began", () => {
      const w = run(setup(), [{ to: "world", kind: "move", tick: 0, player: PLAYER, from: HOME, dest: EAST, ships: null }], 30 * 10);
      expect(w.phase).toBe(1); // the flagship is still at home
      expect(w.phaseHexes).toEqual([HOME]);
      w.queue(steer(w.tick, 1, 0));
      flyTo(w, EAST);
      expect(w.phase).toBe(2);
      expect(w.phaseHexes).toEqual([EAST]);
      expect(w.phaseStartTick).toBe(w.tick);
    });

    it("doesn't count fleets swapping hexes the player already held", () => {
      const s = setup({ ships: [{ at: EAST, ships: Array.from({ length: 5 }, (_, k) => fighterAt(400 + k * 30, 600)) }] });
      const swap: ScheduledInput[] = [
        { to: "world", kind: "move", tick: 0, player: PLAYER, from: HOME, dest: EAST, ships: null },
        { to: "world", kind: "move", tick: 0, player: PLAYER, from: EAST, dest: HOME, ships: null },
      ];
      const w = run(s, swap, 30 * 15);
      expect(w.hexAt(EAST)!.aliveCount[PLAYER]).toBe(40);
      expect(w.phase).toBe(1);
    });

    it("doesn't count ships that are cut off", () => {
      // Leave 5 fighters at home, take the rest two hexes away: home is cut off, so the phase advances.
      const w = run(setup(), [{ to: "world", kind: "move", tick: 0, player: PLAYER, from: HOME, dest: EAST, ships: { fighter: 25, rammer: 10 } }], 30 * 10);
      w.queue({ to: "world", kind: "move", tick: w.tick, player: PLAYER, from: EAST, dest: { q: 2, r: 0 }, ships: null });
      w.queue(steer(w.tick, 1, 0));
      flyTo(w, { q: 2, r: 0 }, 1200);
      for (let t = 0; t < 30 * 10; t++) w.step();
      expect(w.hexAt(HOME)!.aliveCount[PLAYER]).toBe(5);
      expect(w.isConnected(HOME)).toBe(false);
      expect(w.phase).toBe(2);
    });
  });

  describe("flagship recovery", () => {
    /** A lone flagship at home, swarmed by enemy fighters; `extra` adds more ships elsewhere. */
    const ambush = (extra: WorldSetup["ships"] = []) =>
      setup({
        playerFleet: emptyFleet(),
        ships: [
          { at: HOME, ships: Array.from({ length: 30 }, (_, k) => ({ team: ENEMY, classId: "fighter" as const, x: 450 + (k % 6) * 30, y: 450 + Math.floor(k / 6) * 30 })) },
          ...extra,
        ],
      });
    const recover = (tick: number, at: HexCoord): ScheduledInput => ({ to: "world", kind: "recover", tick, player: PLAYER, at });
    /** Steps until the flagship has been destroyed. */
    function untilLost(w: World): void {
      for (let t = 0; t < 30 * 60 && w.flagshipLostTick < 0; t++) w.step();
      expect(w.flagshipLostTick).toBeGreaterThanOrEqual(0);
    }

    it("lets the player bring it back in a hex they still hold, once it has been gone 10 s", () => {
      const w = new World(ambush([{ at: EAST, ships: [fighterAt(600, 600)] }]));
      untilLost(w);
      expect(w.isConnected(EAST)).toBe(false); // no flagship, no contact
      expect(w.summary().hexes).toEqual([{ at: EAST, connected: false, ships: null, energy: null, materials: null, raw: null, refineTarget: null, lowCharge: null, depleted: null, outbound: null, enemies: null, battle: false, flagship: false }]);
      const lost = w.flagshipLostTick;
      expect(w.summary().recoverIn).toBe(lost + RECOVERY_TICKS - w.tick);

      w.queue(recover(w.tick, EAST)); // too soon
      w.step();
      expect(w.flagshipHex()).toBeUndefined();
      while (w.tick < lost + RECOVERY_TICKS) w.step();
      expect(w.summary().recoverIn).toBe(0);
      w.queue(recover(w.tick, HOME)); // the player has no ships there
      w.queue(recover(w.tick, { q: 4, r: 4 })); // nor there
      w.queue(recover(w.tick, EAST));
      w.step();

      const east = w.hexAt(EAST)!;
      expect(w.flagshipHex()).toBe(east);
      expect(east.aliveCount[PLAYER]).toBe(2);
      expect(w.flagshipLostTick).toBe(-1);
      expect(w.isConnected(EAST)).toBe(true);
      expect(w.summary().recoverIn).toBe(-1);
      expect(w.inputLog.filter((i) => i.to === "world" && i.kind === "recover")).toHaveLength(1);
      // The new flagship has a new global id.
      expect(east.gid[east.flagship[PLAYER]]).toBe(32); // ids 0 to 31 went to the ships placed at the start
    });

    it("recovers by itself in the nearest empty hex when the player has no ships left", () => {
      const w = new World(ambush());
      untilLost(w);
      const lost = w.flagshipLostTick;
      while (w.tick < lost + RECOVERY_TICKS) w.step();
      expect(w.flagshipHex()).toBeUndefined();
      w.step();
      const hex = w.flagshipHex()!;
      expect(w.coordOf(hex)).toEqual({ q: 0, r: -1 }); // home still has the enemy in it
      expect(hex.aliveCount).toEqual([1, 0]);
      expect(w.isConnected({ q: 0, r: -1 })).toBe(true);
    });
  });

  it("summarizes the hexes the player holds", () => {
    const s = setup({ ships: [{ at: EAST, ships: [fighterAt(600, 600), { team: ENEMY, classId: "rammer", x: 700, y: 600 }] }] });
    const sum = run(s, [{ to: "world", kind: "move", tick: 0, player: PLAYER, from: HOME, dest: EAST, ships: { rammer: 4 } }], 1).summary();
    expect(sum.phase).toBe(1);
    expect(sum.recoverIn).toBe(-1);
    expect(sum.phaseHexes).toEqual([HOME, EAST]);
    expect(sum.hexes).toEqual([
      { at: HOME, connected: true, ships: { fighter: 30, rammer: 10 }, energy: 0, materials: [0, 0, 0, 0, 0], raw: 0, refineTarget: null, lowCharge: 0, depleted: 0, outbound: [4, 0, 0, 0, 0, 0], enemies: 0, battle: false, flagship: true },
      { at: EAST, connected: true, ships: { fighter: 1 }, energy: 0, materials: [0, 0, 0, 0, 0], raw: 0, refineTarget: null, lowCharge: 0, depleted: 0, outbound: [0, 0, 0, 0, 0, 0], enemies: 1, battle: true, flagship: false },
    ]);
  });

  it("rejects inputs for past ticks", () => {
    const w = run(setup(), [], 3);
    expect(() => w.queue(waypoint(HOME, 2, 0, 0))).toThrow();
  });
});
