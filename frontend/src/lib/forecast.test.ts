import { describe, expect, it } from "vitest";
import type { RecurringSchedule } from "../types/accord";
import {
  calculateFundingGapsByDate,
  compareCashPlans,
  createForecastScenario,
  updateScenarioSchedule,
} from "./forecast";

const baseSchedules: RecurringSchedule[] = [
  {
    id: "sch-1",
    recipient: "GRECIPIENT",
    amount: "500",
    interval: 2592000,
    status: "active",
  } as RecurringSchedule,
];

describe("forecast scenarios", () => {
  it("clones inputs so editing a scenario leaves original schedules unchanged", () => {
    const scenario = createForecastScenario("Q3 Growth", baseSchedules, 1000);
    const updated = updateScenarioSchedule(scenario, "sch-1", { amount: "900" });

    expect(updated.schedules[0].amount).toBe("900");
    expect(scenario.schedules[0].amount).toBe("500");
    expect(baseSchedules[0].amount).toBe("500");
  });
});

describe("funding gaps by settlement date", () => {
  it("reports worst intraday deficit even when closing balance is positive", () => {
    const report = calculateFundingGapsByDate(100, [
      { id: "in-1", date: "2026-05-01", kind: "inflow", amount: 500 },
      { id: "out-1", date: "2026-05-01", kind: "outflow", amount: 300 },
    ]);
    expect(report.closingBalance).toBe(300);
    expect(report.worstIntradayDeficit).toBe(200);
    expect(report.deficitDates).toEqual(["2026-05-01"]);
  });
});

describe("compare cash plans", () => {
  it("aligns by date and asset and handles assets missing from one plan", () => {
    const diff = compareCashPlans(
      [{ date: "2026-06-01", asset: "USDC", balance: 1000 }],
      [
        { date: "2026-06-01", asset: "USDC", balance: 1250 },
        { date: "2026-06-01", asset: "XLM", balance: 400 },
      ],
    );
    expect(diff).toEqual([
      { date: "2026-06-01", asset: "USDC", planABalance: 1000, planBBalance: 1250, difference: 250 },
      { date: "2026-06-01", asset: "XLM", planABalance: 0, planBBalance: 400, difference: 400 },
    ]);
  });
});
