/** Simulation steps per second. All sim timing is in ticks of 1 / TICK_RATE seconds. */
export const TICK_RATE = 30;

/** Seconds of deployment before the battle starts. */
export const DEPLOY_SECONDS = 30;

/** Hard cap on ships in one battle (both sides, including destroyed ones: slots are never reused). */
export const MAX_SHIPS = 2048;
