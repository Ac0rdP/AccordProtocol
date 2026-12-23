import { describe, expect, it, vi } from "vitest";
import {
  fetchUsdPrices,
  formatFreshness,
  formatUsd,
  importHistoricalRates,
  labelValuation,
  resolveRateAt,
  toFiat,
} from "./priceFeed";

describe("priceFeed", () => {
  it("maps token symbols to USD quotes and skips unknown tokens", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ stellar: { usd: 0.12, last_updated_at: 1_700_000_000 } }),
    });
    const prices = await fetchUsdPrices(["xlm", "FOO"], fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("ids=stellar&"));
    expect(prices).toEqual({ XLM: { usd: 0.12, updatedAt: 1_700_000_000_000 } });
  });

  it("throws on a failed response and skips the request for unknown tokens", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: false, status: 429 });
    await expect(fetchUsdPrices(["XLM"], fetcher as unknown as typeof fetch)).rejects.toThrow("429");
    await expect(fetchUsdPrices(["FOO"], fetcher as unknown as typeof fetch)).resolves.toEqual({});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("formats values and freshness", () => {
    expect(toFiat("1,000", { usd: 0.5, updatedAt: 0 })).toBe(500);
    expect(formatUsd(500)).toBe("$500.00");
    expect(formatFreshness(0, 5 * 60_000)).toBe("5 min ago");
    expect(formatFreshness(0, 10_000)).toBe("just now");
  });
});

// Synthetic fixtures, no live treasury access needed.
const DAY = 86_400_000;
const rows = [
  { token: "XLM", currency: "USD", rate: 0.1, observedAt: 1 * DAY, source: "fixture-a" },
  { token: "xlm", currency: "usd", rate: 0.2, observedAt: 3 * DAY, source: "fixture-a" },
  { token: "XLM", currency: "USD", rate: 0.3, observedAt: 6 * DAY, source: "fixture-a" },
];

describe("historical rates", () => {
  it("imports dated quotes and rejects nonpositive or conflicting rates", () => {
    const book = importHistoricalRates(rows);
    expect(book["XLM/USD"].map((q) => q.rate)).toEqual([0.1, 0.2, 0.3]);
    expect(() => importHistoricalRates([{ ...rows[0], rate: 0 }])).toThrow("Nonpositive");
    expect(() => importHistoricalRates([rows[0], { ...rows[0], rate: 0.11 }])).toThrow("Conflicting");
  });

  it("resolves the latest quote at or before execution and never a later one", () => {
    const book = importHistoricalRates(rows);
    expect(resolveRateAt(book, "XLM", "USD", 3 * DAY, 2 * DAY)?.rate).toBe(0.2);
    expect(resolveRateAt(book, "XLM", "USD", 5 * DAY, 3 * DAY)?.rate).toBe(0.2);
    expect(resolveRateAt(book, "XLM", "USD", DAY - 1, 10 * DAY)).toBeNull();
    expect(resolveRateAt(book, "XLM", "USD", 5 * DAY, DAY)).toBeNull();
  });

  it("labels missing and stale valuations instead of reporting zero", () => {
    const book = importHistoricalRates(rows);
    expect(labelValuation(book, "XLM", 100, "USD", 3 * DAY, DAY)).toEqual({
      status: "ok",
      value: 20,
      currency: "USD",
      lastAvailableAt: 3 * DAY,
    });
    expect(labelValuation(book, "XLM", 100, "USD", 5 * DAY, DAY)).toMatchObject({
      status: "stale",
      value: null,
      lastAvailableAt: 3 * DAY,
    });
    expect(labelValuation(book, "BTC", 1, "USD", 5 * DAY, DAY)).toEqual({
      status: "missing",
      value: null,
      currency: "USD",
      lastAvailableAt: null,
    });
  });
});
