import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { pool } from "./db.js";

export interface JobLease { id: string; leaseToken: string }
export class LeaseLostError extends Error {
  constructor() {
    super("Simulation lease is no longer active.");
    this.name = "LeaseLostError";
  }
}
export class ParentAccessError extends Error {
  constructor() { super("Parent simulation must be completed and owned by this job owner."); this.name="ParentAccessError"; }
}
const leases = new AsyncLocalStorage<JobLease>();

export function withJobLease<T>(lease: JobLease, action: () => Promise<T>): Promise<T> {
  return leases.run(lease, action);
}

function currentLease(): JobLease {
  const lease = leases.getStore();
  if (!lease) throw new Error("Pipeline database access requires a claimed simulation.");
  return lease;
}

/** Every pipeline write locks and validates the lease row in the same transaction.
 * A reaper or cancellation cannot race between the check and an artifact write.
 * No provider/embedding call is performed while the row lock is held.
 */
export async function fencedTransaction<T>(lease: JobLease, task: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const r = await client.query(
      "select id from simulation_jobs where id=$1 and lease_token=$2 and status not in ('queued','completed','failed') for update",
      [lease.id, lease.leaseToken],
    );
    if (!r.rowCount) throw new LeaseLostError();
    const value = await task(client);
    await client.query("commit");
    return value;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Pipeline modules use this interface instead of the privileged bare pool. */
export const jobPool = {
  query<R extends QueryResultRow = any>(sql: string, values?: unknown[]): Promise<QueryResult<R>> {
    return fencedTransaction(currentLease(), client => client.query<R>(sql, values));
  }
};
export function assertActiveLease(): Promise<void> {
  return fencedTransaction(currentLease(), async () => {});
}
