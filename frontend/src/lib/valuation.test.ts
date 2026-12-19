import { describe, expect, it } from "vitest";
import { statementCsv, type ValuationLine } from "./valuation";

const rate = { value: "0.12", source: "synthetic-feed", sourceId: "q-1", timestamp: 1_700_000_000_000 };

const lines: ValuationLine[] = [
  { id: "a", asset: "XLM", nativeAmount: "100.5", reportingCurrency: "USD", reportingAmount: "12.06", rate },
  { id: "b", asset: "XLM", nativeAmount: "10.25", reportingCurrency: "USD", reportingAmount: null, rate: null },
  { id: "c", asset: "XLM", nativeAmount: "0.5", reportingCurrency: "USD", reportingAmount: null, rate: null },
];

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
