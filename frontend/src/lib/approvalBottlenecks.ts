/**
 * #1238 — approval bottlenecks by stage. Durations are scoped by
 * (network, treasury); an unknown duration is `null` and is never treated as 0.
 */
export type StageObservation = {
  network: string;
  treasury: string;
  stage: string;
  /** Seconds a proposal waited in this stage; null when unknown. */
  waitSecs: number | null;
};

export type BottleneckRow = {
  stage: string;
  samples: number;
  /** null when no stage observation had a known duration. */
  medianSecs: number | null;
  maxSecs: number | null;
};

function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
}

export function summarizeBottlenecks(
  observations: StageObservation[],
  scope: { network: string; treasury: string },
  stages: string[],
): BottleneckRow[] {
  const byStage = new Map<string, number[]>(stages.map((s) => [s, []]));
  for (const o of observations) {
    if (o.network !== scope.network || o.treasury !== scope.treasury) continue;
    const bucket = byStage.get(o.stage);
    if (!bucket || o.waitSecs === null) continue;
    bucket.push(o.waitSecs);
  }
  return stages.map((stage) => {
    const vals = (byStage.get(stage) ?? []).slice().sort((a, b) => a - b);
    return {
      stage,
      samples: vals.length,
      medianSecs: median(vals),
      maxSecs: vals.length ? vals[vals.length - 1] : null,
    };
  });
}
