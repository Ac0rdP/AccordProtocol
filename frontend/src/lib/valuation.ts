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
