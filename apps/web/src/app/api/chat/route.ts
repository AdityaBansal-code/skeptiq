import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { pool } from "@/lib/db";

const input = z.object({ jobId:z.string().uuid(), requestId:z.string().uuid(), personaId:z.string().uuid().optional(), question:z.string().trim().min(1).max(1000) });
const error = (message:string,status:number) => NextResponse.json({error:message},{status});
export async function GET(request:Request) {
  const jobId=z.string().uuid().safeParse(new URL(request.url).searchParams.get("jobId"));
  if (!jobId.success) return error("Invalid job ID",400);
  const {data:{user}}=await (await createClient()).auth.getUser();
  if (!user) return error("Unauthorized",401);
  try {
    const owner=await pool.query("SELECT id FROM simulation_jobs WHERE id=$1 AND user_id=$2 AND status='completed'",[jobId.data,user.id]);
    if (!owner.rowCount) return error("Simulation not found",404);
    const {rows}=await pool.query(`SELECT c.id,c.persona_id,c.question,c.answer,c.created_at,
      p.profile->>'name' AS persona_name,coalesce(p.profile->'demographics'->>'occupation',p.profile->>'archetype','Consumer') AS persona_occupation
      FROM cross_examinations c LEFT JOIN personas p ON p.id=c.persona_id
      WHERE c.job_id=$1 ORDER BY c.created_at ASC`,[jobId.data]);
    return NextResponse.json({messages:rows});
  } catch { return error("Failed to load chat history",500); }
}
export async function POST(request:Request) {
  const {data:{user}}=await (await createClient()).auth.getUser();
  if (!user) return error("Unauthorized",401);
  const parsed=input.safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return error("Invalid question or request ID",400);
  try {
    const owner=await pool.query("SELECT id FROM simulation_jobs WHERE id=$1 AND user_id=$2 AND status='completed'",[parsed.data.jobId,user.id]);
    if (!owner.rowCount) return error("Simulation not found",404);
    const base=process.env.WORKER_URL || process.env.WORKER_HEALTH_URL || process.env.NEXT_PUBLIC_WORKER_URL;
    const secret=process.env.WORKER_SHARED_SECRET;
    if (!base || !secret || secret.length<32) return error("Panel chat is not configured",503);
    const url=base.replace(/\/health\/?$/,"").replace(/\/+$/,"")+"/chat";
    const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${secret}`},
      body:JSON.stringify({...parsed.data,userId:user.id}),signal:AbortSignal.timeout(32_000),redirect:"error"});
    return NextResponse.json(await response.json(),{status:response.status});
  } catch { return error("Panel temporarily unavailable. Retry the same question.",503); }
}
