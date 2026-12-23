export type InflowStatus = 'expected' | 'confirmed';

export interface DatedInflow {
  date: string;
  token: string;
  amount: number;
  status: InflowStatus;
}

export interface AssetInflowSummary {
  expected: number;
  confirmed: number;
  total: number;
}

export function summarizeInflowsByDateAndToken(
  inflows: readonly DatedInflow[]
): Record<string, Record<string, AssetInflowSummary>> {
  const summary: Record<string, Record<string, AssetInflowSummary>> = {};
  for (const inflow of inflows) {
    if (!summary[inflow.date]) summary[inflow.date] = {};
    if (!summary[inflow.date][inflow.token]) {
      summary[inflow.date][inflow.token] = { expected: 0, confirmed: 0, total: 0 };
    }
    const entry = summary[inflow.date][inflow.token];
    if (inflow.status === 'confirmed') {
      entry.confirmed += inflow.amount;
    } else {
      entry.expected += inflow.amount;
    }
    entry.total += inflow.amount;
  }
  return summary;
}
