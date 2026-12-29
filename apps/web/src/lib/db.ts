import pg from "pg";

const connectionString = process.env.DATABASE_URL;
const isLocal = !connectionString || /@(localhost|127\.0\.0\.1|::1)[:/]/.test(connectionString);

// Global singleton pattern to prevent multiple pools during Next.js hot-reloading
const globalForPg = globalThis as unknown as { pgPool?: pg.Pool };

export const pool =
  globalForPg.pgPool ??
  new pg.Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    statement_timeout: 30_000,
    query_timeout: 30_000,
  });

pool.on("error", (err) => {
  console.error("[web pg pool error]", err instanceof Error ? err.message : String(err));
});

if (process.env.NODE_ENV !== "production") {
  globalForPg.pgPool = pool;
}

export interface SimulationJobSummary {
  id: string;
  ideaId: string;
  ideaText: string;
  status: string;
  mode: string;
  panelSize: number;
  audiencePreset: string;
  rounds: number;
  debateLevel: string;
  parentJobId: string | null;
  branchLabel: string | null;
  shareToken: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  inputTokens: number;
  outputTokens: number;
  headline: string | null;
  marketScore: number | null;
  adoptionLow: number | null;
  adoptionHigh: number | null;
  fatalDealbreakers: string[];
  actionPlan: any | null;
  consensusMetrics: any | null;
  priceSensitivity: any | null;
}

export interface DashboardAnalytics {
  avgMarketFit: number;
  avgAdoptionLow: number;
  avgAdoptionHigh: number;
  topConcern: string;
  recommendedNextStep: string;
  sentiment: {
    positive: number;
    neutral: number;
    negative: number;
  };
  personaDistribution: {
    earlyAdopters: number;
    pragmaticBuyers: number;
    skeptics: number;
    priceSensitive: number;
  };
  totalSimulations: number;
  activeCount: number;
  completedCount: number;
  totalPersonas: number;
  totalTokens: number;
}

export interface PersonaItem {
  id: string;
  jobId: string;
  ideaText: string;
  simulationLabel: string;
  name: string;
  role: string;
  archetype: string;
  technicalLevel: string;
  relevanceTag: string;
  priceBandMax: number | null;
  status: string;
  objection: string | null;
  relationshipToIdea: string | null;
  currentAlternative: string | null;
  cognitiveBias: string | null;
  switchingFriction: string | null;
  clusterLabel: string | null;
  createdAt: string;
}

export interface ReportItem {
  id: string;
  jobId: string;
  ideaText: string;
  headline: string;
  verdict: string;
  overallAdoptionLow: number | null;
  overallAdoptionHigh: number | null;
  segments: {stance:string;sizePct:number}[];
  priceSensitivity: any;
  actionPlan: any;
  consensusMetrics: any;
  fatalDealbreakers: string[];
  cognitiveBiases: string[];
  shareToken: string | null;
  createdAt: string;
}

export async function getUserSimulations(userId: string): Promise<SimulationJobSummary[]> {
  try {
    const jobsRes = await pool.query(
      `SELECT j.id, j.idea_id, j.status, j.mode, j.panel_size, j.audience_preset,
              j.rounds, j.debate_level, j.parent_job_id, j.branch_label, j.share_token,
              j.created_at, j.started_at, j.completed_at,
              coalesce(j.input_tokens, 0) as input_tokens,
              coalesce(j.output_tokens, 0) as output_tokens,
              i.raw_text as idea_text,
              r.summary_json
         FROM simulation_jobs j
         JOIN ideas i ON i.id = j.idea_id AND i.user_id = j.user_id
         LEFT JOIN reports r ON r.job_id = j.id
        WHERE j.user_id = $1
        ORDER BY j.created_at DESC`,
      [userId]
    );

    return jobsRes.rows.map((r) => {
      const summary = r.summary_json || {};
      const low = summary.overallAdoptionLow != null ? Number(summary.overallAdoptionLow) : null;
      const high = summary.overallAdoptionHigh != null ? Number(summary.overallAdoptionHigh) : null;
      const avgAdoption = low != null && high != null ? Math.round((low + high) / 2) : null;

      const dealbreakers = Array.isArray(summary.fatalDealbreakers)
        ? summary.fatalDealbreakers
        : Array.isArray(summary.crossCuttingObjections)
        ? summary.crossCuttingObjections
        : [];

      return {
        id: r.id,
        ideaId: r.idea_id,
        ideaText: r.idea_text,
        status: r.status,
        mode: r.mode,
        panelSize: r.panel_size,
        audiencePreset: r.audience_preset || "general_consumer",
        rounds: r.rounds || 12,
        debateLevel: r.debate_level || "standard",
        parentJobId: r.parent_job_id,
        branchLabel: r.branch_label,
        shareToken: r.share_token,
        createdAt: r.created_at?.toISOString?.() || String(r.created_at),
        startedAt: r.started_at ? r.started_at.toISOString?.() || String(r.started_at) : null,
        completedAt: r.completed_at ? r.completed_at.toISOString?.() || String(r.completed_at) : null,
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        headline: summary.headline || null,
        marketScore: avgAdoption,
        adoptionLow: low,
        adoptionHigh: high,
        fatalDealbreakers: dealbreakers,
        actionPlan: summary.actionPlan || null,
        consensusMetrics: summary.consensusMetrics || null,
        segments: Array.isArray(summary.segments)?summary.segments:[],
        priceSensitivity: summary.priceSensitivity || null,
      };
    });
  } catch (err) {
    console.error("[getUserSimulations error]", err);
    return [];
  }
}

export async function getUserPersonas(userId: string): Promise<PersonaItem[]> {
  try {
    const personasRes = await pool.query(
      `SELECT p.id, p.job_id, p.profile, p.status, p.created_at,
              i.raw_text as idea_text,
              coalesce(r.summary_json->>'headline', left(i.raw_text, 88)) as simulation_label,
              c.label as cluster_label
         FROM personas p
         JOIN simulation_jobs j ON j.id = p.job_id
         JOIN ideas i ON i.id = j.idea_id AND i.user_id = j.user_id
         LEFT JOIN reports r ON r.job_id = j.id
         LEFT JOIN clusters c ON c.id = p.cluster_id AND c.job_id = p.job_id
        WHERE j.user_id = $1
        ORDER BY p.created_at DESC
        LIMIT 150`,
      [userId]
    );

    return personasRes.rows.map((p) => {
      const prof = p.profile || {};
      return {
        id: p.id,
        jobId: p.job_id,
        ideaText: p.idea_text,
        simulationLabel: p.simulation_label || "Untitled simulation",
        name: prof.name || "Participant",
        role:
          typeof prof.demographics === "string"
            ? prof.demographics
            : prof.demographics?.occupation || prof.archetype || "Market Evaluator",
        archetype: prof.archetype || "Market Evaluator",
        technicalLevel: prof.technicalLevel || "intermediate",
        relevanceTag: prof.targetRelevance || "Not specified",
        priceBandMax: prof.priceBandMax != null ? Number(prof.priceBandMax) : null,
        status: p.status,
        objection: Array.isArray(prof.wouldSayNoIf) ? prof.wouldSayNoIf.join("; ") : null,
        relationshipToIdea: prof.relationshipToIdea || prof.targetRelevance || null,
        currentAlternative: prof.currentAlternative || null,
        cognitiveBias: prof.cognitiveBias || null,
        switchingFriction: prof.switchingFriction || null,
        clusterLabel: p.cluster_label || null,
        createdAt: p.created_at?.toISOString?.() || String(p.created_at),
      };
    });
  } catch (err) {
    console.error("[getUserPersonas error]", err);
    return [];
  }
}

export async function getUserReports(userId: string): Promise<ReportItem[]> {
  try {
    const reportsRes = await pool.query(
      `SELECT r.id, r.job_id, r.summary_json, r.generated_at,
              j.share_token, i.raw_text as idea_text
         FROM reports r
         JOIN simulation_jobs j ON j.id = r.job_id
         JOIN ideas i ON i.id = j.idea_id AND i.user_id = j.user_id
        WHERE j.user_id = $1
          AND j.status = 'completed'
        ORDER BY r.generated_at DESC`,
      [userId]
    );

    return reportsRes.rows.map((r) => {
      const summary = r.summary_json || {};
      return {
        id: r.id,
        jobId: r.job_id,
        ideaText: r.idea_text,
        headline: summary.headline || "Market Analysis",
        verdict: summary.headline || "Evaluated",
        overallAdoptionLow: typeof summary.overallAdoptionLow==="number"?summary.overallAdoptionLow:null,
        overallAdoptionHigh: typeof summary.overallAdoptionHigh==="number"?summary.overallAdoptionHigh:null,
        segments: Array.isArray(summary.segments)?summary.segments:[],
        priceSensitivity: summary.priceSensitivity || null,
        actionPlan: summary.actionPlan || null,
        consensusMetrics: summary.consensusMetrics || null,
        fatalDealbreakers: Array.isArray(summary.fatalDealbreakers)
          ? summary.fatalDealbreakers
          : Array.isArray(summary.crossCuttingObjections)
          ? summary.crossCuttingObjections
          : [],
        cognitiveBiases: Array.isArray(summary.cognitiveBiases) ? summary.cognitiveBiases : [],
        shareToken: r.share_token,
        createdAt: r.generated_at?.toISOString?.() || String(r.generated_at),
      };
    });
  } catch (err) {
    console.error("[getUserReports error]", err);
    return [];
  }
}

export async function getUserDashboardData(userId: string): Promise<{
  simulations: SimulationJobSummary[];
  analytics: DashboardAnalytics;
  personas: PersonaItem[];
  reports: ReportItem[];
}> {
  try {
    // 1. Fetch simulation jobs, personas, and reports in parallel
    const [simulations, personas, reports] = await Promise.all([
      getUserSimulations(userId),
      getUserPersonas(userId),
      getUserReports(userId),
    ]);

    // Aggregate stored simulation outputs; these are not measured market outcomes.
    const completed = simulations.filter((s) => s.status === "completed" && s.marketScore != null);

    const avgMarketFit =
      completed.length > 0
        ? Math.round(completed.reduce((acc, c) => acc + (c.marketScore || 0), 0) / completed.length)
        : 0;

    const avgAdoptionLow =
      completed.length > 0
        ? Math.round(completed.reduce((acc, c) => acc + (c.adoptionLow || 0), 0) / completed.length)
        : 0;

    const avgAdoptionHigh =
      completed.length > 0
        ? Math.round(completed.reduce((acc, c) => acc + (c.adoptionHigh || 0), 0) / completed.length)
        : 0;

    // Collect real most frequent objection across all simulations
    const objectionCounts: Record<string, number> = {};
    for (const sim of simulations) {
      for (const d of sim.fatalDealbreakers) {
        const clean = d.trim();
        if (clean.length > 3) {
          objectionCounts[clean] = (objectionCounts[clean] || 0) + 1;
        }
      }
    }
    const sortedObjections = Object.entries(objectionCounts).sort((a, b) => b[1] - a[1]);
    const topConcern = sortedObjections[0]?.[0] || "No objections recorded";

    // Real recommended next step from latest report
    const latestReportWithAction = reports.find((r) => r.actionPlan?.cheapestValidationExperiment);
    const recommendedNextStep =
      latestReportWithAction?.actionPlan?.cheapestValidationExperiment ||
      "No experiment recorded yet";

    const totalSimulations = simulations.length;
    const activeCount = simulations.filter((s) => s.status !== "completed" && s.status !== "failed").length;
    const completedCount = completed.length;
    const totalPersonas = personas.length;
    const totalTokens = simulations.reduce((acc, s) => acc + s.inputTokens + s.outputTokens, 0);

    // Compute REAL persona archetypes distribution from actual persona profiles
    let earlyCount = 0;
    let pragmaticCount = 0;
    let skepticCount = 0;
    let priceCount = 0;

    for (const p of personas) {
      const arch = (p.archetype + " " + p.role).toLowerCase();
      if (arch.includes("early") || arch.includes("adopter") || arch.includes("convenience") || arch.includes("first")) {
        earlyCount++;
      } else if (arch.includes("skeptic") || arch.includes("distrust") || arch.includes("loyal")) {
        skepticCount++;
      } else if (arch.includes("price") || arch.includes("thrifty") || arch.includes("cost")) {
        priceCount++;
      } else {
        pragmaticCount++;
      }
    }

    const denom = totalPersonas || 1;
    const earlyPct = Math.round((earlyCount / denom) * 100);
    const skepticPct = Math.round((skepticCount / denom) * 100);
    const pricePct = Math.round((priceCount / denom) * 100);
    const pragmaticPct = totalPersonas ? Math.max(0, 100 - earlyPct - skepticPct - pricePct) : 0;

    // Sentiment derived from completed simulation estimates.
    const observed = reports.flatMap(r=>r.segments).filter(x=>["adopt","conditional","reject"].includes(x.stance)&&Number.isFinite(x.sizePct)&&x.sizePct>=0);
    const weight=observed.reduce((total,s)=>total+s.sizePct,0);
    const share=(stance:string)=>weight?Math.round(100*observed.filter(s=>s.stance===stance).reduce((total,s)=>total+s.sizePct,0)/weight):0;
    const positiveSentiment=share("adopt"),neutralSentiment=share("conditional"),negativeSentiment=weight?100-positiveSentiment-neutralSentiment:0;

    const analytics: DashboardAnalytics = {
      avgMarketFit,
      avgAdoptionLow,
      avgAdoptionHigh,
      topConcern,
      recommendedNextStep,
      sentiment: {
        positive: positiveSentiment,
        neutral: neutralSentiment,
        negative: negativeSentiment,
      },
      personaDistribution: {
        earlyAdopters: earlyPct,
        pragmaticBuyers: pragmaticPct,
        skeptics: skepticPct,
        priceSensitive: pricePct,
      },
      totalSimulations,
      activeCount,
      completedCount,
      totalPersonas,
      totalTokens,
    };

    return {
      simulations,
      analytics,
      personas,
      reports,
    };
  } catch (err) {
    console.error("[getUserDashboardData real error]", err);
    return {
      simulations: [],
      analytics: {
        avgMarketFit: 0,
        avgAdoptionLow: 0,
        avgAdoptionHigh: 0,
        topConcern: "None recorded",
        recommendedNextStep: "Launch a simulation to generate validation data",
        sentiment: { positive: 0, neutral: 0, negative: 0 },
        personaDistribution: {
          earlyAdopters: 0,
          pragmaticBuyers: 0,
          skeptics: 0,
          priceSensitive: 0,
        },
        totalSimulations: 0,
        activeCount: 0,
        completedCount: 0,
        totalPersonas: 0,
        totalTokens: 0,
      },
      personas: [],
      reports: [],
    };
  }
}
