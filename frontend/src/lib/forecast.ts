import type { Proposal, ProposalCategory } from "../types/accord";

export const DEFAULT_TREASURY_ID = "Primary Treasury";

export type BudgetStatus = "under" | "warning" | "exceeded";

export type PeriodBudget = {
  id: string;
  /** Treasury identifier for planning records (off-chain only). */
  treasury: string;
  /** Department or cost center label (e.g. Engineering, Operations, Grants). */
  costCenter: string;
  /** Token symbol (normalized uppercase, e.g. USDC, XLM). */
  token: string;
  /** Inclusive period start date in YYYY-MM-DD (UTC). */
  periodStart: string;
  /** Inclusive period end date in YYYY-MM-DD (UTC). */
  periodEnd: string;
  /** Positive allowance limit for the period. */
  limit: number;
  /** Marks planning records as strictly off-chain. */
  source: "off-chain-planning";
};

export type PeriodBudgetInput = {
  id?: string;
  treasury?: string;
  costCenter: string;
  token: string;
  periodStart: string;
  periodEnd: string;
  limit: number;
};

export type DepartmentSpendRecord = {
  id: string;
  treasury: string;
  costCenter: string;
  token: string;
  amount: number;
  /** Spend date in YYYY-MM-DD (UTC). */
  date: string;
  description?: string;
};

export type BudgetUtilization = {
  budget: PeriodBudget;
  spent: number;
  remaining: number;
  utilizationPct: number;
  status: BudgetStatus;
};

export type BudgetMutationResult =
  | { ok: true; budget: PeriodBudget; budgets: PeriodBudget[] }
  | { ok: false; error: string };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WARNING_THRESHOLD_PCT = 80;

/**
 * Normalizes a composite key for storing and comparing budgets by
 * treasury, cost center, and token.
 */
export function buildBudgetPairKey(
  treasury: string,
  costCenter: string,
  token: string,
): string {
  return `${treasury.trim().toLowerCase()}::${costCenter.trim().toLowerCase()}::${token.trim().toUpperCase()}`;
}

/**
 * Parses a strict YYYY-MM-DD calendar date into a UTC midnight timestamp (ms).
 * Returns null if the format or calendar date is invalid (e.g. 2026-02-30).
 */
export function parseIsoDateUtc(dateStr: string): number | null {
  if (!ISO_DATE_RE.test(dateStr)) return null;
  const [yearStr, monthStr, dayStr] = dateStr.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const ms = Date.UTC(year, month - 1, day);
  const parsed = new Date(ms);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

/**
 * Returns true when two inclusive [start, end] YYYY-MM-DD date ranges overlap.
 * Adjacent ranges (e.g. 2026-01-01..2026-03-31 and 2026-04-01..2026-06-30)
 * share no calendar day and return false.
 */
export function periodsOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  const aStartMs = parseIsoDateUtc(aStart);
  const aEndMs = parseIsoDateUtc(aEnd);
  const bStartMs = parseIsoDateUtc(bStart);
  const bEndMs = parseIsoDateUtc(bEnd);

  if (
    aStartMs === null ||
    aEndMs === null ||
    bStartMs === null ||
    bEndMs === null
  ) {
    throw new Error("Invalid period date provided for overlap check.");
  }

  return aStartMs <= bEndMs && bStartMs <= aEndMs;
}

/**
 * Validates and normalizes a PeriodBudgetInput without performing any
 * on-chain calls.
 */
export function validateBudgetInput(
  input: PeriodBudgetInput,
): { ok: true; budget: PeriodBudget } | { ok: false; error: string } {
  const treasury = (input.treasury ?? DEFAULT_TREASURY_ID).trim();
  const costCenter = input.costCenter.trim();
  const token = input.token.trim().toUpperCase();

  if (!treasury) {
    return { ok: false, error: "Treasury is required." };
  }
  if (!costCenter) {
    return { ok: false, error: "Cost center is required." };
  }
  if (!token) {
    return { ok: false, error: "Token is required." };
  }

  const startMs = parseIsoDateUtc(input.periodStart);
  const endMs = parseIsoDateUtc(input.periodEnd);
  if (startMs === null || endMs === null) {
    return {
      ok: false,
      error: "Period start and end must be valid YYYY-MM-DD dates.",
    };
  }
  if (startMs > endMs) {
    return {
      ok: false,
      error: "Period start date cannot be after period end date.",
    };
  }

  if (!Number.isFinite(input.limit) || input.limit <= 0) {
    return {
      ok: false,
      error: "Budget allowance must be a positive number.",
    };
  }

  const id =
    input.id?.trim() ||
    `budget-${treasury.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${costCenter.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${token.toLowerCase()}-${input.periodStart}-${input.periodEnd}`;

  return {
    ok: true,
    budget: {
      id,
      treasury,
      costCenter,
      token,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      limit: input.limit,
      source: "off-chain-planning",
    },
  };
}

/**
 * Adds or updates a period budget in memory. Rejects overlapping periods for
 * the same (treasury, costCenter, token) key while permitting adjacent periods.
 * Leaves on-chain spending limits completely untouched.
 */
export function setPeriodBudget(
  existing: readonly PeriodBudget[],
  input: PeriodBudgetInput,
): BudgetMutationResult {
  const validated = validateBudgetInput(input);
  if (!validated.ok) return validated;

  const candidate = validated.budget;
  const candidateKey = buildBudgetPairKey(
    candidate.treasury,
    candidate.costCenter,
    candidate.token,
  );

  for (const record of existing) {
    if (input.id && record.id === candidate.id) continue;
    const recordKey = buildBudgetPairKey(
      record.treasury,
      record.costCenter,
      record.token,
    );
    if (recordKey !== candidateKey) continue;

    if (
      periodsOverlap(
        record.periodStart,
        record.periodEnd,
        candidate.periodStart,
        candidate.periodEnd,
      )
    ) {
      return {
        ok: false,
        error: `Period ${candidate.periodStart} to ${candidate.periodEnd} overlaps with existing budget ${record.periodStart} to ${record.periodEnd} for ${candidate.treasury} / ${candidate.costCenter} (${candidate.token}).`,
      };
    }
  }

  const next = existing.some((r) => r.id === candidate.id)
    ? existing.map((r) => (r.id === candidate.id ? candidate : r))
    : [...existing, candidate];

  next.sort(
    (a, b) =>
      a.treasury.localeCompare(b.treasury) ||
      a.costCenter.localeCompare(b.costCenter) ||
      a.token.localeCompare(b.token) ||
      a.periodStart.localeCompare(b.periodStart),
  );

  return { ok: true, budget: candidate, budgets: next };
}

export function removePeriodBudget(
  existing: readonly PeriodBudget[],
  budgetId: string,
): PeriodBudget[] {
  return existing.filter((b) => b.id !== budgetId);
}

/**
 * Stateful in-memory store keyed by (treasury, costCenter, token) for
 * off-chain department budget planning.
 */
export class DepartmentBudgetStore {
  private buckets = new Map<string, PeriodBudget[]>();

  constructor(initial: readonly PeriodBudget[] = []) {
    for (const item of initial) {
      const res = this.setBudget(item);
      if (!res.ok) {
        throw new Error(res.error);
      }
    }
  }

  setBudget(input: PeriodBudgetInput): BudgetMutationResult {
    const all = this.listAll();
    const res = setPeriodBudget(all, input);
    if (!res.ok) return res;

    this.buckets.clear();
    for (const b of res.budgets) {
      const key = buildBudgetPairKey(b.treasury, b.costCenter, b.token);
      const list = this.buckets.get(key) ?? [];
      list.push(b);
      this.buckets.set(key, list);
    }
    return res;
  }

  removeBudget(id: string): PeriodBudget[] {
    const next = removePeriodBudget(this.listAll(), id);
    this.buckets.clear();
    for (const b of next) {
      const key = buildBudgetPairKey(b.treasury, b.costCenter, b.token);
      const list = this.buckets.get(key) ?? [];
      list.push(b);
      this.buckets.set(key, list);
    }
    return next;
  }

  getByCenterAndToken(
    costCenter: string,
    token: string,
    treasury = DEFAULT_TREASURY_ID,
  ): PeriodBudget[] {
    const key = buildBudgetPairKey(treasury, costCenter, token);
    return [...(this.buckets.get(key) ?? [])];
  }

  getByTreasuryAndToken(treasury: string, token: string): PeriodBudget[] {
    const normTreasury = treasury.trim().toLowerCase();
    const normToken = token.trim().toUpperCase();
    return this.listAll().filter(
      (b) =>
        b.treasury.toLowerCase() === normTreasury &&
        b.token.toUpperCase() === normToken,
    );
  }

  listAll(): PeriodBudget[] {
    const out: PeriodBudget[] = [];
    for (const entries of this.buckets.values()) {
      out.push(...entries);
    }
    return out.sort(
      (a, b) =>
        a.treasury.localeCompare(b.treasury) ||
        a.costCenter.localeCompare(b.costCenter) ||
        a.token.localeCompare(b.token) ||
        a.periodStart.localeCompare(b.periodStart),
    );
  }
}

export function mapProposalCategoryToCostCenter(
  category?: ProposalCategory,
): string {
  switch (category) {
    case "Payroll":
      return "Engineering";
    case "Grant":
      return "Grants";
    case "Ops":
      return "Operations";
    case "Transfer":
      return "Treasury Transfers";
    default:
      return "General";
  }
}

/**
 * Converts executed transfer proposals into DepartmentSpendRecord entries
 * without modifying any on-chain state.
 */
export function proposalsToDepartmentSpend(
  proposals: readonly Proposal[],
  treasury = DEFAULT_TREASURY_ID,
): DepartmentSpendRecord[] {
  const records: DepartmentSpendRecord[] = [];
  for (const p of proposals) {
    if (p.status !== "executed" || p.kind !== "transfer") continue;
    const amount = parseFloat(p.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const date = new Date(p.deadlineTs * 1000).toISOString().slice(0, 10);
    records.push({
      id: `proposal-${p.id}`,
      treasury,
      costCenter: mapProposalCategoryToCostCenter(p.category),
      token: p.token.toUpperCase(),
      amount,
      date,
      description: p.description,
    });
  }
  return records;
}

/**
 * Computes spending, remaining allowance, and status for each period budget
 * against matching (treasury, costCenter, token) spend records inside the period.
 */
export function computeBudgetUtilizations(
  budgets: readonly PeriodBudget[],
  spendRecords: readonly DepartmentSpendRecord[],
): BudgetUtilization[] {
  return budgets.map((budget) => {
    const budgetKey = buildBudgetPairKey(
      budget.treasury,
      budget.costCenter,
      budget.token,
    );
    const startMs = parseIsoDateUtc(budget.periodStart);
    const endMs = parseIsoDateUtc(budget.periodEnd);

    let spent = 0;
    if (startMs !== null && endMs !== null) {
      for (const record of spendRecords) {
        const recordKey = buildBudgetPairKey(
          record.treasury,
          record.costCenter,
          record.token,
        );
        if (recordKey !== budgetKey) continue;

        const dateMs = parseIsoDateUtc(record.date);
        if (dateMs === null) continue;
        if (dateMs >= startMs && dateMs <= endMs) {
          spent += record.amount;
        }
      }
    }

    const roundedSpent = Math.round(spent * 100) / 100;
    const remaining = Math.round((budget.limit - roundedSpent) * 100) / 100;
    const utilizationPct =
      budget.limit > 0
        ? Math.round((roundedSpent / budget.limit) * 1000) / 10
        : 0;

    let status: BudgetStatus = "under";
    if (roundedSpent > budget.limit) {
      status = "exceeded";
    } else if (utilizationPct >= WARNING_THRESHOLD_PCT) {
      status = "warning";
    }

    return {
      budget,
      spent: roundedSpent,
      remaining,
      utilizationPct,
      status,
    };
  });
}

/**
 * Synthetic planning fixtures so contributors can verify department budget
 * behavior without live treasury or Soroban RPC access.
 */
export const SYNTHETIC_BUDGET_FIXTURES: readonly PeriodBudget[] = [
  {
    id: "fixture-primary-eng-usdc-q1",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Engineering",
    token: "USDC",
    periodStart: "2026-01-01",
    periodEnd: "2026-03-31",
    limit: 25000,
    source: "off-chain-planning",
  },
  {
    id: "fixture-primary-eng-usdc-q2",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Engineering",
    token: "USDC",
    periodStart: "2026-04-01",
    periodEnd: "2026-06-30",
    limit: 30000,
    source: "off-chain-planning",
  },
  {
    id: "fixture-primary-ops-xlm-q1",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Operations",
    token: "XLM",
    periodStart: "2026-01-01",
    periodEnd: "2026-03-31",
    limit: 50000,
    source: "off-chain-planning",
  },
  {
    id: "fixture-primary-grants-usdc-q1",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Grants",
    token: "USDC",
    periodStart: "2026-01-01",
    periodEnd: "2026-03-31",
    limit: 15000,
    source: "off-chain-planning",
  },
  {
    id: "fixture-rd-eng-xlm-q1",
    treasury: "R&D Treasury",
    costCenter: "Engineering",
    token: "XLM",
    periodStart: "2026-01-01",
    periodEnd: "2026-03-31",
    limit: 40000,
    source: "off-chain-planning",
  },
];

export const SYNTHETIC_SPEND_FIXTURES: readonly DepartmentSpendRecord[] = [
  {
    id: "spend-eng-jan",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Engineering",
    token: "USDC",
    amount: 12000,
    date: "2026-01-15",
    description: "Core protocol infrastructure",
  },
  {
    id: "spend-eng-feb",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Engineering",
    token: "USDC",
    amount: 6500,
    date: "2026-02-18",
    description: "Security tooling & CI runners",
  },
  {
    id: "spend-eng-apr",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Engineering",
    token: "USDC",
    amount: 6000,
    date: "2026-04-10",
    description: "Q2 audit preparation",
  },
  {
    id: "spend-ops-mar",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Operations",
    token: "XLM",
    amount: 42500,
    date: "2026-03-05",
    description: "Node hosting & RPC credits",
  },
  {
    id: "spend-grants-q1",
    treasury: DEFAULT_TREASURY_ID,
    costCenter: "Grants",
    token: "USDC",
    amount: 16200,
    date: "2026-02-22",
    description: "Ecosystem developer grants",
  },
  {
    id: "spend-rd-q1",
    treasury: "R&D Treasury",
    costCenter: "Engineering",
    token: "XLM",
    amount: 10000,
    date: "2026-01-25",
    description: "Prototype research stipend",
  },
];
