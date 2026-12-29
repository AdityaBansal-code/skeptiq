import "./loadEnv.js";
import { claimNextJob,completeJob,failJob,reapStaleJobs } from "./claimJob.js";
import { assertSchemaReady,pool } from "./db.js";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { runSimulation } from "./runSimulation.js";
import { startHealthServer,workerStats } from "./server.js";
import { notifyJobCompletion } from "./notify/email.js";
import { dispatchSignedWebhook } from "./notify/webhook.js";
import { LeaseLostError } from "./lease.js";

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
let shuttingDown=false,lastReapTime=0;
const REAP_INTERVAL_MS=30000;
async function tick(){
  if(Date.now()-lastReapTime>REAP_INTERVAL_MS){
    lastReapTime=Date.now();
    try {const reaped=await reapStaleJobs();if(reaped)logger.info("reaped stale jobs",{reaped});}
    catch(err){logger.warn("stale job sweep failed",{error:String(err)});}
  }
  const job=await claimNextJob();if(!job)return;
  workerStats.currentJobId=job.id;workerStats.lastHeartbeat=new Date();
  const startedAt=Date.now();
  try{
    const report=await runSimulation(job);
    if(!await completeJob(job)) throw new LeaseLostError();
    workerStats.processedCount++;
    logger.info("job completed",{jobId:job.id,durationMs:Date.now()-startedAt});
    // Best-effort notifications only after the winning worker commits the
    // completed state. Delivery failure cannot change a completed job.
    try {
      await notifyJobCompletion({jobId:job.id,userId:job.userId,ideaText:job.ideaText,report});
      if(job.webhookUrl) await dispatchSignedWebhook(job.webhookUrl,{
        event:"simulation.completed",jobId:job.id,status:"completed",mode:job.mode,
        headline:report.headline,adoptionRange:{low:report.overallAdoptionLow,high:report.overallAdoptionHigh},
        priceSensitivity:report.priceSensitivity,actionPlan:report.actionPlan,
        consensusMetrics:report.consensusMetrics,timestamp:new Date().toISOString()
      },env.WEBHOOK_SIGNING_SECRET);
    } catch(err){logger.warn("completion notification failed",{jobId:job.id,error:String(err)});}
  }catch(err){
    if(err instanceof LeaseLostError){logger.info("job cancelled or lease reclaimed",{jobId:job.id});return;}
    const message=err instanceof Error?err.message:String(err);
    if(await failJob(job,message)){
      workerStats.failedCount++;
      logger.error("job failed",{jobId:job.id,error:message});
      if(job.webhookUrl)await dispatchSignedWebhook(job.webhookUrl,{event:"simulation.failed",jobId:job.id,status:"failed",timestamp:new Date().toISOString()},env.WEBHOOK_SIGNING_SECRET);
    }
  }finally{workerStats.currentJobId=null;}
}
async function main(){
  await assertSchemaReady();
  startHealthServer();
  await reapStaleJobs();
  logger.info("worker started",{pollIntervalMs:env.WORKER_POLL_INTERVAL_MS});
  while(!shuttingDown){
    try{await tick();}catch(err){logger.error("worker tick failed",{error:String(err)});}
    if(!shuttingDown)await sleep(env.WORKER_POLL_INTERVAL_MS);
  }
  await pool.end();
  process.exit(0);
}
for(const signal of ["SIGINT","SIGTERM"] as const){
  process.on(signal,()=>{shuttingDown=true;logger.info("stopping after active job",{signal});});
}
main().catch(err=>{logger.error("fatal",{error:String(err)});process.exit(1);});
