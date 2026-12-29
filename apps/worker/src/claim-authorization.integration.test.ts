import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PoolClient } from "pg";

const local = process.env.SKEPTIQ_TEST_DATABASE_URL === "postgresql://postgres:skeptiq_local_test@127.0.0.1:55435/skeptiq_test" &&
  process.env.DATABASE_URL === process.env.SKEPTIQ_TEST_DATABASE_URL;
const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
let db: typeof import("./db.js");
let claim: typeof import("./claimJob.js");
before(async () => {
  if (!local) return;
  db = await import("./db.js");
  claim = await import("./claimJob.js");
});
after(async () => { if (local) await db.pool.end(); });
async function createJob(client: Pick<PoolClient,"query">, user: string) {
  const result = await client.query<{ id: string }>(
    "select create_simulation_job_atomic($1,$2,'segmentation',3) as id",
    [user,"Synthetic market validation example for a local integration test"]);
  return result.rows[0]!.id;
}
async function asUser(user: string, fn: (client: PoolClient) => Promise<void>) {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)",[user]);
    await fn(client);
  } finally { await client.query("rollback"); client.release(); }
}
test("authenticated client cannot bypass atomic job creation with a direct insert", { skip: !local }, async () => {
  const r = await db.pool.query("insert into ideas(user_id,raw_text) values ($1,'Synthetic source') returning id",[owner]);
  await asUser(owner, async (c) => {
    await assert.rejects(c.query("insert into simulation_jobs(idea_id,user_id,mode,panel_size) values ($1,$2,'segmentation',3)",[r.rows[0].id,owner]),/row-level security|permission denied/i);
  });
});
test("concurrent quota permits at most two jobs per user", { skip: !local }, async () => {
  await db.pool.query("delete from ideas");
  const results=await Promise.allSettled(Array.from({length:8},()=>createJob(db.pool as unknown as Pick<PoolClient,"query">,owner)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,2);
  const {rows}=await db.pool.query("select count(*)::int as count from simulation_jobs where user_id=$1 and status not in ('completed','failed')",[owner]);
  assert.equal(rows[0].count,2);
});
test("parent jobs must belong to the caller and be completed even for direct server connection",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const parent=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  await assert.rejects(db.pool.query("select create_simulation_job_atomic($1,$2,'segmentation',3,null,12,'standard','general_consumer',null,null,$3,null)",[other,"Synthetic branch test long enough",parent]),/parent|completed|access/i);
  await assert.rejects(db.pool.query("select create_simulation_job_atomic($1,$2,'segmentation',3,null,12,'standard','general_consumer',null,null,$3,null)",[owner,"Synthetic branch test long enough",parent]),/parent|completed|access/i);
});

test("concurrent worker claims are unique and stale leases cannot write or finish",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const firstId=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  const secondId=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  const jobs=await Promise.all([claim.claimNextJob(),claim.claimNextJob(),claim.claimNextJob()]);
  assert.deepEqual(new Set(jobs.filter(Boolean).map(j=>j!.id)),new Set([firstId,secondId]));
  const first=jobs.find(j=>j?.id===firstId)!;
  const {withJobLease,jobPool,LeaseLostError}=await import("./lease.js");
  await withJobLease(first,()=>jobPool.query("insert into personas(job_id,profile) values($1,'{}')",[firstId]));
  await db.pool.query("update simulation_jobs set heartbeat_at=now()-interval '5 minutes' where id=$1",[firstId]);
  assert.equal(await claim.reapStaleJobs(),1);
  const replacement=await claim.claimNextJob();
  assert.equal(replacement?.id,firstId);assert.notEqual(replacement?.leaseToken,first.leaseToken);
  assert.equal((await db.pool.query("select count(*)::int as count from personas where job_id=$1",[firstId])).rows[0].count,0);
  await assert.rejects(withJobLease(first,()=>jobPool.query("insert into personas(job_id,profile) values($1,'{}')",[firstId])),LeaseLostError);
  assert.equal(await claim.failJob(first,"old"),false);
  assert.equal(await claim.completeJob(first),false);
  await db.pool.query("update simulation_jobs set status='failed',current_stage='failed',lease_token=null where id=$1",[firstId]);
  await assert.rejects(withJobLease(replacement!,()=>jobPool.query("insert into personas(job_id,profile) values($1,'{}')",[firstId])),LeaseLostError);
  assert.equal(await claim.completeJob(replacement!),false);
});
test("worker HTTP protects chat, owner writes, idempotency and health",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const jobId=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  const otherId=await createJob(db.pool as unknown as Pick<PoolClient,"query">,other);
  await db.pool.query("update simulation_jobs set status='completed' where id in($1,$2)",[jobId,otherId]);
  const personaId=(await db.pool.query("insert into personas(job_id,profile) values($1,$2) returning id",[jobId,JSON.stringify({name:"Test",archetype:"Tester"})])).rows[0].id;
  const otherPersona=(await db.pool.query("insert into personas(job_id,profile) values($1,'{}') returning id",[otherId])).rows[0].id;
  const {startHealthServer}=await import("./server.js");
  const {randomUUID}=await import("node:crypto");
  const secret="test-secret-only-for-synthetic-local-db";
  let calls=0;
  const server=startHealthServer(0,{host:"127.0.0.1",secret,complete:async()=>{calls++;await new Promise(r=>setTimeout(r,80));return "Synthetic test answer";}});
  await new Promise<void>(resolve=>server.once("listening",resolve));
  const port=(server.address() as import("node:net").AddressInfo).port;
  const base="http://127.0.0.1:"+port;
  const requestId=randomUUID();
  const input={jobId,userId:owner,personaId,requestId,question:"Does the test work?"};
  const post=(body:unknown,authorized=true)=>fetch(base+"/chat",{method:"POST",headers:{"Content-Type":"application/json",...(authorized?{Authorization:"Bearer "+secret}:{})},body:JSON.stringify(body)});
  try{
    const health=await fetch(base+"/health");assert.equal(health.status,200);assert.equal("currentJobId" in (await health.json() as object),false);
    assert.equal((await fetch(base+"/metrics")).status,401);
    assert.equal((await post(input,false)).status,401);
    assert.equal((await post({...input,userId:other})).status,404);
    assert.equal((await post({...input,personaId:otherPersona})).status,404);
    const pair=await Promise.all([post(input),post(input)]);
    assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
    const result=await pair.find(r=>r.status===200)!.json() as {persona_id:string;answer:string};
    assert.equal(result.persona_id,personaId);assert.equal(result.answer,"Synthetic test answer");
    const retry=await post(input);assert.equal(retry.status,200);assert.deepEqual(await retry.json(),result);assert.equal(calls,1);
    assert.equal((await post({...input,question:"Different question"})).status,409);
    assert.equal((await db.pool.query("select count(*)::int as count from cross_examinations where job_id=$1",[jobId])).rows[0].count,1);
  }finally{await new Promise<void>(r=>server.close(()=>r()));}
});

test("legacy malformed queued jobs fail closed instead of claiming another owner's idea or parent",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const valid=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  const parent=await createJob(db.pool as unknown as Pick<PoolClient,"query">,other);
  await db.pool.query("update simulation_jobs set status='completed' where id=$1",[parent]);
  const foreignIdea=(await db.pool.query("select idea_id from simulation_jobs where id=$1",[parent])).rows[0].idea_id;
  const ownIdea=(await db.pool.query("insert into ideas(user_id,raw_text) values($1,'Synthetic legacy idea') returning id",[owner])).rows[0].id;
  const pendingParent=(await db.pool.query("insert into simulation_jobs(idea_id,user_id,mode,panel_size,status) values($1,$2,'segmentation',3,'failed') returning id",[ownIdea,owner])).rows[0].id;
  const malformed=[];
  for(const [idea,parentId] of [[foreignIdea,null],[ownIdea,parent],[ownIdea,pendingParent]]){
    const result=await db.pool.query("insert into simulation_jobs(idea_id,user_id,mode,panel_size,parent_job_id,status,created_at) values($1,$2,'segmentation',3,$3,'queued',now()-interval '1 hour') returning id",[idea,owner,parentId]);
    malformed.push(result.rows[0].id);
  }
  const claimed=await claim.claimNextJob();assert.equal(claimed?.id,valid);
  const rows=(await db.pool.query("select id,status,current_stage,lease_token,completed_at from simulation_jobs where id=any($1::uuid[])",[malformed])).rows;
  assert.equal(rows.length,3);
  assert.ok(rows.every(r=>r.status==="failed"&&r.current_stage==="failed"&&r.lease_token===null&&r.completed_at));
});
test("privileged dashboard queries exclude legacy cross-owner idea references",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const valid=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  const foreignId=(await db.pool.query("insert into ideas(user_id,raw_text) values($1,'Synthetic foreign idea must not appear') returning id",[other])).rows[0].id;
  const malformed=(await db.pool.query("insert into simulation_jobs(idea_id,user_id,mode,panel_size,status) values($1,$2,'segmentation',3,'completed') returning id",[foreignId,owner])).rows[0].id;
  await db.pool.query("update simulation_jobs set status='completed' where id=$1",[valid]);
  const summary={headline:"Synthetic report",overallAdoptionLow:10,overallAdoptionHigh:20,panelSizeEffective:3,segments:[]};
  for(const job of [valid,malformed]){
    await db.pool.query("insert into reports(job_id,summary_json) values($1,$2)",[job,JSON.stringify(summary)]);
    await db.pool.query("insert into personas(job_id,profile) values($1,$2)",[job,JSON.stringify({name:"Synthetic persona",archetype:"Tester"})]);
  }
  const web=await import("../../web/src/lib/db.js");
  try{
    const simulations=await web.getUserSimulations(owner), personas=await web.getUserPersonas(owner), reports=await web.getUserReports(owner);
    assert.deepEqual(simulations.map(r=>r.id),[valid]);
    assert.deepEqual(personas.map(r=>r.jobId),[valid]);
    assert.deepEqual(reports.map(r=>r.jobId),[valid]);
  }finally{await web.pool.end();}
});
test("parent cohort reader rejects a foreign or unrelated completed parent even with a valid lease",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const parent=await createJob(db.pool as unknown as Pick<PoolClient,"query">,other);
  await db.pool.query("update simulation_jobs set status='completed' where id=$1",[parent]);
  await db.pool.query("insert into personas(job_id,profile) values($1,$2)",[parent,JSON.stringify({name:"Synthetic foreign persona",archetype:"Tester"})]);
  const valid=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  const leased=await claim.claimNextJob();assert.equal(leased?.id,valid);
  const {withJobLease}=await import("./lease.js");
  const {clonePersonasFromParent}=await import("./pipeline/1-generatePersonas.js");
  await assert.rejects(withJobLease(leased!,()=>clonePersonasFromParent(valid,parent)),/parent|persona/i);
  const {stepMarketRecon}=await import("./pipeline/0-marketRecon.js");
  const {synthesizeReport}=await import("./pipeline/5-synthesizeReport.js");
  await assert.rejects(withJobLease(leased!,()=>stepMarketRecon(valid,"Synthetic local test",{parentJobId:parent})),/parent/i);
  await assert.rejects(withJobLease(leased!,()=>synthesizeReport(valid,"Synthetic local test",[],[],[],[],{parentJobId:parent})),/parent/i);
  const result=await db.pool.query("select count(*)::int as count from personas where job_id=$1",[valid]);
  assert.equal(result.rows[0].count,0);
});

test("owned completed parent remains branchable, unlike malformed legacy completed parent",{skip:!local},async()=>{
  await db.pool.query("delete from ideas");
  const parent=await createJob(db.pool as unknown as Pick<PoolClient,"query">,owner);
  await db.pool.query("update simulation_jobs set status='completed' where id=$1",[parent]);
  await db.pool.query("insert into personas(job_id,profile) values($1,$2)",[parent,JSON.stringify({name:"Synthetic owned persona",archetype:"Tester"})]);
  const otherIdea=(await db.pool.query("insert into ideas(user_id,raw_text) values($1,'Synthetic other idea') returning id",[other])).rows[0].id;
  const malformed=(await db.pool.query("insert into simulation_jobs(idea_id,user_id,mode,panel_size,status) values($1,$2,'segmentation',3,'completed') returning id",[otherIdea,owner])).rows[0].id;
  const branch=(id:string)=>db.pool.query("select create_simulation_job_atomic($1,$2,'segmentation',3,null,12,'standard','general_consumer',null,null,$3,null) as id",[owner,"Synthetic valid branch test long enough",id]);
  await assert.rejects(branch(malformed),/parent/i);
  const valid=(await branch(parent)).rows[0].id;
  const leased=await claim.claimNextJob();assert.equal(leased?.id,valid);
  const {withJobLease}=await import("./lease.js");
  const {clonePersonasFromParent}=await import("./pipeline/1-generatePersonas.js");
  const cloned=await withJobLease(leased!,()=>clonePersonasFromParent(valid,parent));
  assert.equal(cloned.length,1);assert.equal(cloned[0]!.profile.name,"Synthetic owned persona");
});
