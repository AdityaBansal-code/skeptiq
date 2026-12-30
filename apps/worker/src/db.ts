import pg from "pg";
import { env } from "./env.js";

const isLocal = /@(localhost|127\.0\.0\.1|::1)[:/]/.test(env.DATABASE_URL);

/**
 * Single long-lived pool. The worker connects as the postgres/service role,
 * which bypasses RLS — every query here runs with full table access, so the
 * worker code itself is the authorization boundary.
 */
export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  statement_timeout: 30_000,
  query_timeout: 30_000,
});

pool.on("error", (err) => {
  process.stderr.write(`[pg pool error] ${err instanceof Error ? err.message : String(err)}\n`);
});

/** Fail closed if the operator has not applied the tracked migrations. */
export async function assertSchemaReady(): Promise<void> {
  await pool.query("select lease_token,stage_checkpoints,current_stage from simulation_jobs limit 0");
  await pool.query("select id,status,response from chat_requests limit 0");
  await pool.query("select usage_day,subject,attempts from simulation_daily_usage limit 0");
  const {rows}=await pool.query("select to_regprocedure('public.reserve_simulation_daily_slot(uuid)') is not null as ready");
  if(!rows[0]?.ready)throw new Error("Simulation daily quota migration is missing.");
}
