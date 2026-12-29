"use client";
import { useState,useEffect } from "react";
import { setShareAction } from "@/app/actions";
export function ShareButton({jobId,shareToken}:{jobId:string;shareToken?:string|null}) {
  const [token,setToken]=useState(shareToken??null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  useEffect(()=>setToken(shareToken??null),[shareToken]);
  async function change(enabled:boolean){
    if(enabled&&!confirm("Anyone with the link can read this report, transcript and Q&A. Make it public?"))return;
    setBusy(true);setMessage("");
    try{const result=await setShareAction(jobId,enabled);if(result.ok){setToken(result.token??null);setMessage(enabled?"Public link enabled.":"Public link revoked.");}else setMessage(result.error||"Could not update sharing.");}
    finally{setBusy(false);}
  }
  async function copy(){
    try{await navigator.clipboard.writeText(window.location.origin+"/share/"+token);setMessage("Link copied.");}catch{setMessage("Copy the link from the public report.");}
  }
  const button="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-semibold hover:bg-paper disabled:opacity-50";
  return <div className="flex flex-wrap items-center gap-2">
    {!token?<button className={button} disabled={busy} onClick={()=>void change(true)}>Enable public link</button>:<>
      <button className={button} onClick={()=>void copy()}>Copy public link</button>
      <a className={button} href={"/share/"+token} target="_blank" rel="noopener noreferrer">Open</a>
      <button className={button} disabled={busy} onClick={()=>void change(false)}>Revoke</button>
    </>}
    {message&&<span role="status" className="text-xs text-muted-ink">{message}</span>}
  </div>;
}
