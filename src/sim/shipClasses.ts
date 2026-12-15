/**
 * The record of ship classes: everything the battle sim needs to know about each hull.
 * Units: distances in world units, time in seconds (the sim converts to ticks), health and
 * damage in hit points. Visual shapes live in src/render/shipModels.ts, not here.
 */

export type ShipClassId = "drone" | "interceptor" | "fighter" | "heavyFighter" | "missileBoat" | "frigate";

export type Attack =
  /** Flies into the target and deals damage on contact, destroying itself. */
  | { kind: "ram"; damage: number }
  /** Fires an instant-hit laser at targets within range. */
  | { kind: "laser"; damage: number; range: number; cooldown: number }
  /**
   * Launches a homing missile at the target. It flies at `speed` toward the target (or where
   * the target died) and explodes there, damaging every enemy within `splash`.
   */
  | { kind: "missile"; damage: number; range: number; cooldown: number; speed: number; splash: number };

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
    speed: 160,
    agility: 4.5,
    radius: 2,
    attack: { kind: "ram", damage: 12 },
  },
  interceptor: {
    id: "interceptor",
    name: "Interceptor",
    role: "Screen",
    description: "Very fast and fragile, with a short-range rapid-fire laser. Shreds drone swarms.",
    cost: 2,
    groupSize: 1,
    health: 10,
    speed: 190,
    agility: 5,
    radius: 5,
    attack: { kind: "laser", damage: 3, range: 90, cooldown: 0.3 },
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
    speed: 80,
    agility: 1.8,
    radius: 10,
    attack: { kind: "laser", damage: 7, range: 220, cooldown: 0.6 },
  },
  missileBoat: {
    id: "missileBoat",
    name: "Missile Boat",
    role: "Artillery",
    description: "Fires homing missiles that explode on impact, hurting everything nearby. Punishes tight clusters.",
    cost: 6,
    groupSize: 1,
    health: 30,
    speed: 62,
    agility: 1.6,
    radius: 8,
    attack: { kind: "missile", damage: 10, range: 260, cooldown: 2, speed: 220, splash: 22 },
  },
  frigate: {
    id: "frigate",
    name: "Frigate",
    role: "Capital",
    description: "Slow and heavily armored. Its long-range heavy laser outranges every other ship.",
    cost: 8,
    groupSize: 1,
    health: 110,
    speed: 36,
    agility: 1,
    radius: 12,
    attack: { kind: "laser", damage: 15, range: 300, cooldown: 1.5 },
  },
};

/** Display and iteration order (also the battle hotkeys 1-6). */
export const SHIP_CLASS_IDS: readonly ShipClassId[] = ["drone", "interceptor", "fighter", "heavyFighter", "missileBoat", "frigate"];
