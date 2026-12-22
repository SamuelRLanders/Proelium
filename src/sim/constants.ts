/** Simulation steps per second. All sim timing is in ticks of 1 / TICK_RATE seconds. */
export const TICK_RATE = 30;

/** Hard cap on ships in one hex (both sides, including destroyed ones: slots are never reused once the battle starts). */
export const MAX_SHIPS = 2048;

/** Hard cap on missiles in flight at once. */
export const MAX_MISSILES = 2048;
