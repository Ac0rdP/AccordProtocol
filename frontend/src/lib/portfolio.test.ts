import { describe, expect, it } from "vitest";
import { createEarmarkedFund, fundsForTreasury } from "./portfolio";

describe("earmarked funds", () => {
  it("stores purpose, token and dates and labels the restriction as an off-chain record", () => {
    const fund = createEarmarkedFund({
      treasury: "CTREASURY1",
      token: "usdc",
      purpose: "Grants round",
      startDate: "2026-01-01",
      endDate: "2026-06-30",
    });
    expect(fund).toMatchObject({
      treasury: "CTREASURY1",
      token: "USDC",
      purpose: "Grants round",
      startDate: "2026-01-01",
      endDate: "2026-06-30",
      restriction: "off-chain record",
    });
  });

  it("allows an open-ended fund and rejects an end date before the start", () => {
    expect(
      createEarmarkedFund({ treasury: "C1", token: "XLM", purpose: "Ops", startDate: "2026-01-01" })
        .endDate,
    ).toBeNull();
    expect(() =>
      createEarmarkedFund({
        treasury: "C1",
        token: "XLM",
        purpose: "Ops",
        startDate: "2026-02-01",
        endDate: "2026-01-01",
      }),
    ).toThrow(/End date/);
  });

  it("scopes funds to one treasury", () => {
    const a = createEarmarkedFund({ treasury: "C1", token: "XLM", purpose: "A", startDate: "2026-01-01" });
    const b = createEarmarkedFund({ treasury: "C2", token: "XLM", purpose: "B", startDate: "2026-01-01" });
    expect(fundsForTreasury([a, b], "C1")).toEqual([a]);
  });
});
