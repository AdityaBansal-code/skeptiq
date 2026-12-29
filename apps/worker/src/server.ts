import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { pool } from "./db.js";
import { logger } from "./logger.js";
import { env } from "./env.js";
import { chatCompletion } from "./ai/groq.js";

export const workerStats={bootTime:new Date(),processedCount:0,failedCount:0,currentJobId:null as string|null,lastHeartbeat:null as Date|null};
const schema=z.object({jobId:z.string().uuid(),userId:z.string().uuid(),requestId:z.string().uuid(),personaId:z.string().uuid().optional(),question:z.string().trim().min(1).max(1000)});
type Message={role:"system"|"user"|"assistant";content:string};
type Complete=(messages:Message[])=>Promise<string>;
function send(res:http.ServerResponse,status:number,body:unknown) {
  res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
  res.end(JSON.stringify(body));
}
function authorized(req:http.IncomingMessage,secret:string) {
  const actual=Buffer.from(req.headers.authorization||"");
  const expected=Buffer.from("Bearer "+secret);
  return actual.length===expected.length && timingSafeEqual(actual,expected);
}
async function handleChat(req:http.IncomingMessage,res:http.ServerResponse,complete:Complete,timeoutMs:number) {
  let body="";
  for await (const chunk of req) {
    body+=chunk;
    if (Buffer.byteLength(body)>8192) {send(res,413,{error:"Request too large"});return;}
  }
  let parsed:ReturnType<typeof schema.safeParse>;
  try{parsed=schema.safeParse(JSON.parse(body));}catch{send(res,400,{error:"Invalid JSON"});return;}
  if(!parsed.success){send(res,400,{error:"Invalid chat request"});return;}
  const {jobId,userId,requestId,personaId,question}=parsed.data;
  const client=await pool.connect();
  let reserved=false;
  let persona:any;
  let idea="";
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["chat:"+userId]);
    const job=await client.query("SELECT i.raw_text FROM simulation_jobs j JOIN ideas i ON i.id=j.idea_id AND i.user_id=j.user_id WHERE j.id=$1 AND j.user_id=$2 AND j.status='completed'",[jobId,userId]);
    if(!job.rowCount){await client.query("ROLLBACK");send(res,404,{error:"Simulation not found"});return;}
    idea=job.rows[0].raw_text;
    const existing=(await client.query("SELECT * FROM chat_requests WHERE id=$1",[requestId])).rows[0];
    if(existing){
      if(existing.user_id!==userId||existing.job_id!==jobId||existing.requested_persona_id!==(personaId||null)||existing.question!==question) {
        await client.query("ROLLBACK");send(res,409,{error:"Request ID conflict"});return;
      }
      if(existing.status==="completed"){await client.query("COMMIT");send(res,200,existing.response);return;}
      if(existing.status==="pending" && Date.now()-new Date(existing.updated_at).getTime()<180000){
        await client.query("COMMIT");send(res,409,{error:"Question still processing. Retry shortly."});return;
      }
      await client.query("UPDATE chat_requests SET status='failed',updated_at=now() WHERE id=$1",[requestId]);
      await client.query("COMMIT");send(res,422,{error:"Previous attempt failed. Please submit a new request."});return;
    }
    const {rows}=await client.query("SELECT p.id,p.profile,c.label AS cluster_label FROM personas p LEFT JOIN clusters c ON c.id=p.cluster_id AND c.job_id=p.job_id WHERE p.job_id=$1 AND ($2::uuid IS NULL OR p.id=$2) ORDER BY p.created_at,p.id LIMIT 1",[jobId,personaId||null]);
    persona=rows[0];
    if(!persona){await client.query("ROLLBACK");send(res,404,{error:"Persona not found"});return;}
    const count=await client.query("SELECT count(*)::int AS count FROM chat_requests WHERE user_id=$1 AND created_at>now()-interval '1 hour'",[userId]);
    if(count.rows[0].count>=30){await client.query("ROLLBACK");send(res,429,{error:"30 questions per hour limit reached."});return;}
    await client.query("INSERT INTO chat_requests(id,user_id,job_id,requested_persona_id,question) VALUES($1,$2,$3,$4,$5)",[requestId,userId,jobId,personaId||null,question]);
    await client.query("COMMIT");reserved=true;
  }catch(e){await client.query("ROLLBACK").catch(()=>{});throw e;}finally{client.release();}
  if(!reserved)return;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const profile=typeof persona.profile==="string"?JSON.parse(persona.profile):persona.profile;
    const name=profile?.name||"Panel member";
    const occupation=profile?.demographics?.occupation||profile?.archetype||"Consumer";
    const turns=await pool.query("SELECT content FROM turns WHERE job_id=$1 AND persona_id=$2 ORDER BY created_at DESC LIMIT 6",[jobId,persona.id]);
    const previous=await pool.query("SELECT question,answer FROM cross_examinations WHERE job_id=$1 AND persona_id=$2 ORDER BY created_at DESC LIMIT 6",[jobId,persona.id]);
    const messages:Message[]=[{role:"system",content:`Roleplay this fictional AI-generated focus group persona. Never claim to be a real respondent. Respond pragmatically in 2 to 4 sentences. Persona: ${JSON.stringify(profile)}. Market segment: ${persona.cluster_label||"General"}. Idea: ${idea}. Prior statements: ${JSON.stringify(turns.rows.reverse())}.`}];
    for(const qa of previous.rows.reverse()){messages.push({role:"user",content:qa.question},{role:"assistant",content:qa.answer});}
    messages.push({role:"user",content:question});
    const response=await Promise.race([complete(messages),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("timeout")),timeoutMs);})]);
    const answer=response.trim();if(!answer)throw new Error("Empty completion");
    const writer=await pool.connect();
    try{
      await writer.query("BEGIN");
      const reservation=await writer.query("SELECT id FROM chat_requests WHERE id=$1 AND status='pending' FOR UPDATE",[requestId]);
      if(!reservation.rowCount)throw new Error("Request expired");
      const result=await writer.query("INSERT INTO cross_examinations(job_id,persona_id,question,answer) SELECT $1,$2,$3,$4 WHERE EXISTS(SELECT 1 FROM simulation_jobs WHERE id=$1 AND user_id=$5 AND status='completed') RETURNING id,created_at",[jobId,persona.id,question,answer,userId]);
      if(!result.rowCount)throw new Error("Simulation no longer available");
      const output={...result.rows[0],persona_id:persona.id,persona_name:name,persona_occupation:occupation,question,answer};
      await writer.query("UPDATE chat_requests SET status='completed',response=$2,updated_at=now() WHERE id=$1",[requestId,JSON.stringify(output)]);
      await writer.query("COMMIT");send(res,200,output);
    }catch(e){await writer.query("ROLLBACK").catch(()=>{});throw e;}finally{writer.release();}
  }catch(e){
    await pool.query("UPDATE chat_requests SET status='failed',updated_at=now() WHERE id=$1 AND status='pending'",[requestId]).catch(()=>{});
    send(res,422,{error:"Panel could not answer. Please try a new request."});
  }finally{if(timer)clearTimeout(timer);}
}
export function startHealthServer(port=Number(process.env.WORKER_PORT||process.env.PORT||3001),options:{complete?:Complete;secret?:string;host?:string;timeoutMs?:number}={}):http.Server {
  const secret=options.secret??env.WORKER_SHARED_SECRET;
  const server=http.createServer(async(req,res)=>{
    try{
      const path=new URL(req.url||"/","http://localhost").pathname;
      if(req.method==="GET"&&(path==="/health"||path==="/")){
        try{await pool.query("SELECT 1");send(res,200,{status:"healthy",uptimeSeconds:Math.floor((Date.now()-workerStats.bootTime.getTime())/1000),timestamp:new Date().toISOString()});}
        catch{send(res,503,{status:"degraded",error:"Database check failed",timestamp:new Date().toISOString()});}return;
      }
      if((req.method==="POST"&&(path==="/chat"||path==="/api/chat"))||(req.method==="GET"&&path==="/metrics")){
        if(!secret||secret.length<32){send(res,503,{error:"Worker API unavailable"});return;}
        if(!authorized(req,secret)){send(res,401,{error:"Unauthorized"});return;}
        if(path==="/metrics"){
          const {rows}=await pool.query("SELECT status,count(*)::int AS count FROM simulation_jobs GROUP BY status");
          send(res,200,{jobsByStatus:rows,processed:workerStats.processedCount,failed:workerStats.failedCount});return;
        }
        await handleChat(req,res,options.complete??(messages=>chatCompletion({messages,temperature:0.7,maxTokens:350})),options.timeoutMs??25_000);return;
      }
      send(res,404,{error:"Not found"});
    }catch(e){logger.error("worker HTTP request failed",{error:e instanceof Error?e.message:"Unknown error"});if(!res.headersSent)send(res,500,{error:"Request failed"});else res.end();}
  });
  server.requestTimeout=35_000;server.headersTimeout=10_000;
  server.on("error",err=>logger.error("worker health server error",{error:err.message}));
  server.listen(port,options.host,()=>logger.info("worker health server listening",{port}));
  return server;
}
