// Runs Vitest. On Windows, a lowercase drive letter in the cwd (e.g. VS Code's "c:\...")
// makes Vitest load two copies of its runner and fail with "failed to find the current
// suite", so start it from the path with an uppercase drive letter.
import { spawnSync } from "node:child_process";

const cwd = process.cwd().replace(/^[a-z]:/, (d) => d.toUpperCase());
const args = ["node_modules/vitest/vitest.mjs", "run", ...process.argv.slice(2)];
const result = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
process.exit(result.status ?? 1);
