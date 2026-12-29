import { createHmac } from "node:crypto";
import dns from "node:dns/promises";
import { BlockList,isIP } from "node:net";
import https from "node:https";
import { logger } from "../logger.js";

const blocked=new BlockList();
for(const [base,prefix] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",4],["240.0.0.0",4]] as const)blocked.addSubnet(base,prefix,"ipv4");
const globalV6=new BlockList();globalV6.addSubnet("2000::",3,"ipv6");
for(const [base,prefix] of [["2001:db8::",32],["2001::",23],["2002::",16]] as const)blocked.addSubnet(base,prefix,"ipv6");
export function isPublicWebhookAddress(ip:string):boolean{
  const family=isIP(ip);
  return family===4?!blocked.check(ip,"ipv4"):family===6&&globalV6.check(ip,"ipv6")&&!blocked.check(ip,"ipv6");
}
type Address={address:string;family:number};
export async function resolveWebhook(urlString:string,lookup:(host:string)=>Promise<Address[]>=host=>dns.lookup(host,{all:true})){
  const url=new URL(urlString);
  const name=url.hostname.toLowerCase();
  if(url.protocol!=="https:"||url.username||url.password||url.hash||(url.port&&url.port!=="443")||!name.includes(".")||name.endsWith(".local")||name.endsWith(".localhost")||isIP(name.replace(/^\[|\]$/g,"")))throw new Error("Invalid webhook destination");
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const addresses=await Promise.race([lookup(name),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("DNS timeout")),3000);})]);
    if(!addresses.length||addresses.some(a=>!isPublicWebhookAddress(a.address)))throw new Error("Restricted webhook destination");
    return {url,address:addresses[0]!};
  }finally{if(timer)clearTimeout(timer);}
}
export async function validateWebhookUrl(urlString:string):Promise<{valid:boolean;reason?:string}>{
  try{await resolveWebhook(urlString);return {valid:true};}catch{return {valid:false,reason:"Webhook must resolve to a public HTTPS destination"};}
}
export function signWebhook(secret:string,timestamp:string,body:string){
  return "sha256="+createHmac("sha256",secret).update(timestamp+"."+body).digest("hex");
}
export async function dispatchSignedWebhook(value:string,payload:Record<string,unknown>,secret?:string):Promise<{success:boolean;status?:number;error?:string}>{
  if(!secret||secret.length<32)return {success:false,error:"Webhook signing is not configured"};
  try{
    const {url,address}=await resolveWebhook(value);
    const body=JSON.stringify(payload), timestamp=new Date().toISOString();
    // Connect to the validated address directly. TLS still verifies the original
    // hostname. Redirects are never followed, preventing DNS rebinding/SSRF.
    const status=await new Promise<number>((resolve,reject)=>{
      const request=https.request({hostname:address.address,port:443,servername:url.hostname,path:url.pathname+url.search,
        method:"POST",headers:{Host:url.host,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body),"User-Agent":"Skeptiq-Webhook/3","X-IceCream-Timestamp":timestamp,"X-IceCream-Signature":signWebhook(secret,timestamp,body)}},
      response=>{response.resume();resolve(response.statusCode||0);});
      const timer=setTimeout(()=>request.destroy(new Error("Webhook timeout")),10000);
      request.once("close",()=>clearTimeout(timer));request.once("error",reject);request.end(body);
    });
    logger.info("webhook delivery finished",{status});
    return {success:status>=200&&status<300,status};
  }catch{logger.warn("webhook delivery rejected or failed");return {success:false,error:"Webhook delivery failed"};}
}
