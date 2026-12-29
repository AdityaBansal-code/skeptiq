import assert from "node:assert/strict";
import {test} from "node:test";
import {readFile} from "node:fs/promises";
import { createCompatibilityTokenizer,embedBatch,embedText } from "./embedding.js";
import { kmeans } from "ml-kmeans";
import { findOptimalK } from "../pipeline/3-clustering.js";

const dir = process.env.SKEPTIQ_EMBEDDING_MODEL_DIR;
const fixturesPath=new URL("./fixtures/embedding-multilingual.json",import.meta.url);
const baselinePath=new URL("./fixtures/embedding-legacy-multilingual.json",import.meta.url);

test("pinned tokenizer and real CPU vectors preserve legacy model compatibility",{skip:!dir},async()=>{
  const fixtures=JSON.parse(await readFile(fixturesPath!,"utf8")) as string[];
  const baseline=JSON.parse(await readFile(baselinePath!,"utf8")) as {ids:number[][];vectors:number[][]};
  const tokenizer=await createCompatibilityTokenizer(dir);
  const embeddings=await embedBatch(fixtures);
  for(const [i,text] of fixtures.entries()){
    const ids=Array.from(tokenizer(text,{truncation:true,padding:true}).input_ids.data,Number);
    assert.deepEqual(ids,baseline.ids[i]);
    const vector=embeddings[i]!;
    assert.equal(vector.length,384);
    assert.ok(vector.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...vector)-1)<1e-4);
    const original=baseline.vectors[i]!;
    const cosine=vector.reduce((sum,n,j)=>sum+n*original[j]!,0)/(Math.hypot(...vector)*Math.hypot(...original));
    assert.ok(cosine>.99,`cosine below threshold at fixture ${i}: ${cosine}`);
  }
  assert.deepEqual(await embedText(fixtures[0]!),embeddings[0]);
  const cosine=(a:number[],b:number[])=>a.reduce((sum,n,j)=>sum+n*b[j]!,0)/(Math.hypot(...a)*Math.hypot(...b));
  const samePartition=(a:number[],b:number[])=>a.every((_,i)=>a.every((_,j)=>(a[i]===a[j])===(b[i]===b[j])));
  let maxPairwiseDelta=0,top1=0,top3=0,fixedMatches=0,autoMatches=0;
  for(const i of fixtures.keys()){
    for(const j of fixtures.keys())maxPairwiseDelta=Math.max(maxPairwiseDelta,Math.abs(cosine(baseline.vectors[i]!,baseline.vectors[j]!)-cosine(embeddings[i]!,embeddings[j]!)));
    const rank=(v:number[][])=>v.map((x,j)=>({j,score:cosine(v[i]!,x)})).filter(x=>x.j!==i).sort((a,b)=>b.score-a.score);
    const a=rank(baseline.vectors),b=rank(embeddings);
    if(a[0]!.j===b[0]!.j)top1++;
    if(a.slice(0,3).every(x=>b.slice(0,3).some(y=>x.j===y.j)))top3++;
  }
  for(const seed of [0,1,17,42]){
    for(const k of [2,3,4,5]){
      const a=kmeans(baseline.vectors,k,{seed,maxIterations:50}).clusters;
      const b=kmeans(embeddings,k,{seed,maxIterations:50}).clusters;
      if(samePartition(a,b))fixedMatches++;
    }
    const a=findOptimalK(baseline.vectors,5,seed),b=findOptimalK(embeddings,5,seed);
    if(a.k===b.k&&samePartition(a.clusters,b.clusters))autoMatches++;
  }
  const minCosine=Math.min(...embeddings.map((v,i)=>cosine(v,baseline.vectors[i]!)));
  console.log({fixtures:fixtures.length,minCosine,maxPairwiseDelta,top1,top3,fixedMatches,autoMatches});
  assert.ok(maxPairwiseDelta<.03);
  assert.ok(top1>=fixtures.length-1 && top3>=fixtures.length-2);
  assert.equal(fixedMatches,16);
  assert.equal(autoMatches,4);
});
