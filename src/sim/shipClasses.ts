/**
 * The record of ship classes: everything the battle sim needs to know about each hull.
 * Units: distances in world units, time in seconds (the sim converts to ticks), health and
 * damage in hit points. Visual shapes live in src/render/shipModels.ts, not here.
 */

export type ShipClassId = "drone" | "fighter" | "heavyFighter";

export type Attack =
  /** Flies into the target and deals damage on contact, destroying itself. */
  | { kind: "ram"; damage: number }
  /** Fires an instant-hit laser at targets within range. */
  | { kind: "laser"; damage: number; range: number; cooldown: number };

export interface ShipClass {
  id: ShipClassId;
  name: string;
  /** One-word battlefield role, shown in the UI. */
  role: string;
  description: string;
  /** Point cost of one group (see groupSize). */
  cost: number;
  /** Ships bought per purchase. Drones come in bundles of three. */
  groupSize: number;
  /** Hit points of each ship in the group. */
  health: number;
  /** Top speed, world units per second. */
  speed: number;
  /** How quickly the ship changes velocity toward where it wants to go, per second. Higher is nimbler. */
  agility: number;
  /** Collision and hit radius, world units. */
  radius: number;
  attack: Attack;
}

export const SHIP_CLASSES: Readonly<Record<ShipClassId, ShipClass>> = {
  drone: {
    id: "drone",
    name: "Drones",
    role: "Swarm",
    description: "A bundle of three mini drones that ram into enemies and destroy themselves on impact.",
    cost: 2,
    groupSize: 3,
    health: 5,
    speed: 150,
    agility: 4.5,
    radius: 2,
    attack: { kind: "ram", damage: 12 },
  },
  fighter: {
    id: "fighter",
    name: "Fighter",
    role: "Line",
    description: "The standard ship. Fast and cheap, firing short laser bursts.",
    cost: 3,
    groupSize: 1,
    health: 20,
    speed: 110,
    agility: 2.4,
    radius: 7,
    attack: { kind: "laser", damage: 4, range: 180, cooldown: 0.5 },
  },
  heavyFighter: {
    id: "heavyFighter",
    name: "Heavy Fighter",
    role: "Heavy",
    description: "A beefier fighter. Slower, tougher, with a stronger laser and longer reach.",
    cost: 5,
    groupSize: 1,
    health: 45,
    speed: 85,
    agility: 1.8,
    radius: 10,
    attack: { kind: "laser", damage: 7, range: 220, cooldown: 0.6 },
  },
};

/** Display and iteration order. */
export const SHIP_CLASS_IDS: readonly ShipClassId[] = ["drone", "fighter", "heavyFighter"];
