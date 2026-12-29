import { addJobTokens,cleanStageArtifacts,recordStageCheckpoint,setJobStatus,touchHeartbeat,type ClaimedJob } from "./claimJob.js";
import { type JobStatus, type ReportSummary } from "@repo/shared";
import { TokenTracker } from "./ai/groq.js";
import { logger } from "./logger.js";
import { assertActiveLease, LeaseLostError, withJobLease } from "./lease.js";
import { stepMarketRecon } from "./pipeline/0-marketRecon.js";
import { clonePersonasFromParent,generatePersonas } from "./pipeline/1-generatePersonas.js";
import { runIndependentReactions } from "./pipeline/2-independentReactions.js";
import { runClustering } from "./pipeline/3-clustering.js";
import { runCrossTalk } from "./pipeline/4-crossTalk.js";
import { synthesizeReport } from "./pipeline/5-synthesizeReport.js";

export function runSimulation(job:ClaimedJob):Promise<ReportSummary>{
  return withJobLease(job,()=>runClaimedSimulation(job));
}
async function runClaimedSimulation(job:ClaimedJob):Promise<ReportSummary>{
  const mode=(job.mode as "segmentation"|"consensus")||"segmentation";
  const tracker=new TokenTracker();

  async function flushTokens(){
    const {inputTokens,outputTokens}=tracker.getTotal();
    if(inputTokens||outputTokens){
      await addJobTokens(job,inputTokens,outputTokens);
      tracker.consume();
    }
  }
  async function runStage<T>(status:JobStatus,action:()=>Promise<T>,retryCount=2):Promise<T>{
    await setJobStatus(job,status);
    for(let attempt=1;attempt<=retryCount+1;attempt++){
      // Check before cleanup/provider work on every retry. Stage artifact
      // writes also use a row-locked lease guard in their own transactions.
      await assertActiveLease();
      try {
        await cleanStageArtifacts(job,status);
        const result=await action();
        await assertActiveLease();
        await flushTokens();
        await recordStageCheckpoint(job,status);
        return result;
      } catch(err){
        if(err instanceof LeaseLostError || attempt>retryCount) throw err;
        await assertActiveLease();
        logger.warn("stage retry",{jobId:job.id,stage:status,attempt,error:String(err)});
        await new Promise(r=>setTimeout(r,2000*attempt));
      }
    }
    throw new Error("Stage retries exhausted");
  }
  // Coalesce heartbeat work so a slow database can't accumulate timers.
  let heartbeatPending=false;
  const timer=setInterval(()=>{
    if(heartbeatPending)return;
    heartbeatPending=true;
    void touchHeartbeat(job).catch(err=>{
      if(!(err instanceof LeaseLostError))logger.warn("heartbeat failed",{jobId:job.id,error:String(err)});
    }).finally(()=>{heartbeatPending=false;});
  },15000);
  try{
    const marketContext=await runStage("market_recon",()=>stepMarketRecon(job.id,job.ideaText,{parentJobId:job.parentJobId}));
    const personas=await runStage("generating_personas",()=>job.parentJobId?
      clonePersonasFromParent(job.id,job.parentJobId):
      generatePersonas(job.id,job.ideaText,job.panelSize,{marketContext,audiencePreset:job.audiencePreset,seed:job.seed,tracker}));
    const {reactions,activePersonas}=await runStage("independent_phase",()=>
      runIndependentReactions(job.id,job.ideaText,personas,{seed:job.seed,tracker}));
    const clusters=await runStage("clustering",()=>runClustering(job.id,job.ideaText,activePersonas,reactions,job.segmentCount,job.seed));
    const turns=await runStage("crosstalk_phase",()=>runCrossTalk(job.id,job.ideaText,activePersonas,reactions,clusters,
      {mode,targetRounds:job.rounds,marketContext,seed:job.seed,tracker}));
    return await runStage("synthesizing",()=>synthesizeReport(job.id,job.ideaText,activePersonas,clusters,reactions,turns,
      {mode,parentJobId:job.parentJobId,seed:job.seed,tracker}));
  }finally{
    clearInterval(timer);
    await flushTokens().catch(()=>{});
  }
}
