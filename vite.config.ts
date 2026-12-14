import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// On Windows, a lowercase drive letter in the cwd (e.g. VS Code's "c:\...") makes
// Vitest load two copies of its runner and fail with "reading 'config'". Normalize it.
const root = process.cwd().replace(/^[a-z]:/, (d) => d.toUpperCase());

export default defineConfig({
  root,
  plugins: [react()],
  worker: { format: "es" },
  test: { include: ["src/**/*.test.ts"] },
});
