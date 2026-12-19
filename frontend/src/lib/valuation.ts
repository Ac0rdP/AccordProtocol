/** A payment line with the rate that converted it, if one was found. */
export type ValuationLine = {
  id: string;
  asset: string;
  /** Original payment amount as a decimal string. Never altered. */
  nativeAmount: string;
  reportingCurrency: string;
  /** Converted amount, or null when no rate was available. */
  reportingAmount: string | null;
  rate: { value: string; source: string; sourceId: string; timestamp: number } | null;
};

export type AssetCoverage = {
  asset: string;
  priced: number;
  unpriced: number;
  /** Native total of the unpriced lines, as a decimal string. */
  unpricedNative: string;
};

export type ValuationCoverage = {
  assets: AssetCoverage[];
  partial: boolean;
  label: string;
};

function scaled(value: string): { whole: bigint; digits: number } {
  const [int = "0", frac = ""] = value.replace(/,/g, "").trim().split(".");
  return { whole: BigInt(int + frac), digits: frac.length };
}

function sumDecimals(values: string[]): string {
  const parsed = values.map(scaled);
  const digits = Math.max(0, ...parsed.map((p) => p.digits));
  const total = parsed.reduce((sum, p) => sum + p.whole * 10n ** BigInt(digits - p.digits), 0n);
  const text = total.toString().padStart(digits + 1, "0");
  if (digits === 0) return text;
  return `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

/** Counts priced and unpriced lines per asset and keeps unpriced amounts in their own unit. */
export function valuationCoverage(lines: ValuationLine[]): ValuationCoverage {
  const byAsset = new Map<string, { priced: number; unpriced: string[] }>();
  for (const line of lines) {
    const entry = byAsset.get(line.asset) ?? { priced: 0, unpriced: [] };
    if (line.reportingAmount === null) entry.unpriced.push(line.nativeAmount);
    else entry.priced += 1;
    byAsset.set(line.asset, entry);
  }
  const assets = [...byAsset.entries()].map(([asset, e]) => ({
    asset,
    priced: e.priced,
    unpriced: e.unpriced.length,
    unpricedNative: sumDecimals(e.unpriced),
  }));
  const partial = assets.some((a) => a.unpriced > 0);
  return {
    assets,
    partial,
    label: partial ? "Partial total: some lines have no conversion rate" : "All lines priced",
  };
}

/** Source, time and rate behind one converted line, or null when it was never converted. */
export function quoteProvenance(line: ValuationLine) {
  if (!line.rate) return null;
  const at = new Date(line.rate.timestamp).toISOString();
  return {
    source: line.rate.source,
    sourceId: line.rate.sourceId,
    timestamp: at,
    rate: line.rate.value,
    text: `${line.asset} to ${line.reportingCurrency} at ${line.rate.value} from ${line.rate.source} (${at})`,
  };
}

function cell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Native and reporting amounts side by side. A missing conversion stays blank. */
export function statementCsv(lines: ValuationLine[]): string {
  const rows = lines.map((l) =>
    [l.id, l.asset, l.nativeAmount, l.asset, l.reportingAmount ?? "", l.reportingCurrency]
      .map(cell)
      .join(","),
  );
  return ["id,asset,native_amount,native_unit,reporting_amount,reporting_unit", ...rows].join("\n");
}
