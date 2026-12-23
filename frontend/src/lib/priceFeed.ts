export type PriceQuote = {
  /** USD price per token unit. */
  usd: number;
  /** Unix ms timestamp of the quote. */
  updatedAt: number;
};

export type PriceMap = Record<string, PriceQuote>;

/** CoinGecko ids for tokens the vault commonly holds. */
const COINGECKO_IDS: Record<string, string> = {
  XLM: "stellar",
  USDC: "usd-coin",
  EURC: "euro-coin",
  BTC: "bitcoin",
  ETH: "ethereum",
};

const DEFAULT_FEED_URL = "https://api.coingecko.com/api/v3/simple/price";

function feedUrl(): string {
  return import.meta.env.VITE_PRICE_FEED_URL || DEFAULT_FEED_URL;
}

export function supportsFiat(token: string): boolean {
  return token.toUpperCase() in COINGECKO_IDS;
}

/** Fetches USD prices for the given token symbols. Unknown tokens are skipped. */
export async function fetchUsdPrices(
  tokens: string[],
  fetcher: typeof fetch = fetch,
): Promise<PriceMap> {
  const symbols = [...new Set(tokens.map((t) => t.toUpperCase()))].filter(supportsFiat);
  if (symbols.length === 0) return {};

  const ids = symbols.map((s) => COINGECKO_IDS[s]).join(",");
  const res = await fetcher(
    `${feedUrl()}?ids=${ids}&vs_currencies=usd&include_last_updated_at=true`,
  );
  if (!res.ok) throw new Error(`Price feed returned ${res.status}`);
  const body = (await res.json()) as Record<string, { usd?: number; last_updated_at?: number }>;

  const prices: PriceMap = {};
  for (const symbol of symbols) {
    const entry = body[COINGECKO_IDS[symbol]];
    if (typeof entry?.usd === "number") {
      prices[symbol] = {
        usd: entry.usd,
        updatedAt: (entry.last_updated_at ?? Math.floor(Date.now() / 1000)) * 1000,
      };
    }
  }
  return prices;
}

export function toFiat(amount: string, quote: PriceQuote): number | null {
  const n = Number.parseFloat(amount.replace(/,/g, ""));
  return Number.isFinite(n) ? n * quote.usd : null;
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value < 1 ? 4 : 2,
  }).format(value);
}

export function formatFreshness(updatedAt: number, now: number = Date.now()): string {
  const mins = Math.max(0, Math.round((now - updatedAt) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${Math.round(mins / 60)} h ago`;
}

export type HistoricalRate = {
  token: string;
  /** Reporting currency code, e.g. "USD". */
  currency: string;
  /** Currency units per one token unit. */
  rate: number;
  /** Unix ms timestamp the quote was observed. */
  observedAt: number;
  /** Identifier of the pricing source. */
  source: string;
};

export type RateBook = Record<string, HistoricalRate[]>;

function rateKey(token: string, currency: string): string {
  return `${token.toUpperCase()}/${currency.toUpperCase()}`;
}

/**
 * Reads dated token-to-currency quotes with source identifiers. Nonpositive
 * rates and conflicting observations (same pair, time and source, different
 * rate) are rejected.
 */
export function importHistoricalRates(rows: HistoricalRate[]): RateBook {
  const book: RateBook = {};
  for (const row of rows) {
    if (!row.source) throw new Error("Rate is missing a source identifier");
    if (!Number.isFinite(row.rate) || row.rate <= 0) {
      throw new Error(`Nonpositive rate for ${row.token}/${row.currency}`);
    }
    const key = rateKey(row.token, row.currency);
    const list = (book[key] ??= []);
    const clash = list.find((r) => r.observedAt === row.observedAt && r.source === row.source);
    if (clash) {
      if (clash.rate !== row.rate) {
        throw new Error(`Conflicting observations for ${key} at ${row.observedAt} from ${row.source}`);
      }
      continue;
    }
    list.push({ ...row, token: row.token.toUpperCase(), currency: row.currency.toUpperCase() });
  }
  for (const list of Object.values(book)) list.sort((a, b) => a.observedAt - b.observedAt);
  return book;
}

/**
 * Picks the latest quote at or before execution time that is no older than
 * maxAgeMs. A quote observed after execution is never used.
 */
export function resolveRateAt(
  book: RateBook,
  token: string,
  currency: string,
  executedAt: number,
  maxAgeMs: number,
): HistoricalRate | null {
  const list = book[rateKey(token, currency)] ?? [];
  let best: HistoricalRate | null = null;
  for (const quote of list) {
    if (quote.observedAt <= executedAt) best = quote;
  }
  return best && executedAt - best.observedAt <= maxAgeMs ? best : null;
}

export type ValuationLabel = {
  status: "ok" | "stale" | "missing";
  /** Converted amount, or null when it cannot be valued. Never 0 for missing data. */
  value: number | null;
  currency: string;
  /** Timestamp of the last available quote at or before execution, when known. */
  lastAvailableAt: number | null;
};

/** Labels a converted amount so missing or stale quotes are not shown as zero value. */
export function labelValuation(
  book: RateBook,
  token: string,
  amount: number,
  currency: string,
  executedAt: number,
  maxAgeMs: number,
): ValuationLabel {
  const list = book[rateKey(token, currency)] ?? [];
  const earlier = list.filter((q) => q.observedAt <= executedAt);
  const last = earlier.length > 0 ? earlier[earlier.length - 1] : null;
  const lastAvailableAt = last ? last.observedAt : null;
  if (!last) return { status: "missing", value: null, currency: currency.toUpperCase(), lastAvailableAt };
  if (executedAt - last.observedAt > maxAgeMs) {
    return { status: "stale", value: null, currency: currency.toUpperCase(), lastAvailableAt };
  }
  return { status: "ok", value: amount * last.rate, currency: currency.toUpperCase(), lastAvailableAt };
}
