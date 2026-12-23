export type StatementLine = {
  id: string;
  token: string;
  /** Raw amount in the asset's smallest unit. Never modified here. */
  amount: bigint;
  /** Asset decimals, e.g. 7 for XLM. */
  decimals: number;
  /** Unix ms timestamp the payment executed. */
  executedAt: number;
};

export type StatementRate = {
  token: string;
  /** Reporting currency code, e.g. "USD". */
  currency: string;
  /** Currency units per one whole token, as a decimal string. */
  rate: string;
  /** Unix ms timestamp the quote was observed. */
  observedAt: number;
  source: string;
};

export type ConvertedLine = {
  id: string;
  token: string;
  /** Original payment amount and decimals, copied as is. */
  amount: bigint;
  decimals: number;
  currency: string;
  currencyDecimals: number;
  status: "ok" | "unavailable";
  /** Rounded value in currency minor units, null when no price was available. */
  minorUnits: bigint | null;
  /** Unrounded value in minor units multiplied by 10^EXACT_SCALE. */
  exact: bigint | null;
  quote: StatementRate | null;
};

export type ConvertOptions = {
  currencyDecimals?: number;
  /** Quotes older than this at execution time are treated as unavailable. */
  maxAgeMs?: number;
};

export const EXACT_SCALE = 36;

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** Round half away from zero. */
export function divRound(n: bigint, d: bigint): bigint {
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (abs * 2n + d) / (2n * d);
  return neg ? -q : q;
}

export function parseRate(rate: string): { num: bigint; scale: number } {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (!m) throw new Error(`Invalid rate "${rate}"`);
  const frac = m[2] ?? "";
  const num = BigInt(m[1] + frac);
  if (num === 0n) throw new Error(`Nonpositive rate "${rate}"`);
  return { num, scale: frac.length };
}

/** Latest quote at or before execution time; ties go to the later source name. */
export function pickQuote(
  line: StatementLine,
  rates: StatementRate[],
  currency: string,
  maxAgeMs = Infinity,
): StatementRate | null {
  const token = line.token.toUpperCase();
  const cur = currency.toUpperCase();
  const pool = rates
    .filter(
      (r) =>
        r.token.toUpperCase() === token &&
        r.currency.toUpperCase() === cur &&
        r.observedAt <= line.executedAt,
    )
    .sort((a, b) => a.observedAt - b.observedAt || a.source.localeCompare(b.source));
  const best = pool[pool.length - 1] ?? null;
  return best && line.executedAt - best.observedAt <= maxAgeMs ? best : null;
}

export function convertLine(
  line: StatementLine,
  quote: StatementRate | null,
  currency: string,
  currencyDecimals = 2,
): ConvertedLine {
  const base = {
    id: line.id,
    token: line.token,
    amount: line.amount,
    decimals: line.decimals,
    currency: currency.toUpperCase(),
    currencyDecimals,
  };
  if (!quote) {
    return { ...base, status: "unavailable", minorUnits: null, exact: null, quote: null };
  }
  const { num, scale } = parseRate(quote.rate);
  const shift = EXACT_SCALE - line.decimals - scale;
  if (shift < 0) throw new RangeError(`Precision too high for line ${line.id}`);
  const exact = line.amount * num * pow10(currencyDecimals) * pow10(shift);
  return {
    ...base,
    status: "ok",
    minorUnits: divRound(exact, pow10(EXACT_SCALE)),
    exact,
    quote,
  };
}

/** Converts each line at the rate in force when it executed. Missing prices are never zero. */
export function convertStatementLines(
  lines: StatementLine[],
  rates: StatementRate[],
  currency: string,
  opts: ConvertOptions = {},
): ConvertedLine[] {
  const cd = opts.currencyDecimals ?? 2;
  return lines.map((line) =>
    convertLine(line, pickQuote(line, rates, currency, opts.maxAgeMs), currency, cd),
  );
}

/** Formats minor units with the reporting currency spelled out, e.g. "12.34 USD". */
export function formatReporting(minorUnits: bigint, currency: string, currencyDecimals = 2): string {
  const neg = minorUnits < 0n;
  const abs = neg ? -minorUnits : minorUnits;
  const unit = pow10(currencyDecimals);
  const whole = abs / unit;
  const frac = (abs % unit).toString().padStart(currencyDecimals, "0");
  const body = currencyDecimals > 0 ? `${whole}.${frac}` : `${whole}`;
  return `${neg ? "-" : ""}${body} ${currency.toUpperCase()}`;
}
