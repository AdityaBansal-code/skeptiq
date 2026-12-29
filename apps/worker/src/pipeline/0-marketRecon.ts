import { jobPool as pool, assertActiveLease, LeaseLostError, ParentAccessError } from "../lease.js";
import { logger } from "../logger.js";
import { performMarketRecon, type MarketContext } from "../ai/search.js";

export async function stepMarketRecon(
  jobId: string,
  ideaText: string,
  options?: { parentJobId?: string | null }
): Promise<MarketContext> {
  const parentJobId = options?.parentJobId;

  // If this is a pivot branch, reuse the parent's market context to ensure controlled A/B evaluation
  if (parentJobId) {
    try {
      const { rows } = await pool.query<{ market_context: MarketContext | string }>(
        `SELECT parent.market_context FROM simulation_jobs child
         JOIN simulation_jobs parent ON parent.id=child.parent_job_id
           AND parent.user_id=child.user_id AND parent.status='completed'
         JOIN ideas source_idea ON source_idea.id=parent.idea_id AND source_idea.user_id=parent.user_id
         WHERE child.id=$1 AND parent.id=$2`,
        [jobId,parentJobId]
      );
      if (!rows[0]) throw new ParentAccessError();
      if (rows[0]?.market_context) {
        const parentContext: MarketContext =
          typeof rows[0].market_context === "string"
            ? JSON.parse(rows[0].market_context)
            : rows[0].market_context;

        const clonedContext: MarketContext = {
          ...parentContext,
          isClonedFromParent: true,
        };

        await pool.query(
          `UPDATE simulation_jobs SET market_context = $1 WHERE id = $2`,
          [JSON.stringify(clonedContext), jobId]
        );

        logger.info("reused parent market context for isolated pivot A/B evaluation", {
          jobId,
          parentJobId,
          competitors: clonedContext.topCompetitors,
        });

        return clonedContext;
      }
    } catch (err) {
      if(err instanceof LeaseLostError || err instanceof ParentAccessError) throw err;
      logger.warn("failed to clone parent market context, performing fresh recon", {
        jobId,
        parentJobId,
        error: String(err),
      });
    }
  }

  logger.info("starting fresh market recon phase", { jobId });
  await assertActiveLease();
  const marketContext = await performMarketRecon(ideaText);

  await pool.query(
    `UPDATE simulation_jobs SET market_context = $1 WHERE id = $2`,
    [JSON.stringify(marketContext), jobId]
  );

  logger.info("market recon phase completed", {
    jobId,
    competitors: marketContext.topCompetitors,
    pricing: marketContext.typicalPricingModels,
  });

  return marketContext;
}
