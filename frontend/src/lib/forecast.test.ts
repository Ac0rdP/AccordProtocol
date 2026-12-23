import { describe, expect, test } from "vitest";
import type { Proposal } from "../types/accord";
import {
  buildBudgetPairKey,
  computeBudgetUtilizations,
  DEFAULT_TREASURY_ID,
  DepartmentBudgetStore,
  periodsOverlap,
  proposalsToDepartmentSpend,
  removePeriodBudget,
  setPeriodBudget,
  SYNTHETIC_BUDGET_FIXTURES,
  SYNTHETIC_SPEND_FIXTURES,
  validateBudgetInput,
} from "./forecast";

describe("forecast period budgets", () => {
  test("stores limits by treasury, cost center, and token without mutating fixtures", () => {
    const store = new DepartmentBudgetStore();
    const res = store.setBudget({
      treasury: "Primary Treasury",
      costCenter: "Engineering",
      token: "usdc",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 25000,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.budget.token).toBe("USDC");
    expect(res.budget.source).toBe("off-chain-planning");
    expect(
      store.getByCenterAndToken("Engineering", "USDC", "Primary Treasury"),
    ).toHaveLength(1);
    expect(store.getByTreasuryAndToken("Primary Treasury", "USDC")).toHaveLength(
      1,
    );
  });

  test("allows adjacent periods for the same cost center and token pair", () => {
    const q1 = setPeriodBudget([], {
      treasury: DEFAULT_TREASURY_ID,
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 25000,
    });
    expect(q1.ok).toBe(true);
    if (!q1.ok) return;

    const q2 = setPeriodBudget(q1.budgets, {
      treasury: DEFAULT_TREASURY_ID,
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2026-04-01",
      periodEnd: "2026-06-30",
      limit: 30000,
    });
    expect(q2.ok).toBe(true);
    if (!q2.ok) return;

    expect(q2.budgets).toHaveLength(2);
    expect(q2.budgets.map((b) => b.periodStart)).toEqual([
      "2026-01-01",
      "2026-04-01",
    ]);
  });

  test("rejects overlapping periods for the same pair including shared boundary day and case variants", () => {
    const base = setPeriodBudget([], {
      treasury: "Primary Treasury",
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 25000,
    });
    expect(base.ok).toBe(true);
    if (!base.ok) return;

    // Shared end/start boundary day (2026-03-31)
    const boundaryOverlap = setPeriodBudget(base.budgets, {
      treasury: "Primary Treasury",
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2026-03-31",
      periodEnd: "2026-06-30",
      limit: 30000,
    });
    expect(boundaryOverlap.ok).toBe(false);
    if (!boundaryOverlap.ok) {
      expect(boundaryOverlap.error).toMatch(/overlaps/i);
    }

    // Mid-period overlap with different casing and surrounding spaces
    const caseInsensitiveOverlap = setPeriodBudget(base.budgets, {
      treasury: " primary treasury ",
      costCenter: " engineering ",
      token: "usdc",
      periodStart: "2026-02-01",
      periodEnd: "2026-04-15",
      limit: 10000,
    });
    expect(caseInsensitiveOverlap.ok).toBe(false);

    // Enclosing period overlap
    const enclosingOverlap = setPeriodBudget(base.budgets, {
      treasury: "Primary Treasury",
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2025-12-01",
      periodEnd: "2026-05-01",
      limit: 50000,
    });
    expect(enclosingOverlap.ok).toBe(false);
  });

  test("allows identical periods when treasury, cost center, or token differs", () => {
    let budgets = setPeriodBudget([], {
      treasury: "Primary Treasury",
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 25000,
    });
    expect(budgets.ok).toBe(true);
    if (!budgets.ok) return;

    // Different token
    budgets = setPeriodBudget(budgets.budgets, {
      treasury: "Primary Treasury",
      costCenter: "Engineering",
      token: "XLM",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 40000,
    });
    expect(budgets.ok).toBe(true);
    if (!budgets.ok) return;

    // Different cost center
    budgets = setPeriodBudget(budgets.budgets, {
      treasury: "Primary Treasury",
      costCenter: "Grants",
      token: "USDC",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 15000,
    });
    expect(budgets.ok).toBe(true);
    if (!budgets.ok) return;

    // Different treasury
    budgets = setPeriodBudget(budgets.budgets, {
      treasury: "R&D Treasury",
      costCenter: "Engineering",
      token: "USDC",
      periodStart: "2026-01-01",
      periodEnd: "2026-03-31",
      limit: 20000,
    });
    expect(budgets.ok).toBe(true);
    if (!budgets.ok) return;

    expect(budgets.budgets).toHaveLength(4);
  });

  test("rejects invalid dates and non-positive limits", () => {
    expect(
      validateBudgetInput({
        treasury: DEFAULT_TREASURY_ID,
        costCenter: "Engineering",
        token: "USDC",
        periodStart: "2026-04-01",
        periodEnd: "2026-03-01",
        limit: 1000,
      }).ok,
    ).toBe(false);

    expect(
      validateBudgetInput({
        treasury: DEFAULT_TREASURY_ID,
        costCenter: "Engineering",
        token: "USDC",
        periodStart: "2026-02-30",
        periodEnd: "2026-03-31",
        limit: 1000,
      }).ok,
    ).toBe(false);

    expect(
      validateBudgetInput({
        treasury: DEFAULT_TREASURY_ID,
        costCenter: "Engineering",
        token: "USDC",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
        limit: 0,
      }).ok,
    ).toBe(false);

    expect(
      validateBudgetInput({
        treasury: DEFAULT_TREASURY_ID,
        costCenter: "Engineering",
        token: "USDC",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
        limit: Number.NaN,
      }).ok,
    ).toBe(false);
  });

  test("computes budget utilization accurately across synthetic fixtures and boundary dates", () => {
    const utilizations = computeBudgetUtilizations(
      SYNTHETIC_BUDGET_FIXTURES,
      SYNTHETIC_SPEND_FIXTURES,
    );

    const engQ1 = utilizations.find(
      (u) => u.budget.id === "fixture-primary-eng-usdc-q1",
    );
    expect(engQ1).toEqual({
      budget: SYNTHETIC_BUDGET_FIXTURES[0],
      spent: 18500,
      remaining: 6500,
      utilizationPct: 74,
      status: "under",
    });

    const engQ2 = utilizations.find(
      (u) => u.budget.id === "fixture-primary-eng-usdc-q2",
    );
    expect(engQ2?.spent).toBe(6000);
    expect(engQ2?.remaining).toBe(24000);
    expect(engQ2?.status).toBe("under");

    const opsQ1 = utilizations.find(
      (u) => u.budget.id === "fixture-primary-ops-xlm-q1",
    );
    expect(opsQ1?.spent).toBe(42500);
    expect(opsQ1?.utilizationPct).toBe(85);
    expect(opsQ1?.status).toBe("warning");

    const grantsQ1 = utilizations.find(
      (u) => u.budget.id === "fixture-primary-grants-usdc-q1",
    );
    expect(grantsQ1?.spent).toBe(16200);
    expect(grantsQ1?.remaining).toBe(-1200);
    expect(grantsQ1?.status).toBe("exceeded");
  });

  test("includes boundary dates in period spend and excludes out-of-range dates", () => {
    const budget = SYNTHETIC_BUDGET_FIXTURES[0]; // 2026-01-01 to 2026-03-31
    const [result] = computeBudgetUtilizations(
      [budget],
      [
        {
          id: "before",
          treasury: budget.treasury,
          costCenter: budget.costCenter,
          token: budget.token,
          amount: 999,
          date: "2025-12-31",
        },
        {
          id: "on-start",
          treasury: budget.treasury,
          costCenter: budget.costCenter,
          token: budget.token,
          amount: 100,
          date: "2026-01-01",
        },
        {
          id: "on-end",
          treasury: budget.treasury,
          costCenter: budget.costCenter,
          token: budget.token,
          amount: 250,
          date: "2026-03-31",
        },
        {
          id: "after",
          treasury: budget.treasury,
          costCenter: budget.costCenter,
          token: budget.token,
          amount: 999,
          date: "2026-04-01",
        },
      ],
    );

    expect(result.spent).toBe(350);
    expect(result.remaining).toBe(24650);
  });

  test("supports removing budgets and converting executed transfer proposals without side effects", () => {
    const afterRemove = removePeriodBudget(
      SYNTHETIC_BUDGET_FIXTURES,
      "fixture-rd-eng-xlm-q1",
    );
    expect(afterRemove).toHaveLength(SYNTHETIC_BUDGET_FIXTURES.length - 1);

    const proposals: Proposal[] = [
      {
        id: 10,
        kind: "transfer",
        to: "GDEST",
        amount: "500",
        token: "usdc",
        description: "Ops payout",
        approvals: 2,
        threshold: 2,
        status: "executed",
        deadline: "Jan 15, 2026",
        deadlineTs: Math.floor(Date.UTC(2026, 0, 15) / 1000),
        createdAt: "proposal #10",
        proposer: "GOWNER",
        userHasApproved: true,
        approverAddresses: ["G1", "G2"],
        category: "Ops",
      },
      {
        id: 11,
        kind: "set_spending_limit",
        to: "GOWNER",
        amount: "9999",
        token: "USDC",
        description: "On-chain limit proposal",
        approvals: 2,
        threshold: 2,
        status: "executed",
        deadline: "Jan 20, 2026",
        deadlineTs: Math.floor(Date.UTC(2026, 0, 20) / 1000),
        createdAt: "proposal #11",
        proposer: "GOWNER",
        userHasApproved: true,
        approverAddresses: ["G1", "G2"],
      },
    ];

    const converted = proposalsToDepartmentSpend(proposals, DEFAULT_TREASURY_ID);
    expect(converted).toEqual([
      {
        id: "proposal-10",
        treasury: DEFAULT_TREASURY_ID,
        costCenter: "Operations",
        token: "USDC",
        amount: 500,
        date: "2026-01-15",
        description: "Ops payout",
      },
    ]);
  });

  test("helper utilities normalize keys and detect overlaps cleanly", () => {
    expect(buildBudgetPairKey(" Primary ", " Engineering ", "usdc")).toBe(
      "primary::engineering::USDC",
    );
    expect(
      periodsOverlap("2026-01-01", "2026-03-31", "2026-04-01", "2026-06-30"),
    ).toBe(false);
    expect(
      periodsOverlap("2026-01-01", "2026-03-31", "2026-03-31", "2026-06-30"),
    ).toBe(true);
  });
});
