import { FLEET_CLASS_IDS, type FleetClassId } from "./shipClasses";

/**
 * Ship behavior as rule lists: a program is an ordered list of if-then rules, and each tick a
 * ship does the action of the first rule whose condition holds. With no rule matching, it holds
 * still. Programs are per ship class for now (later: per squadron or ship, attached to global ids).
 *
 * Every class runs DEFAULT_PROGRAM unless the setup gives it another one. Programs are plain data
 * (strings), so they're saved with a replay's setup; the sim compiles them to small codes.
 */

/** When a rule applies. */
export type Condition =
  /** The ship sees an enemy (within detection range). */
  | "enemyInSight"
  /** Its side has set a waypoint. */
  | "hasWaypoint"
  /**
   * It's low on charge (below 30%; it stays "low" until it's full again) and there's a charging
   * dock of its side in the hex.
   */
  | "lowCharge"
  | "always";

/** What a ship does. */
export type Action =
  /** Attack the enemy it sees, in its class's way (lasers circle at range, rammers charge). Without one, hold still. */
  | "attack"
  /** Circle its side's waypoint, or the centre if there's none. */
  | "orbitWaypoint"
  /** Circle the centre of the hex. */
  | "orbitCenter"
  /**
   * Harvesters: circle the nearest body in the hex that still holds what the class collects, and
   * collect it into a depot here. With nothing to harvest, circle the centre.
   */
  | "harvest"
  /** Fly to the nearest charging dock of its side and stay by it until it's charged. */
  | "recharge"
  /**
   * Hold a spot of its own near its side's waypoint (or the centre if there's none) and stay
   * there: a still base that ships coming to dock or deliver can reach.
   */
  | "station";

export interface Rule {
  when: Condition;
  do: Action;
}

export type Program = readonly Rule[];

export const CONDITIONS: readonly Condition[] = ["enemyInSight", "hasWaypoint", "always", "lowCharge"];
export const ACTIONS: readonly Action[] = ["attack", "orbitWaypoint", "orbitCenter", "harvest", "recharge", "station"];

/** Rules a program may have at most. */
export const MAX_RULES = 16;

/** Recharge when low; attack an enemy in sight; otherwise circle the waypoint, or else the centre. */
export const DEFAULT_PROGRAM: Program = [
  { when: "lowCharge", do: "recharge" },
  { when: "enemyInSight", do: "attack" },
  { when: "hasWaypoint", do: "orbitWaypoint" },
  { when: "always", do: "orbitCenter" },
];

/**
 * Unarmed ships keep out of fights by default and hold still by the waypoint, or else the centre.
 * Still, not circling: a dock or depot circling as fast as the ships that need it can't be caught.
 */
const STAY_PROGRAM: Program = [
  { when: "lowCharge", do: "recharge" },
  { when: "always", do: "station" },
];

/** Classes whose default isn't DEFAULT_PROGRAM. */
export const CLASS_DEFAULT_PROGRAMS: Partial<Record<FleetClassId, Program>> = {
  solarHarvester: [
    { when: "lowCharge", do: "recharge" },
    { when: "always", do: "harvest" },
  ],
  solarDepot: STAY_PROGRAM,
  chargingDock: STAY_PROGRAM,
  materialHarvester: [
    { when: "lowCharge", do: "recharge" },
    { when: "always", do: "harvest" },
  ],
  materialDepot: STAY_PROGRAM,
  refinery: STAY_PROGRAM,
};

/** Programs for some classes; the rest run their class's default. */
export type Programs = Partial<Record<FleetClassId, Program>>;

/** A program as codes: condition and action indices (into CONDITIONS, ACTIONS), interleaved. */
export type CompiledProgram = Uint8Array;

export function compileProgram(program: Program): CompiledProgram {
  const out = new Uint8Array(program.length * 2);
  program.forEach((r, k) => {
    out[k * 2] = CONDITIONS.indexOf(r.when);
    out[k * 2 + 1] = ACTIONS.indexOf(r.do);
  });
  return out;
}

/** Checks an untrusted program: a list of at most MAX_RULES known rules, else null. */
export function parseProgram(raw: unknown): Program | null {
  if (!Array.isArray(raw) || raw.length > MAX_RULES) return null;
  const rules: Rule[] = [];
  for (const r of raw as unknown[]) {
    if (typeof r !== "object" || r === null) return null;
    const { when, do: act } = r as Record<string, unknown>;
    if (!CONDITIONS.includes(when as Condition) || !ACTIONS.includes(act as Action)) return null;
    rules.push({ when: when as Condition, do: act as Action });
  }
  return rules;
}

/** Checks untrusted programs, keeping the valid ones for known classes. */
export function parsePrograms(raw: unknown): Programs {
  const out: Programs = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const id of FLEET_CLASS_IDS) {
    const p = parseProgram((raw as Record<string, unknown>)[id]);
    if (p) out[id] = p;
  }
  return out;
}
