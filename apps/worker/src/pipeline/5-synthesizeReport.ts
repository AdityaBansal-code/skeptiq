import {
  reportSummarySchema,
  type ReportSummary,
  type PriceSensitivity,
  type VanWestendorpPricing,
} from "@repo/shared";
import { GROQ_MODELS, jsonCompletion, TokenTracker } from "../ai/groq.js";
import { jobPool as pool, assertActiveLease, LeaseLostError, ParentAccessError } from "../lease.js";
import { logger } from "../logger.js";
import { EMBEDDING_VERSION } from "../ai/embedding.js";
import type { PersonaRecord } from "./1-generatePersonas.js";
import type { IndependentReaction } from "./2-independentReactions.js";
import type { ClusterRecord } from "./3-clustering.js";
import type { CrossTalkTurn } from "./4-crossTalk.js";

import { calculateSyntheticPriceSensitivity } from "./price-sensitivity.js";
export function calculateVanWestendorpPSM(reactions:IndependentReaction[]): PriceSensitivity|undefined {
  return calculateSyntheticPriceSensitivity(reactions.flatMap(r=>r.pricing?[r.pricing]:[]));
}

export async function synthesizeReport(
  jobId: string,
  ideaText: string,
  personas: PersonaRecord[],
  clusters: ClusterRecord[],
  reactions: IndependentReaction[],
  crossTalkTurns: CrossTalkTurn[],
  options?: {
    mode?: "segmentation" | "consensus";
    parentJobId?: string | null;
    seed?: number | null;
    tracker?: TokenTracker;
  }
): Promise<ReportSummary> {
  const mode = options?.mode ?? "segmentation";
  const parentJobId = options?.parentJobId;
  const isConsensusMode = mode === "consensus";

  logger.info("synthesizing final validation report with PSM, action plan & citations", {
    jobId,
    mode,
    isBranch: !!parentJobId,
  });

  const personaMap = new Map<string, PersonaRecord>(personas.map((p) => [p.id, p]));

  // 1. Fetch parent report if this is a branched pivot run
  let parentReport: ReportSummary | null = null;
  if (parentJobId) {
    try {
      const { rows } = await pool.query<{ summary_json: ReportSummary }>(
        `SELECT r.summary_json FROM simulation_jobs child
         JOIN simulation_jobs parent ON parent.id=child.parent_job_id
           AND parent.user_id=child.user_id AND parent.status='completed'
         JOIN ideas source_idea ON source_idea.id=parent.idea_id AND source_idea.user_id=parent.user_id
         LEFT JOIN reports r ON r.job_id=parent.id
         WHERE child.id=$1 AND parent.id=$2`,
        [jobId,parentJobId]
      );
      if (!rows[0]) throw new ParentAccessError();
      if (rows[0]?.summary_json) {
        parentReport = rows[0].summary_json;
        logger.info("loaded parent report for pivot delta comparison", { parentJobId });
      }
    } catch (err) {
      if(err instanceof LeaseLostError || err instanceof ParentAccessError) throw err;
      logger.warn("failed to fetch parent report for delta comparison", { error: String(err) });
    }
  }

  // 2. Compute Van Westendorp PSM Modeling
  const priceSensitivity = calculateVanWestendorpPSM(reactions);

  // 3. Summarize cognitive biases encountered
  const cognitiveBiasesEncountered = Array.from(
    new Set(
      personas
        .map((p) => p.profile.cognitiveBias)
        .filter((b): b is string => Boolean(b))
    )
  );

  // 4. Build transcript digest (safely capped for max panel and round sizes)
  const clusterSummaries = clusters
    .map((c) => {
      const clusterReactions = reactions
        .filter((r) => c.personaIds.includes(r.personaId))
        .slice(0, 3)
        .map((r) => `  - "${r.content}" (by ${r.personaName})`)
        .join("\n");
      return `### Segment: ${c.label} (${c.size} personas, ${Math.round((c.size / (personas.length || 1)) * 100)}% of panel)
Summary: ${c.summary}
Key Initial Reactions:
${clusterReactions}`;
    })
    .join("\n\n");

  const crossTalkDigest = crossTalkTurns
    .slice(-20)
    .map((t) => {
      const p = personaMap.get(t.personaId);
      return `Round ${t.roundNumber} - ${p?.profile.name || "Participant"} (${p?.profile.archetype || "User"}): "${t.content}"`;
    })
    .join("\n");

  const pivotBlock = parentReport
    ? `\nPREVIOUS RUN BENCHMARK (PARENT SIMULATION):
- Previous Verdict: "${parentReport.headline}"
- Previous Simulated Interest Range: ${parentReport.overallAdoptionLow}% – ${parentReport.overallAdoptionHigh}%
- Previous Major Dealbreakers: ${parentReport.crossCuttingObjections.join("; ")}
Compare this new pivot pitch directly against the previous benchmark. Fill the "pivotDelta" field in the output JSON.\n`
    : "";

  const systemPrompt = `You are an elite startup advisor, venture researcher, and methodology director.
You synthesize multi-agent focus group experiments into rigorous market validation reports with concrete decision-support action plans.
${pivotBlock}
SIMULATION MODE: "${mode.toUpperCase()}"

CRITICAL METHODOLOGICAL RULES:
1. Never collapse to a single vanity score. Numeric ranges are uncalibrated estimates from simulated personas, not measured adoption probabilities or forecasts. State this limitation in "caveats" and direct the user to real-user validation.
2. Highlight honest friction: Identify dealbreakers, unit economic doubts, and structural barriers.
3. Every segment must have adoptionLikelihoodLow <= adoptionLikelihoodHigh.
4. overallAdoptionLow MUST be <= overallAdoptionHigh.
5. Segment labels MUST exactly match the provided cluster labels (one segment per cluster). The panelSizeEffective must be ${personas.length}.
6. ACTION PLAN: You MUST formulate a concrete, decisive next-step validation roadmap ("actionPlan") that identifies the riskiest assumption, the cheapest test experiment to run with real human users, target interview profile, and exact invalidation threshold.
7. EVIDENCE CLAIMS: Provide 2 to 4 auditable claims ("evidenceClaims") citing specific persona names and verbatim excerpts from the dialogue.
${
  isConsensusMode
    ? `8. CONSENSUS MODE: Fill "consensusMetrics":
   - "convergenceScore": integer between 0 and 100 representing group alignment index
   - "universalAgreements": list of shared ground agreed upon across participants
   - "unresolvedContestations": list of fundamental irreconcilable divisions
   - "keyCompromisesRequired": specific feature/pricing concessions needed to align the room
   - "finalGroupStance": "strong_consensus" | "conditional_compromise" | "divided_stalemate" | "universal_rejection"`
    : ""
}
${
  parentReport
    ? `9. In "pivotDelta":
   - "previousAdoptionLow": ${parentReport.overallAdoptionLow}
   - "previousAdoptionHigh": ${parentReport.overallAdoptionHigh}
   - "deltaLow": (new overallAdoptionLow - previousAdoptionLow)
   - "deltaHigh": (new overallAdoptionHigh - previousAdoptionHigh)
   - "resolvedObjections": list of previous objections that this pivot successfully addressed
   - "newObjections": list of new friction points introduced by this pivot
   - "verdictComparison": 1-2 sentences comparing overall market appeal vs original pitch`
    : ""
}

Format strictly according to this JSON structure:
{
  "headline": "A sharp, 1-line verdict on the market viability and primary constraint",
  "segments": [
    {
      "label": "Segment Name",
      "sizePct": 40,
      "stance": "adopt" | "conditional" | "reject",
      "adoptionLikelihoodLow": 20,
      "adoptionLikelihoodHigh": 45,
      "keyObjections": ["objection 1", "objection 2"],
      "conditions": ["must have condition 1"],
      "notableQuotes": ["direct or paraphrased quote"]
    }
  ],
  "crossCuttingObjections": ["universal objection 1", "universal objection 2"],
  "overallAdoptionLow": 15,
  "overallAdoptionHigh": 40,
  "panelSizeEffective": ${personas.length},
  "caveats": ["sampling caveat 1", "operational caveat 2"],
  "actionPlan": {
    "riskiestAssumption": "The #1 unproven leap of faith",
    "cheapestValidationExperiment": "Low-cost real-world experiment (e.g. landing page test, mock concierge pilot, manual workflow)",
    "targetInterviewProfile": "Exact profile of 5 real humans to interview this week",
    "suggestedQuestions": ["Specific open-ended interview question 1", "Question 2"],
    "successThreshold": "Metric that confirms validation (e.g. >= 3/5 sign LOI)",
    "invalidationCriteria": "Finding that proves idea should be abandoned or pivoted"
  },
  "evidenceClaims": [
    {
      "claim": "Main factual takeaway or behavioral objection",
      "supportingPersonaNames": ["Name 1", "Name 2"],
      "opposingPersonaNames": ["Name 3"],
      "verbatimExcerpt": "Direct dialogue quote grounding this finding"
    }
  ]${
    isConsensusMode
      ? `,
  "consensusMetrics": {
    "convergenceScore": 65,
    "universalAgreements": ["Agreement 1", "Agreement 2"],
    "unresolvedContestations": ["Division 1"],
    "keyCompromisesRequired": ["Compromise 1"],
    "finalGroupStance": "conditional_compromise"
  }`
      : ""
  }${
    parentReport
      ? `,
  "pivotDelta": {
    "previousAdoptionLow": ${parentReport.overallAdoptionLow},
    "previousAdoptionHigh": ${parentReport.overallAdoptionHigh},
    "deltaLow": 0,
    "deltaHigh": 0,
    "resolvedObjections": ["string"],
    "newObjections": ["string"],
    "verdictComparison": "string"
  }`
      : ""
  }
}`;

  const userPrompt = `Product/Business Idea Under Evaluation:
"""
${ideaText}
"""

MARKET SEGMENTS & INITIAL REACTIONS:
${clusterSummaries}

CROSS-TALK DISCUSSION ROUNDS:
${crossTalkDigest}

Produce the comprehensive validation report JSON based on the simulated panel.`;

  await assertActiveLease();
  const report = await jsonCompletion({
    model: GROQ_MODELS.REASONING,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    schema: reportSummarySchema,
    temperature: 0.3,
    seed: options?.seed,
    tracker: options?.tracker,
  });

  if (parentReport && report.pivotDelta) {
    report.pivotDelta.parentJobId = parentJobId || undefined;
  }

  // Numerical fields we can measure come from stored simulation artifacts, not model guesses.
  report.panelSizeEffective = personas.length;
  const normalize=(value:string)=>value.trim().replace(/\s+/g," ").toLowerCase();
  const sources=[...reactions.map(r=>({name:r.personaName,content:r.content})),
    ...crossTalkTurns.map(t=>({name:personaMap.get(t.personaId)?.profile.name||"",content:t.content}))];
  const names=new Set(sources.map(s=>normalize(s.name)));
  const exactExcerpt=(excerpt:string)=>sources.find(s=>normalize(s.content).includes(normalize(excerpt.replace(/^["']|["']$/g,""))));
  report.evidenceClaims=report.evidenceClaims.flatMap(claim=>{
    const source=exactExcerpt(claim.verbatimExcerpt);
    if(!source || !normalize(claim.verbatimExcerpt))return [];
    const supporting=claim.supportingPersonaNames.filter(name=>names.has(normalize(name)));
    if(!supporting.some(name=>normalize(name)===normalize(source.name)))return [];
    return [{...claim,supportingPersonaNames:supporting,
      opposingPersonaNames:claim.opposingPersonaNames.filter(name=>names.has(normalize(name)))}];
  });
  for(const segment of report.segments){
    const cluster=clusters.find(c=>normalize(c.label)===normalize(segment.label));
    if(!cluster)throw new Error("Report segment labels must match the generated clusters.");
    segment.sizePct=100*cluster.size/Math.max(1,personas.length);
    segment.notableQuotes=segment.notableQuotes.filter(q=>Boolean(exactExcerpt(q)));
  }
  if(report.segments.length!==clusters.length || new Set(report.segments.map(s=>normalize(s.label))).size!==clusters.length)
    throw new Error("Report must describe each generated cluster exactly once.");
  // Never display a provider-invented pricing figure when survey thresholds
  // are missing or incomparable.
  delete report.priceSensitivity;
  if(priceSensitivity) report.priceSensitivity=priceSensitivity;
  else report.caveats.push("Insufficient comparable simulated pricing responses; no pricing range was estimated.");
  report.embeddingVersion = EMBEDDING_VERSION;
  if(parentReport && parentReport.embeddingVersion !== EMBEDDING_VERSION)
    report.caveats.push("The parent run used a different or unrecorded embedding runtime. Compare this simulated result directionally; numerical scores are not directly equivalent.");
  report.caveats.push("All adoption ranges and persona statements are synthetic, uncalibrated hypotheses, not measured demand.");
  report.caveats.push("Based on "+personas.length+" successful persona reactions and "+crossTalkTurns.length+" recorded dialogue turns.");

  if (cognitiveBiasesEncountered.length > 0) {
    report.cognitiveBiasesEncountered = cognitiveBiasesEncountered;
  }

  // Persist report into reports table
  await pool.query(
    `INSERT INTO reports (job_id, summary_json)
     VALUES ($1, $2)
     ON CONFLICT (job_id) DO UPDATE SET summary_json = $2, generated_at = NOW()`,
    [jobId, JSON.stringify(report)]
  );

  logger.info("report synthesized and persisted", {
    jobId,
    headline: report.headline,
    overallRange: `${report.overallAdoptionLow}% - ${report.overallAdoptionHigh}%`,
    hasPriceSensitivity: !!report.priceSensitivity,
    hasPivotDelta: !!report.pivotDelta,
    hasActionPlan: !!report.actionPlan,
    hasConsensusMetrics: !!report.consensusMetrics,
  });

  return report;
}
