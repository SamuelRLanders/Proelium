import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { localDatabase } from "./supabase/local.ts";

export default defineConfig({
  plugins: [react(), localDatabase()],
  test: { include: ["src/**/*.test.ts", "supabase/**/*.test.ts"] },
});
