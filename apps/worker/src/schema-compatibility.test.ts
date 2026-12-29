import assert from "node:assert/strict";
import { test } from "node:test";
import { createJobInputSchema, personaProfileSchema, personaGenerationResultSchema, reportSummarySchema, reportSegmentSchema, vanWestendorpPricingSchema, jobStatusSchema } from "@repo/shared";

test("job inputs preserve defaults and reject invalid panel and webhook",()=>{
  const input={ideaText:"An illustrative pickup repair service for renters.",config:{}};
  const parsed=createJobInputSchema.parse(input);
  assert.deepEqual(parsed.config,{mode:"segmentation",panelSize:6,debateLevel:"standard",rounds:12,audiencePreset:"general_consumer",seed:null,webhookUrl:null,segmentCount:null});
  assert.equal(createJobInputSchema.safeParse({...input,config:{panelSize:31}}).success,false);
  assert.equal(createJobInputSchema.safeParse({...input,config:{webhookUrl:"http://example.com"}}).success,false);
  assert.equal(jobStatusSchema.safeParse("market_recon").success,true);
});
test("persona preprocessing and pricing default remain compatible",()=>{
  const input={name:"Synthetic person",archetype:"Renter",demographics:{occupation:"Teacher",age:31},psychographics:"Cautious",relationshipToIdea:"Potential buyer",caresAbout:"Reliable collection",wouldSayNoIf:["Unknown quote"]};
  const parsed=personaProfileSchema.parse(input);
  assert.equal(parsed.demographics,"occupation: Teacher; age: 31");
  assert.deepEqual(parsed.caresAbout,["Reliable collection"]);
  assert.deepEqual(personaGenerationResultSchema.parse({personas:[input]}).personas,[parsed]);
  assert.equal(personaGenerationResultSchema.safeParse({personas:Array(51).fill(input)}).success,false);
  assert.equal(vanWestendorpPricingSchema.parse({tooCheap:10,bargain:20,expensive:30,tooExpensive:40}).currency,"USD");
});
test("existing synthetic report shape round-trips without new fabricated fields",()=>{
  const segment={label:"Price cautious",sizePct:100,stance:"conditional",adoptionLikelihoodLow:10,adoptionLikelihoodHigh:20};
  const report={headline:"Test pricing first",segments:[segment],overallAdoptionLow:10,overallAdoptionHigh:20,panelSizeEffective:3};
  const parsed=reportSummarySchema.parse(report);
  assert.deepEqual(parsed.segments,[{...segment,keyObjections:[],conditions:[],notableQuotes:[]}]);
  assert.deepEqual(parsed.crossCuttingObjections,[]);
  assert.deepEqual(parsed.evidenceClaims,[]);
  assert.equal("priceSensitivity" in parsed,false);
  assert.equal("embeddingVersion" in parsed,false);
  const versioned={...parsed,embeddingVersion:"minilm-l6-v2-q8-751bff3-legacy-normalizer-v1-ort1.31.1"};
  assert.deepEqual(reportSummarySchema.parse(versioned),versioned);
  assert.deepEqual(reportSummarySchema.parse(JSON.parse(JSON.stringify(parsed))),parsed);
  assert.equal(reportSummarySchema.safeParse({...report,overallAdoptionHigh:5}).success,false);
  assert.equal(reportSummarySchema.safeParse({...report,panelSizeEffective:0}).success,false);
  assert.equal(reportSegmentSchema.safeParse({...segment,adoptionLikelihoodHigh:5}).success,false);
});
