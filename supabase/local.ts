import { readdirSync, readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import type { Plugin } from "vite";

const MIGRATIONS = "supabase/migrations";

/** An in-memory Postgres with the migrations applied, set up like a Supabase project. */
export async function openLocalDatabase(): Promise<PGlite> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = await PGlite.create();
  // Supabase's browser roles, and its default of granting them everything in `public`.
  await db.exec(`
    create role anon;
    create role authenticated;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
  `);
  for (const file of readdirSync(MIGRATIONS).sort()) {
    await db.exec(readFileSync(`${MIGRATIONS}/${file}`, "utf8"));
  }
  return db;
}

/** Calls a database function as a browser would through Supabase: by name, as `anon`. */
export async function callAsBrowser(db: PGlite, name: string, args: Record<string, unknown>): Promise<unknown> {
  const names = Object.keys(args);
  if (![name, ...names].every((n) => /^[a-z_]+$/.test(n))) throw new Error("Bad function call");
  const params = names.map((n, i) => `${n} => $${i + 1}`).join(", ");
  return db.transaction(async (tx) => {
    await tx.exec("set local role anon");
    const { rows } = await tx.query<{ result: unknown }>(`select public.${name}(${params}) as result`, Object.values(args));
    return rows[0]?.result;
  });
}

/**
 * Stands in for Supabase on the dev server, so the game works without a project. It
 * answers the same requests from an in-memory database, which is empty after a restart.
 */
export function localDatabase(): Plugin {
  let db: Promise<PGlite> | undefined;
  return {
    name: "local-database",
    configureServer(server) {
      server.middlewares.use("/local-db/rest/v1/rpc/", async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        try {
          let body = "";
          for await (const chunk of req) body += chunk;
          db ??= openLocalDatabase();
          const name = (req.url ?? "").replace(/^\//, "");
          res.end(JSON.stringify((await callAsBrowser(await db, name, JSON.parse(body))) ?? null));
        } catch (error) {
          const { message, code } = error as { message: string; code?: string };
          if (code !== "P0001") server.config.logger.error(`local database: ${message}`);
          res.statusCode = 400;
          res.end(JSON.stringify({ message, code }));
        }
      });
    },
  };
}
