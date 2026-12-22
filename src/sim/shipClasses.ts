import type { Material } from "./bodies";

/**
 * The record of ship classes: everything the sim needs to know about each hull.
 * Units: distances in world units, time in seconds (the sim converts to ticks), health and
 * damage in hit points. Visual shapes live in src/render/shipModels.ts, not here.
 * The numbers are first guesses, to be tuned in playtests.
 */

export type ShipClassId =
  | "flagship" | "fighter" | "rammer"
  | "solarHarvester" | "solarDepot" | "chargingDock" | "materialHarvester" | "materialDepot" | "refinery";

/** Classes a fleet can be built from (the flagship is unique and not built). */
export type FleetClassId = Exclude<ShipClassId, "flagship">;

export type Attack =
  /**
   * Flies into the target and hits it on contact, taking `selfDamage` itself, then bounces off
   * and veers away for `cooldown` seconds before the next run.
   */
  | { kind: "ram"; damage: number; selfDamage: number; cooldown: number }
  /** Fires an instant-hit laser at targets within range. */
  | { kind: "laser"; damage: number; range: number; cooldown: number }
  /** Unarmed: functional ships. */
  | { kind: "none" };

export interface ShipClass {
  id: ShipClassId;
  name: string;
  /** One-word battlefield role, shown in the UI. */
  role: string;
  description: string;
  /** Point cost of one ship (0 for the flagship, which isn't built). */
  cost: number;
  /** Hit points. */
  health: number;
  /** Top speed, world units per second. */
  speed: number;
  /** How quickly the ship changes velocity toward where it wants to go, per second. Higher is nimbler. */
  agility: number;
  /** Collision and hit radius, world units. */
  radius: number;
  attack: Attack;
  /** Collects from a body in its hex, per second: solar energy from a star, or a planet's raw mix. */
  harvest?: { from: "star" | "planet"; rate: number };
  /** Holds this much of something: energy, or materials (refined stock plus one raw mix, together). */
  storage?: { of: "energy" | "materials"; capacity: number };
  /** Refineries: raw material refined per second. */
  refine?: { rate: number };
  /**
   * Charge it holds when full, in seconds of base drain (see hexSim.ts). Every ship but the
   * flagship has charge.
   */
  charge?: number;
  /** Charging docks: how many ships it charges at once, charge given per second to each, and energy per unit of charge. */
  dock?: { berths: number; rate: number; energyPerCharge: number };
  /** What building one costs: energy and refined materials. None for the flagship, which isn't built. */
  buildCost?: { energy?: number } & Partial<Record<Material, number>>;
  /** How heavy it is to move between hexes: a move costs MOVE_ENERGY (world.ts) energy per unit. */
  mass: number;
}

export const SHIP_CLASSES: Readonly<Record<ShipClassId, ShipClass>> = {
  flagship: {
    id: "flagship",
    name: "Flagship",
    role: "Command",
    description: "Your ship. You fly it; it fires its laser at enemies in range on its own.",
    cost: 0,
    health: 300,
    speed: 120,
    agility: 2.5,
    radius: 15,
    attack: { kind: "laser", damage: 6, range: 240, cooldown: 0.4 },
    mass: 0,
  },
  fighter: {
    id: "fighter",
    name: "Fighter",
    role: "Line",
    description: "General combat. Fast and cheap, firing short laser bursts.",
    cost: 3,
    health: 20,
    speed: 110,
    agility: 2.4,
    radius: 7,
    attack: { kind: "laser", damage: 4, range: 180, cooldown: 0.5 },
    buildCost: { metals: 20, energy: 30 },
    mass: 1,
    charge: 180,
  },
  rammer: {
    id: "rammer",
    name: "Rammer",
    role: "Ram",
    description: "A heavy prow that slams into enemies, bounces off, circles back and hits again.",
    cost: 4,
    health: 45,
    speed: 140,
    agility: 3.2,
    radius: 9,
    attack: { kind: "ram", damage: 16, selfDamage: 5, cooldown: 1 },
    buildCost: { metals: 30, energy: 40 },
    mass: 1,
    charge: 150,
  },
  solarHarvester: {
    id: "solarHarvester",
    name: "Solar harvester",
    role: "Energy",
    description: "Circles a star and collects its energy into solar depots in the same hex.",
    cost: 6,
    health: 40,
    speed: 25,
    agility: 1,
    radius: 12,
    attack: { kind: "none" },
    buildCost: { metals: 40, energy: 40 },
    mass: 3,
    harvest: { from: "star", rate: 4 },
    charge: 300,
  },
  solarDepot: {
    id: "solarDepot",
    name: "Solar depot",
    role: "Storage",
    description: "Stores solar energy. Energy in any depot in contact can be spent anywhere in contact.",
    cost: 6,
    health: 60,
    speed: 20,
    agility: 0.8,
    radius: 14,
    attack: { kind: "none" },
    buildCost: { metals: 50, energy: 20 },
    mass: 4,
    storage: { of: "energy", capacity: 2000 },
    charge: 300,
  },
  chargingDock: {
    id: "chargingDock",
    name: "Charging dock",
    role: "Charge",
    description: "Recharges ships that come to it, a few at a time, using energy from depots in contact. At most 4 work in a hex.",
    cost: 8,
    health: 80,
    speed: 20,
    agility: 0.8,
    radius: 16,
    attack: { kind: "none" },
    buildCost: { metals: 60, energy: 60 },
    mass: 3,
    charge: 400,
    dock: { berths: 3, rate: 10, energyPerCharge: 0.25 },
  },
  materialHarvester: {
    id: "materialHarvester",
    name: "Material harvester",
    role: "Mining",
    description: "Circles a planet and pulls its raw mix into a material depot in the same hex.",
    cost: 6,
    health: 40,
    speed: 25,
    agility: 1,
    radius: 12,
    attack: { kind: "none" },
    buildCost: { metals: 40, energy: 40 },
    mass: 3,
    harvest: { from: "planet", rate: 2 },
    charge: 300,
  },
  materialDepot: {
    id: "materialDepot",
    name: "Material depot",
    role: "Storage",
    description: "Stores refined materials and one raw mix. Holding volatiles, it explodes when destroyed.",
    cost: 6,
    health: 60,
    speed: 20,
    agility: 0.8,
    radius: 14,
    attack: { kind: "none" },
    buildCost: { metals: 50, energy: 20 },
    mass: 4,
    storage: { of: "materials", capacity: 1000 },
    charge: 300,
  },
  refinery: {
    id: "refinery",
    name: "Refinery",
    role: "Refining",
    description: "Turns the raw mixes in depots in its hex into one chosen material. The rest is lost.",
    cost: 8,
    health: 70,
    speed: 18,
    agility: 0.8,
    radius: 15,
    attack: { kind: "none" },
    buildCost: { metals: 70, energy: 50 },
    mass: 4,
    refine: { rate: 3 },
    charge: 300,
  },
};

/** Every class, in sim index order. */
export const SHIP_CLASS_IDS: readonly ShipClassId[] = [
  "flagship", "fighter", "rammer", "solarHarvester", "solarDepot", "chargingDock", "materialHarvester", "materialDepot", "refinery",
];

/** Buildable classes, in display order. */
export const FLEET_CLASS_IDS: readonly FleetClassId[] = [
  "fighter", "rammer", "solarHarvester", "solarDepot", "chargingDock", "materialHarvester", "materialDepot", "refinery",
];

/** Buildable classes that fight. */
export const COMBAT_CLASS_IDS: readonly FleetClassId[] = FLEET_CLASS_IDS.filter((id) => SHIP_CLASSES[id].attack.kind !== "none");
