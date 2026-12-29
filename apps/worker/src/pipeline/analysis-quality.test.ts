import assert from "node:assert/strict";
import test from "node:test";
import { computeSilhouetteScore } from "./3-clustering.js";
import { calculateVanWestendorpPSM } from "./5-synthesizeReport.js";
import type { IndependentReaction } from "./2-independentReactions.js";

test("a singleton cluster contributes zero silhouette", () => {
  const expected = (0.99 + 98 / 99) / 3;
  assert.ok(Math.abs(computeSilhouetteScore([[0], [1], [100]], [0, 0, 1]) - expected) < 1e-12);
});
test("all-identical or single-cluster samples have zero silhouette", () => {
  assert.equal(computeSilhouetteScore([[0], [0], [0], [0]], [0, 1, 1, 1]), 0);
  assert.equal(computeSilhouetteScore([[0], [1], [2]], [0, 0, 0]), 0);
});
const sample = (currency = "USD"): IndependentReaction => ({
  turnId: "t", personaId: "p", personaName: "Test persona", content: "Example", embedding: [0, 1],
  pricing: { tooCheap: 10, bargain: 20, expensive: 30, tooExpensive: 40, currency },
});
test("flat intersections use their midpoint rather than the first grid point", () => {
  const result = calculateVanWestendorpPSM([sample(), sample()]);
  assert.ok(result);
  assert.deepEqual([result.pointOfMarginalCheapness, result.optimalPricePoint, result.indifferencePricePoint, result.pointOfMarginalExpensiveness], [20, 25, 25, 30]);
  assert.deepEqual([result.acceptableRangeLow, result.acceptableRangeHigh], [20, 30]);
  assert.match(result.priceRecommendation, /simulated|synthetic/i);
  assert.match(result.priceRecommendation,/20-30/);
  assert.doesNotMatch(result.priceRecommendation,/\?/);
  assert.doesNotMatch(result.priceRecommendation, /immediate buyer rejection/i);
});
test("mixed currencies are not relabelled into one price scale", () => {
  assert.equal(calculateVanWestendorpPSM([sample("USD"), sample("INR")]), undefined);
});
test("out-of-order price thresholds do not produce invented price signals", () => {
  const invalid = sample();
  invalid.pricing!.bargain = 100;
  assert.equal(calculateVanWestendorpPSM([sample(), invalid]), undefined);
});
