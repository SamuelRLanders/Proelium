import { describe, expect, it } from "vitest";
import { ENEMY, HexSim, PLAYER, type ShipPlacement } from "./hexSim";
import { defaultFleet } from "./fleet";
import { ACTIONS, compileProgram, CONDITIONS, DEFAULT_PROGRAM, MAX_RULES, parseProgram, parsePrograms, type Programs } from "./programs";

describe("programs", () => {
  it("compiles rules to condition and action codes", () => {
    const c = compileProgram(DEFAULT_PROGRAM);
    expect([...c]).toEqual(DEFAULT_PROGRAM.flatMap((r) => [CONDITIONS.indexOf(r.when), ACTIONS.indexOf(r.do)]));
  });

  it("accepts valid programs and rejects anything else", () => {
    expect(parseProgram([{ when: "always", do: "orbitCenter" }])).toEqual([{ when: "always", do: "orbitCenter" }]);
    expect(parseProgram([])).toEqual([]);
    expect(parseProgram([{ when: "sometimes", do: "orbitCenter" }])).toBeNull();
    expect(parseProgram([{ when: "always", do: "dance" }])).toBeNull();
    expect(parseProgram([null])).toBeNull();
    expect(parseProgram("attack")).toBeNull();
    expect(parseProgram(Array.from({ length: MAX_RULES + 1 }, () => ({ when: "always", do: "attack" })))).toBeNull();
    expect(parsePrograms({ fighter: [], rammer: "x", drone: [] })).toEqual({ fighter: [] });
    expect(parsePrograms(null)).toEqual({});
  });

  describe("in the sim", () => {
    const C = { x: 1500 * (Math.sqrt(3) / 2), y: 1500 };
    const at = (team: number, classId: ShipPlacement["classId"], x: number, y: number): ShipPlacement => ({ team, classId, x, y });
    /** A player fighter with an enemy fighter in sight, 300 units off. */
    const duel = (programs: Programs) =>
      new HexSim({ seed: 1, radius: 1500, playerFleet: defaultFleet(), programs, ships: [at(PLAYER, "fighter", C.x, C.y), at(ENEMY, "fighter", C.x + 300, C.y)] });

    it("runs the default program when none is given", () => {
      const a = duel({});
      const b = duel({ fighter: DEFAULT_PROGRAM });
      for (let t = 0; t < 200; t++) {
        a.step();
        b.step();
      }
      expect([...b.x.subarray(0, 2), ...b.hp.subarray(0, 2)]).toEqual([...a.x.subarray(0, 2), ...a.hp.subarray(0, 2)]);
    });

    it("does the first rule that applies: a fighter told to circle the centre ignores the enemy", () => {
      const b = duel({ fighter: [{ when: "always", do: "orbitCenter" }, { when: "enemyInSight", do: "attack" }] });
      let fired = 0;
      for (let t = 0; t < 120; t++) {
        b.step();
        for (let k = 0; k < b.shots.length; k += 2) if (b.shots[k] === 0) fired++;
      }
      expect(fired).toBe(0);
      expect(b.hp[1]).toBe(20);
    });

    it("holds still when no rule applies", () => {
      const b = duel({ fighter: [{ when: "hasWaypoint", do: "orbitWaypoint" }] });
      for (let t = 0; t < 30; t++) b.step();
      expect([b.x[0], b.y[0]]).toEqual([C.x, C.y]);
    });

    it("circles the centre on orbitWaypoint with no waypoint set", () => {
      const a = duel({ fighter: [{ when: "always", do: "orbitWaypoint" }] });
      const b = duel({ fighter: [{ when: "always", do: "orbitCenter" }] });
      for (let t = 0; t < 60; t++) {
        a.step();
        b.step();
      }
      expect([a.x[0], a.y[0]]).toEqual([b.x[0], b.y[0]]);
    });
  });
});
