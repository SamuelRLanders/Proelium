/// <reference lib="webworker" />
// Hosts the headless sim. Receives inputs from the main thread, steps the sim on a
// fixed timestep, and posts state snapshots back for rendering. Placeholder for now.

self.onmessage = (e: MessageEvent) => {
  if (e.data?.type === "ping") self.postMessage({ type: "pong" });
};
