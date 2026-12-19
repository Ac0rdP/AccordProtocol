import { describe, expect, it } from "vitest";
import type { Proposal, RecurringSchedule } from "../types/accord";
import {
  allocateExecutedProposal,
  buildForecastAssumptionSheet,
  calculateFundingGapsByDate,
  compareCashPlans,
  compareDepartmentBudgetRevisions,
  createForecastScenario,
  findUncategorizedDepartmentSpending,
  saveDepartmentBudgetRevision,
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

describe("department budgets", () => {
  const proposal = {
    id: 1169,
    kind: "transfer",
    to: "GRECIPIENT",
    amount: "100",
    rawAmount: "1000000000",
    token: "XLM",
    description: "Synthetic payment",
    approvals: 2,
    threshold: 2,
    status: "executed",
    deadline: "2026-01-01",
    deadlineTs: 1767225600,
    createdAt: "2026-01-01",
    proposer: "GOWNER",
    userHasApproved: false,
    approverAddresses: [],
  } as Proposal;

  it("allocates exact base-unit splits and rejects a mismatch", () => {
    const allocations = allocateExecutedProposal("treasury-a", proposal, [
      { department: "Engineering", amount: "600000000" },
      { department: "Operations", amount: "400000000" },
    ]);

    expect(allocations.map(({ department, amount }) => ({ department, amount }))).toEqual([
      { department: "Engineering", amount: "600000000" },
      { department: "Operations", amount: "400000000" },
    ]);
    expect(() => allocateExecutedProposal("treasury-a", proposal, [
      { department: "Engineering", amount: "600000000" },
    ])).toThrow(/does not match proposal payment/);
  });

  it("finds only executed transfers without allocations and clears entries after allocation", () => {
    const revoked = { ...proposal, id: 1170, status: "revoked" } as Proposal;
    const allocations = allocateExecutedProposal("treasury-a", proposal, [
      { department: "Engineering", amount: "1000000000" },
    ]);

    expect(findUncategorizedDepartmentSpending([proposal, revoked], [])).toEqual([proposal]);
    expect(findUncategorizedDepartmentSpending([proposal, revoked], allocations)).toEqual([]);
  });

  it("saves dated revisions and compares additions, removals and changed amounts", () => {
    const from = {
      treasury: "treasury-a",
      token: "XLM",
      effectiveAt: "2026-01-01",
      entries: [
        { department: "Engineering", amount: "1000" },
        { department: "Operations", amount: "500" },
      ],
    };
    const to = {
      treasury: "treasury-a",
      token: "XLM",
      effectiveAt: "2026-02-01",
      entries: [
        { department: "Engineering", amount: "1200" },
        { department: "People", amount: "300" },
      ],
    };
    const revisions = saveDepartmentBudgetRevision(
      saveDepartmentBudgetRevision([], from),
      to,
    );

    expect(revisions).toHaveLength(2);
    expect(compareDepartmentBudgetRevisions(revisions[0], revisions[1])).toEqual({
      treasury: "treasury-a",
      token: "XLM",
      from: "2026-01-01",
      to: "2026-02-01",
      additions: [{ department: "People", amount: "300" }],
      removals: [{ department: "Operations", amount: "500" }],
      changed: [{ department: "Engineering", fromAmount: "1000", toAmount: "1200" }],
    });
  });
});

describe("forecast assumption sheet", () => {
  it("lists available inputs and flags unavailable balances without treating them as zero", () => {
    const schedules: RecurringSchedule[] = [
      {
        id: 1179,
        recipient: "GRECIPIENT",
        amount: "25",
        token: "USDC",
        interval: 2592000,
        totalDisbursed: "0",
        status: "active",
      },
    ];
    const sheet = buildForecastAssumptionSheet(schedules, {
      startDate: new Date("2026-01-01T00:00:00Z"),
      months: 2,
      openingBalances: { XLM: "100" },
    });

    expect(sheet).toEqual({
      startDate: "2026-01-01",
      endDate: "2026-03-01",
      startingBalances: [
        { token: "USDC", amount: null },
        { token: "XLM", amount: "100" },
      ],
      includedSchedules: [{ id: 1179, token: "USDC", amount: "25" }],
      unavailableInputs: ["Starting balance for USDC is unavailable"],
    });
  });
});
