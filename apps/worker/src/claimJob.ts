import type { JobStatus, AudiencePreset } from "@repo/shared";
import { randomUUID } from "node:crypto";
import { pool } from "./db.js";
import { fencedTransaction, type JobLease } from "./lease.js";

export interface ClaimedJob extends JobLease {
  ideaId: string; userId: string; mode: string; panelSize: number;
  segmentCount: number | null; rounds: number; debateLevel: string;
  audiencePreset: AudiencePreset; seed: number | null; webhookUrl: string | null;
  ideaText: string; parentJobId: string | null; branchLabel: string | null;
}
interface ClaimRow {
  id: string; idea_id: string; user_id: string; mode: string; panel_size: number;
  segment_count: number | null; rounds: number | null; debate_level: string | null;
  audience_preset: string | null; seed: number | null; webhook_url: string | null;
  raw_text: string; parent_job_id: string | null; branch_label: string | null;
  needs_daily_slot: boolean;
}

/** One atomic claim, plus a unique lease that fences every subsequent mutation. */
export async function claimNextJob(): Promise<ClaimedJob | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Legacy versions allowed directly inserted, malformed queued rows. Mark
    // them terminal without ever reading or cloning another owner's data.
    await client.query(`
      with invalid as (
        select j.id from simulation_jobs j
        where j.status='queued' and (
          not exists(select 1 from ideas i where i.id=j.idea_id and i.user_id=j.user_id)
          or (j.parent_job_id is not null and not exists(
            select 1 from simulation_jobs p join ideas pi on pi.id=p.idea_id and pi.user_id=p.user_id
            where p.id=j.parent_job_id and p.user_id=j.user_id and p.status='completed'
          ))
        ) for update of j skip locked
      )
      update simulation_jobs j set status='failed',current_stage='failed',lease_token=null,
        error='Invalid simulation ownership or parent reference.',completed_at=now()
      from invalid where j.id=invalid.id and j.status='queued'
    `);
    const {rows} = await client.query<ClaimRow>(
      `select j.id,j.idea_id,j.user_id,j.mode,j.panel_size,j.segment_count,
        j.rounds,j.debate_level,j.audience_preset,j.seed,j.webhook_url,j.parent_job_id,j.branch_label,i.raw_text,
        (coalesce(j.attempt_count,0)>0 or (j.created_at at time zone 'UTC')::date < (clock_timestamp() at time zone 'UTC')::date) as needs_daily_slot
       from simulation_jobs j join ideas i on i.id=j.idea_id
       where j.status='queued' and i.user_id=j.user_id
         and (j.parent_job_id is null or exists(
           select 1 from simulation_jobs p join ideas pi on pi.id=p.idea_id and pi.user_id=p.user_id
           where p.id=j.parent_job_id and p.user_id=j.user_id and p.status='completed'
         ))
       order by j.created_at,j.id limit 1 for update of j skip locked`);
    const row=rows[0];
    if (!row) { await client.query("commit"); return null; }
    // First attempts created today already reserved on admission. A recovery
    // attempt (or a backlog crossing UTC midnight) consumes a new daily slot.
    if(row.needs_daily_slot){
      const {rows:quota}=await client.query<{result:string}>(
        "select public.reserve_simulation_daily_slot($1) as result",[row.user_id]);
      if(quota[0]?.result!=="ok"){
        await client.query("update simulation_jobs set status='failed',current_stage='failed',lease_token=null,error='Daily simulation attempt limit reached; start a new simulation after 00:00 UTC.',completed_at=now() where id=$1",[row.id]);
        await client.query("commit");
        return null;
      }
    }
    const leaseToken=randomUUID();
    await client.query(
      `update simulation_jobs
       set status='market_recon',current_stage='market_recon',started_at=now(),heartbeat_at=now(),
           lease_token=$2,attempt_count=coalesce(attempt_count,0)+1,
           error=null,completed_at=null,stage_checkpoints='{}'::jsonb,market_context=null
       where id=$1`,[row.id,leaseToken]);
    // A crashed attempt restarts from stage one. Clear all old artifacts in
    // the claim transaction so the live UI never mixes two attempts.
    for (const table of ["cross_examinations","reports","turns","personas","clusters"]) {
      await client.query(`delete from ${table} where job_id=$1`,[row.id]);
    }
    await client.query("commit");
    return {
      id:row.id,leaseToken,ideaId:row.idea_id,userId:row.user_id,mode:row.mode,
      panelSize:row.panel_size,segmentCount:row.segment_count,rounds:row.rounds??12,
      debateLevel:row.debate_level??"standard",
      audiencePreset:(row.audience_preset as AudiencePreset)||"general_consumer",
      seed:row.seed??null,webhookUrl:row.webhook_url??null,ideaText:row.raw_text,
      parentJobId:row.parent_job_id,branchLabel:row.branch_label,
    };
  } catch (err) {
    await client.query("rollback").catch(()=>{});
    throw err;
  } finally { client.release(); }
}

export async function touchHeartbeat(lease: JobLease): Promise<void> {
  await fencedTransaction(lease, async client => {
    await client.query("update simulation_jobs set heartbeat_at=now() where id=$1",[lease.id]);
  });
}
export async function reapStaleJobs(): Promise<number> {
  const {rowCount}=await pool.query(`
    update simulation_jobs
      set status=case when attempt_count<3 then 'queued' else 'failed' end,
          current_stage=case when attempt_count<3 then 'queued' else 'failed' end,
          lease_token=null,
          error=case when attempt_count>=3 then 'Simulation timed out after 3 recovery attempts.' else null end,
          completed_at=case when attempt_count>=3 then now() else null end,
          started_at=case when attempt_count<3 then null else started_at end,
          heartbeat_at=case when attempt_count<3 then null else heartbeat_at end
    where status not in ('queued','completed','failed') and (
      (heartbeat_at is null and (started_at is null or started_at<now()-interval '3 minutes'))
      or heartbeat_at<now()-interval '4 minutes'
      or heartbeat_at>now()+interval '1 minute'
    )
  `);
  return rowCount??0;
}
export async function addJobTokens(lease: JobLease,inputTokens:number,outputTokens:number):Promise<void>{
  if (inputTokens===0&&outputTokens===0) return;
  await fencedTransaction(lease,async client=>{
    await client.query(
      "update simulation_jobs set input_tokens=input_tokens+$2,output_tokens=output_tokens+$3 where id=$1",
      [lease.id,inputTokens,outputTokens]);
  });
}
export async function recordStageCheckpoint(lease:JobLease,stage:string):Promise<void>{
  await fencedTransaction(lease,async client=>{
    await client.query(`update simulation_jobs set stage_checkpoints=stage_checkpoints||$2::jsonb,
        heartbeat_at=now() where id=$1`,[lease.id,JSON.stringify({[stage]:{completedAt:new Date().toISOString()}})]);
  });
}

export async function cleanStageArtifacts(lease:JobLease,stage:string):Promise<void>{
  await fencedTransaction(lease,async client=>{
    const id=lease.id;
    if (stage==="market_recon") {
      await client.query("update simulation_jobs set market_context=null where id=$1",[id]);
    } else if (stage==="generating_personas") {
      for(const table of ["cross_examinations","turns","reports","personas","clusters"]){
        await client.query(`delete from ${table} where job_id=$1`,[id]);
      }
    } else if (stage==="independent_phase") {
      await client.query("delete from turns where job_id=$1 and phase='independent'",[id]);
      await client.query("update personas set status='pending' where job_id=$1",[id]);
    } else if (stage==="clustering") {
      await client.query("update personas set cluster_id=null where job_id=$1",[id]);
      await client.query("delete from clusters where job_id=$1",[id]);
    } else if(stage==="crosstalk_phase"){
      await client.query("delete from turns where job_id=$1 and phase='crosstalk'",[id]);
    } else if(stage==="synthesizing"){
      await client.query("delete from reports where job_id=$1",[id]);
    }
  });
}
export async function setJobStatus(lease:JobLease,status:JobStatus):Promise<void>{
  if (["queued","completed","failed"].includes(status)) throw new Error("Terminal transitions require dedicated functions");
  await fencedTransaction(lease,async client=>{
    await client.query("update simulation_jobs set status=$2,current_stage=$2,heartbeat_at=now() where id=$1",[lease.id,status]);
  });
}
/** Terminal update is compare-and-set. Completion is published before notifications. */
export async function completeJob(lease:JobLease):Promise<boolean>{
  const result=await pool.query(`
    update simulation_jobs set status='completed',current_stage='completed',completed_at=now(),
      heartbeat_at=now(),lease_token=null,error=null
    where id=$1 and lease_token=$2 and status='synthesizing'
      and exists(select 1 from reports where job_id=$1)
  `,[lease.id,lease.leaseToken]);
  return Boolean(result.rowCount);
}
export async function failJob(lease:JobLease,message:string):Promise<boolean>{
  const result=await pool.query(`
    update simulation_jobs set status='failed',current_stage='failed',error=$3,
      completed_at=now(),heartbeat_at=now(),lease_token=null
    where id=$1 and lease_token=$2 and status not in ('queued','completed','failed')
  `,[lease.id,lease.leaseToken,message.slice(0,2000)]);
  return Boolean(result.rowCount);
}
