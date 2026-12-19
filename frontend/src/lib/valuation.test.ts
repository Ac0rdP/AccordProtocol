import { describe, expect, it } from "vitest";
import { quoteProvenance, statementCsv, valuationCoverage, type ValuationLine } from "./valuation";

const rate = { value: "0.12", source: "synthetic-feed", sourceId: "q-1", timestamp: 1_700_000_000_000 };

const lines: ValuationLine[] = [
  { id: "a", asset: "XLM", nativeAmount: "100.5", reportingCurrency: "USD", reportingAmount: "12.06", rate },
  { id: "b", asset: "XLM", nativeAmount: "10.25", reportingCurrency: "USD", reportingAmount: null, rate: null },
  { id: "c", asset: "XLM", nativeAmount: "0.5", reportingCurrency: "USD", reportingAmount: null, rate: null },
];

describe("valuationCoverage", () => {
  it("counts priced and unpriced lines and sums unpriced native amounts exactly", () => {
    const result = valuationCoverage(lines);
    expect(result.assets).toEqual([
      { asset: "XLM", priced: 1, unpriced: 2, unpricedNative: "10.75" },
    ]);
    expect(result.partial).toBe(true);
    expect(result.label).toMatch(/Partial total/);
  });

  it("is not partial when every line is priced", () => {
    const result = valuationCoverage([lines[0]]);
    expect(result.partial).toBe(false);
    expect(result.assets[0].unpricedNative).toBe("0");
  });
});

describe("quoteProvenance", () => {
  it("reports source, timestamp and rate, and nothing for an unconverted line", () => {
    expect(quoteProvenance(lines[0])).toMatchObject({
      source: "synthetic-feed",
      sourceId: "q-1",
      rate: "0.12",
      timestamp: "2023-11-14T22:13:20.000Z",
    });
    expect(quoteProvenance(lines[1])).toBeNull();
  });
});

describe("statementCsv", () => {
  it("puts native and reporting amounts side by side and leaves a missing conversion blank", () => {
    expect(statementCsv(lines).split("\n")).toEqual([
      "id,asset,native_amount,native_unit,reporting_amount,reporting_unit",
      "a,XLM,100.5,XLM,12.06,USD",
      "b,XLM,10.25,XLM,,USD",
      "c,XLM,0.5,XLM,,USD",
    ]);
  });
});
