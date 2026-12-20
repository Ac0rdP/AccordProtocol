import type { StatementRate } from "./statementConversion";

export type RateDeviation = {
  token: string;
  currency: string;
  observedAtA: number;
  observedAtB: number;
  rateA: string;
  rateB: string;
  /** Absolute difference as a percentage of source A. */
  deviationPct: number;
  flagged: boolean;
};

export type RateComparison = {
  matched: RateDeviation[];
  flagged: RateDeviation[];
  unmatchedA: StatementRate[];
  unmatchedB: StatementRate[];
};

export type CompareOptions = {
  /** Flag matched pairs whose deviation is above this percentage. */
  thresholdPct?: number;
  /** Max gap in ms between two observations to align them. */
  toleranceMs?: number;
};

const pairKey = (r: StatementRate) => `${r.token.toUpperCase()}/${r.currency.toUpperCase()}`;

function value(r: StatementRate): number {
  const n = Number(r.rate);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid rate "${r.rate}" from ${r.source}`);
  return n;
}

/** Aligns two sources by asset and observation time, then flags large deviations. */
export function compareSources(
  a: StatementRate[],
  b: StatementRate[],
  opts: CompareOptions = {},
): RateComparison {
  const thresholdPct = opts.thresholdPct ?? 1;
  const toleranceMs = opts.toleranceMs ?? 0;
  const used = new Set<StatementRate>();
  const matched: RateDeviation[] = [];
  const unmatchedA: StatementRate[] = [];

  const sortedA = [...a].sort((x, y) => x.observedAt - y.observedAt);
  for (const qa of sortedA) {
    let best: StatementRate | null = null;
    for (const qb of b) {
      if (used.has(qb) || pairKey(qb) !== pairKey(qa)) continue;
      const gap = Math.abs(qb.observedAt - qa.observedAt);
      if (gap > toleranceMs) continue;
      if (!best || gap < Math.abs(best.observedAt - qa.observedAt)) best = qb;
    }
    if (!best) {
      unmatchedA.push(qa);
      continue;
    }
    used.add(best);
    const deviationPct = (Math.abs(value(best) - value(qa)) / value(qa)) * 100;
    matched.push({
      token: qa.token.toUpperCase(),
      currency: qa.currency.toUpperCase(),
      observedAtA: qa.observedAt,
      observedAtB: best.observedAt,
      rateA: qa.rate,
      rateB: best.rate,
      deviationPct,
      flagged: deviationPct > thresholdPct,
    });
  }
  const unmatchedB = b.filter((q) => !used.has(q));
  return { matched, flagged: matched.filter((m) => m.flagged), unmatchedA, unmatchedB };
}
