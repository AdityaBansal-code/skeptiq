import type { PriceSensitivity, VanWestendorpPricing } from "@repo/shared";

export function validPriceThresholds(p: VanWestendorpPricing): boolean {
  const values = [p.tooCheap, p.bargain, p.expensive, p.tooExpensive];
  return values.every(v => Number.isFinite(v) && v >= 0) && p.tooExpensive > 0 &&
    p.tooCheap <= p.bargain && p.bargain <= p.expensive && p.expensive <= p.tooExpensive &&
    /^[A-Z]{3}$/.test(p.currency);
}

function crossing(descending: number[], ascending: number[]): number {
  // Empirical curves are step functions. Check exact thresholds AND open
  // intervals; use the midpoint of the best flat intersection, not the
  // first grid sample (which misleadingly biases ties toward low prices).
  const points = [...new Set([...descending, ...ascending])].sort((a,b) => a-b);
  let best = Infinity, low = points[0]!, high = low;
  const evaluate = (a: number,b: number) => {
    const p = a + (b-a)/2;
    const difference = Math.abs(descending.filter(v => p <= v).length -
      ascending.filter(v => p >= v).length);
    if (difference < best) { best=difference; low=a; high=b; }
    else if (difference === best) high=b;
  };
  for (let i=0;i<points.length;i++) {
    evaluate(points[i]!,points[i]!);
    if (i+1<points.length) evaluate(points[i]!,points[i+1]!);
  }
  return low + (high-low)/2;
}

export function calculateSyntheticPriceSensitivity(prices: VanWestendorpPricing[]): PriceSensitivity | undefined {
  const valid = prices.filter(validPriceThresholds);
  if (valid.length < 2 || new Set(valid.map(p => p.currency)).size !== 1) return undefined;
  const currency = valid[0]!.currency;
  const pick = (key: "tooCheap"|"bargain"|"expensive"|"tooExpensive") => valid.map(p=>p[key]);
  const cheap=pick("tooCheap"), bargain=pick("bargain"), expensive=pick("expensive"), tooExpensive=pick("tooExpensive");
  const pmc=crossing(cheap,expensive), opp=crossing(cheap,tooExpensive),
    ipp=crossing(bargain,expensive), pme=crossing(bargain,tooExpensive);
  if (pmc > pme) return undefined;
  const fmt=(x:number)=>x.toLocaleString("en-US",{maximumFractionDigits:2});
  return {
    optimalPricePoint:opp, indifferencePricePoint:ipp, pointOfMarginalCheapness:pmc,
    pointOfMarginalExpensiveness:pme, acceptableRangeLow:pmc, acceptableRangeHigh:pme,
    currency, sampleSize:valid.length,
    priceRecommendation: `Synthetic panel pricing hypothesis: test ${currency} ${fmt(pmc)}-${fmt(pme)} with real buyers. Based on ${valid.length} simulated price responses, the optimal-price intersection is ${currency} ${fmt(opp)}. This is not measured willingness to pay.`,
  };
}
