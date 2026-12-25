import type { Proposal, ProposalCategory } from "../types/accord";

export const DEFAULT_TREASURY_ID = "Primary Treasury";

export type BudgetStatus = "under" | "warning" | "exceeded";

export type CostCenter = {
  /** Stable immutable identifier preserved across renames and archiving. */
  id: string;
  /** Treasury this cost center belongs to (off-chain planning only). */
  treasury: string;
  /** Editable human-readable department / cost center name. */
  name: string;
  /** Archived centers cannot receive new budgets but retain historical records. */
  archived: boolean;
  /** Marks planning records as strictly off-chain. */
  source: "off-chain-planning";
};

export type CreateCostCenterInput = {
  id?: string;
  treasury?: string;
  name: string;
};

export type CostCenterMutationResult =
  | { ok: true; costCenter: CostCenter; costCenters: CostCenter[] }
  | { ok: false; error: string };

export type PeriodBudget = {
  id: string;
  /** Treasury identifier for planning records (off-chain only). */
  treasury: string;
  /** Stable ID of the assigned CostCenter when linked to a registry entry. */
  costCenterId?: string;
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
  costCenterId?: string;
  costCenter: string;
  token: string;
  periodStart: string;
  periodEnd: string;
  limit: number;
};

export type DepartmentSpendRecord = {
  id: string;
  treasury: string;
  /** Stable ID of the CostCenter this spend belongs to. */
  costCenterId?: string;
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

export type RenameWithAssignmentsResult =
  | {
      ok: true;
      costCenter: CostCenter;
      costCenters: CostCenter[];
      budgets: PeriodBudget[];
      spendRecords: DepartmentSpendRecord[];
    }
  | { ok: false; error: string };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WARNING_THRESHOLD_PCT = 80;

function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

/**
 * Generates a deterministic, unique, stable cost center ID that never
 * changes if the center's display name is later edited.
 */
function generateStableCostCenterId(
  existing: readonly CostCenter[],
  treasury: string,
  name: string,
): string {
  const base = `cc-${slugify(treasury)}-${slugify(name)}`;
  const usedIds = new Set(existing.map((c) => c.id));
  if (!usedIds.has(base)) return base;

  let suffix = 2;
  while (usedIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

/**
 * Creates a new treasury cost center with an immutable ID.
 * Rejects blank names, duplicate IDs, and duplicate names within the same treasury.
 */
export function createCostCenter(
  existing: readonly CostCenter[],
  input: CreateCostCenterInput,
): CostCenterMutationResult {
  const treasury = (input.treasury ?? DEFAULT_TREASURY_ID).trim();
  const name = input.name.trim();

  if (!treasury) {
    return { ok: false, error: "Treasury is required." };
  }
  if (!name) {
    return { ok: false, error: "Cost center name is required." };
  }

  const normTreasury = treasury.toLowerCase();
  const normName = name.toLowerCase();
  const duplicateName = existing.find(
    (c) =>
      c.treasury.trim().toLowerCase() === normTreasury &&
      c.name.trim().toLowerCase() === normName,
  );
  if (duplicateName) {
    return {
      ok: false,
      error: `Cost center "${name}" already exists in ${treasury}.`,
    };
  }

  const explicitId = input.id?.trim();
  if (explicitId && existing.some((c) => c.id === explicitId)) {
    return {
      ok: false,
      error: `Cost center ID "${explicitId}" already exists.`,
    };
  }

  const costCenter: CostCenter = {
    id: explicitId || generateStableCostCenterId(existing, treasury, name),
    treasury,
    name,
    archived: false,
    source: "off-chain-planning",
  };

  return {
    ok: true,
    costCenter,
    costCenters: [...existing, costCenter],
  };
}

/**
 * Renames an existing cost center while keeping its stable ID intact.
 */
export function renameCostCenter(
  existing: readonly CostCenter[],
  id: string,
  newName: string,
): CostCenterMutationResult {
  const target = existing.find((c) => c.id === id);
  if (!target) {
    return { ok: false, error: "Cost center not found." };
  }

  const trimmedName = newName.trim();
  if (!trimmedName) {
    return { ok: false, error: "Cost center name cannot be empty." };
  }

  const normTreasury = target.treasury.trim().toLowerCase();
  const normNewName = trimmedName.toLowerCase();
  const conflict = existing.find(
    (c) =>
      c.id !== id &&
      c.treasury.trim().toLowerCase() === normTreasury &&
      c.name.trim().toLowerCase() === normNewName,
  );
  if (conflict) {
    return {
      ok: false,
      error: `Cost center "${trimmedName}" already exists in ${target.treasury}.`,
    };
  }

  const updated: CostCenter = { ...target, name: trimmedName };
  return {
    ok: true,
    costCenter: updated,
    costCenters: existing.map((c) => (c.id === id ? updated : c)),
  };
}

/**
 * Archives or restores a cost center without deleting its stable ID or historical records.
 */
export function setCostCenterArchived(
  existing: readonly CostCenter[],
  id: string,
  archived: boolean,
): CostCenterMutationResult {
  const target = existing.find((c) => c.id === id);
  if (!target) {
    return { ok: false, error: "Cost center not found." };
  }

  const updated: CostCenter = { ...target, archived };
  return {
    ok: true,
    costCenter: updated,
    costCenters: existing.map((c) => (c.id === id ? updated : c)),
  };
}

/**
 * Renames a cost center and preserves all earlier budget and spend assignments
 * linked via its stable costCenterId (or prior treasury + name if unlinked).
 */
export function renameCostCenterWithAssignments(
  state: {
    costCenters: readonly CostCenter[];
    budgets: readonly PeriodBudget[];
    spendRecords: readonly DepartmentSpendRecord[];
  },
  id: string,
  newName: string,
): RenameWithAssignmentsResult {
  const previous = state.costCenters.find((c) => c.id === id);
  const renameRes = renameCostCenter(state.costCenters, id, newName);
  if (!renameRes.ok || !previous) {
    return renameRes.ok
      ? { ok: false, error: "Cost center not found." }
      : renameRes;
  }

  const updatedName = renameRes.costCenter.name;
  const prevTreasuryNorm = previous.treasury.trim().toLowerCase();
  const prevNameNorm = previous.name.trim().toLowerCase();

  const matchesCenter = (record: {
    treasury: string;
    costCenterId?: string;
    costCenter: string;
  }) =>
    record.costCenterId === id ||
    (!record.costCenterId &&
      record.treasury.trim().toLowerCase() === prevTreasuryNorm &&
      record.costCenter.trim().toLowerCase() === prevNameNorm);

  const budgets = state.budgets.map((b) =>
    matchesCenter(b) ? { ...b, costCenterId: id, costCenter: updatedName } : b,
  );
  const spendRecords = state.spendRecords.map((s) =>
    matchesCenter(s) ? { ...s, costCenterId: id, costCenter: updatedName } : s,
  );

  return {
    ok: true,
    costCenter: renameRes.costCenter,
    costCenters: renameRes.costCenters,
    budgets,
    spendRecords,
  };
}

/**
 * Resolves a budget or spend record's cost center identity: prefers stable
 * costCenterId when available, falling back to normalized cost center name.
 */
function resolveCenterIdentity(
  costCenter: string,
  costCenterId?: string,
): string {
  const id = costCenterId?.trim();
  if (id) return `id:${id}`;
  return `name:${costCenter.trim().toLowerCase()}`;
}

/**
 * Normalizes a composite key for storing and comparing budgets by
 * treasury, cost center (ID when linked, or normalized name), and token.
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
  costCenterId?: string,
): string {
  return `${treasury.trim().toLowerCase()}::${resolveCenterIdentity(costCenter, costCenterId)}::${token.trim().toUpperCase()}`;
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
  const costCenterId = input.costCenterId?.trim() || undefined;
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
    `budget-${slugify(treasury)}-${slugify(costCenter)}-${token.toLowerCase()}-${input.periodStart}-${input.periodEnd}`;
    `budget-${treasury.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${costCenter.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${token.toLowerCase()}-${input.periodStart}-${input.periodEnd}`;

  return {
    ok: true,
    budget: {
      id,
      treasury,
      ...(costCenterId ? { costCenterId } : {}),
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
 * When costCenters are provided, rejects new assignments to archived centers.
 * Leaves on-chain spending limits completely untouched.
 */
export function setPeriodBudget(
  existing: readonly PeriodBudget[],
  input: PeriodBudgetInput,
  costCenters?: readonly CostCenter[],
): BudgetMutationResult {
  const validated = validateBudgetInput(input);
  if (!validated.ok) return validated;

  let candidate = validated.budget;

  if (costCenters) {
    const matchedCenter = candidate.costCenterId
      ? costCenters.find((c) => c.id === candidate.costCenterId)
      : costCenters.find(
          (c) =>
            c.treasury.trim().toLowerCase() ===
              candidate.treasury.trim().toLowerCase() &&
            c.name.trim().toLowerCase() ===
              candidate.costCenter.trim().toLowerCase(),
        );

    if (matchedCenter) {
      if (matchedCenter.archived) {
        return {
          ok: false,
          error: `Cost center "${matchedCenter.name}" is archived. Restore it before adding new budgets.`,
        };
      }
      candidate = {
        ...candidate,
        costCenterId: matchedCenter.id,
        costCenter: matchedCenter.name,
      };
    }
  }

  const candidate = validated.budget;
  const candidateKey = buildBudgetPairKey(
    candidate.treasury,
    candidate.costCenter,
    candidate.token,
    candidate.costCenterId,
  );

  for (const record of existing) {
    if (input.id && record.id === candidate.id) continue;
    const recordKey = buildBudgetPairKey(
      record.treasury,
      record.costCenter,
      record.token,
      record.costCenterId,
    );
    const sameUnlinkedName =
      (!record.costCenterId || !candidate.costCenterId) &&
      buildBudgetPairKey(record.treasury, record.costCenter, record.token) ===
        buildBudgetPairKey(
          candidate.treasury,
          candidate.costCenter,
          candidate.token,
        );
    if (recordKey !== candidateKey && !sameUnlinkedName) continue;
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
      const key = buildBudgetPairKey(
        b.treasury,
        b.costCenter,
        b.token,
        b.costCenterId,
      );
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
      const key = buildBudgetPairKey(
        b.treasury,
        b.costCenter,
        b.token,
        b.costCenterId,
      );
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
    costCenterId?: string,
  ): PeriodBudget[] {
    const key = buildBudgetPairKey(treasury, costCenter, token, costCenterId);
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
  costCenters?: readonly CostCenter[],
): DepartmentSpendRecord[] {
  const records: DepartmentSpendRecord[] = [];
  for (const p of proposals) {
    if (p.status !== "executed" || p.kind !== "transfer") continue;
    const amount = parseFloat(p.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const mappedName = mapProposalCategoryToCostCenter(p.category);
    const matchedCenter = costCenters?.find(
      (c) =>
        c.treasury.trim().toLowerCase() === treasury.trim().toLowerCase() &&
        c.name.trim().toLowerCase() === mappedName.toLowerCase(),
    );

    const date = new Date(p.deadlineTs * 1000).toISOString().slice(0, 10);
    records.push({
      id: `proposal-${p.id}`,
      treasury,
      ...(matchedCenter ? { costCenterId: matchedCenter.id } : {}),
      costCenter: matchedCenter ? matchedCenter.name : mappedName,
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
 * Checks whether a spend record matches a budget record by stable costCenterId
 * when both define one, or by treasury + normalized cost center name otherwise.
 */
function spendMatchesBudgetCenter(
  budget: PeriodBudget,
  record: DepartmentSpendRecord,
): boolean {
  if (
    budget.treasury.trim().toLowerCase() !==
      record.treasury.trim().toLowerCase() ||
    budget.token.trim().toUpperCase() !== record.token.trim().toUpperCase()
  ) {
    return false;
  }
  if (budget.costCenterId && record.costCenterId) {
    return budget.costCenterId === record.costCenterId;
  }
  return (
    budget.costCenter.trim().toLowerCase() ===
    record.costCenter.trim().toLowerCase()
  );
}

/**
 * Computes spending, remaining allowance, and status for each period budget
 * against matching (treasury, costCenter/costCenterId, token) spend records inside the period.
 * When costCenters are provided, resolves each budget's display name from its stable ID.
 * Computes spending, remaining allowance, and status for each period budget
 * against matching (treasury, costCenter, token) spend records inside the period.
 */
export function computeBudgetUtilizations(
  budgets: readonly PeriodBudget[],
  spendRecords: readonly DepartmentSpendRecord[],
  costCenters?: readonly CostCenter[],
): BudgetUtilization[] {
  const centerById = new Map<string, CostCenter>(
    (costCenters ?? []).map((c) => [c.id, c]),
  );

  return budgets.map((rawBudget) => {
    const resolvedCenter = rawBudget.costCenterId
      ? centerById.get(rawBudget.costCenterId)
      : undefined;
    const budget = resolvedCenter
      ? { ...rawBudget, costCenter: resolvedCenter.name }
      : rawBudget;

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
        if (!spendMatchesBudgetCenter(budget, record)) continue;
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
 * Synthetic cost center fixtures with stable IDs and archive support so
 * contributors can verify behavior without live treasury access.
 */
export const SYNTHETIC_COST_CENTERS: readonly CostCenter[] = [
  {
    id: "cc-primary-engineering",
    treasury: DEFAULT_TREASURY_ID,
    name: "Engineering",
    archived: false,
    source: "off-chain-planning",
  },
  {
    id: "cc-primary-operations",
    treasury: DEFAULT_TREASURY_ID,
    name: "Operations",
    archived: false,
    source: "off-chain-planning",
  },
  {
    id: "cc-primary-grants",
    treasury: DEFAULT_TREASURY_ID,
    name: "Grants",
    archived: false,
    source: "off-chain-planning",
  },
  {
    id: "cc-primary-events-archived",
    treasury: DEFAULT_TREASURY_ID,
    name: "Legacy Events",
    archived: true,
    source: "off-chain-planning",
  },
  {
    id: "cc-rd-engineering",
    treasury: "R&D Treasury",
    name: "Engineering",
    archived: false,
    source: "off-chain-planning",
  },
];

/**
 * Synthetic planning fixtures so contributors can verify department budget
 * behavior without live treasury or Soroban RPC access.
 */
export const SYNTHETIC_BUDGET_FIXTURES: readonly PeriodBudget[] = [
  {
    id: "fixture-primary-eng-usdc-q1",
    treasury: DEFAULT_TREASURY_ID,
    costCenterId: "cc-primary-engineering",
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
    costCenterId: "cc-primary-engineering",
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
    costCenterId: "cc-primary-operations",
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
    costCenterId: "cc-primary-grants",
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
    costCenterId: "cc-rd-engineering",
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
    costCenterId: "cc-primary-engineering",
    costCenter: "Engineering",
    token: "USDC",
    amount: 12000,
    date: "2026-01-15",
    description: "Core protocol infrastructure",
  },
  {
    id: "spend-eng-feb",
    treasury: DEFAULT_TREASURY_ID,
    costCenterId: "cc-primary-engineering",
    costCenter: "Engineering",
    token: "USDC",
    amount: 6500,
    date: "2026-02-18",
    description: "Security tooling & CI runners",
  },
  {
    id: "spend-eng-apr",
    treasury: DEFAULT_TREASURY_ID,
    costCenterId: "cc-primary-engineering",
    costCenter: "Engineering",
    token: "USDC",
    amount: 6000,
    date: "2026-04-10",
    description: "Q2 audit preparation",
  },
  {
    id: "spend-ops-mar",
    treasury: DEFAULT_TREASURY_ID,
    costCenterId: "cc-primary-operations",
    costCenter: "Operations",
    token: "XLM",
    amount: 42500,
    date: "2026-03-05",
    description: "Node hosting & RPC credits",
  },
  {
    id: "spend-grants-q1",
    treasury: DEFAULT_TREASURY_ID,
    costCenterId: "cc-primary-grants",
    costCenter: "Grants",
    token: "USDC",
    amount: 16200,
    date: "2026-02-22",
    description: "Ecosystem developer grants",
  },
  {
    id: "spend-rd-q1",
    treasury: "R&D Treasury",
    costCenterId: "cc-rd-engineering",
    costCenter: "Engineering",
    token: "XLM",
    amount: 10000,
    date: "2026-01-25",
    description: "Prototype research stipend",
  },
];
import type { Proposal, RecurringSchedule } from "../types/accord";

export type ProjectedOutflowPoint = {
  month: string;
  label: string;
  timestamp: number;
  outflow: number;
  cumulativeOutflow: number;
  activeSchedulesCount: number;
};

export type RunwayEstimate = {
  runwayMonths: number | null;
  label: string;
  isDepleted: boolean;
};

export type ForecastSummary = {
  points: ProjectedOutflowPoint[];
  totalProjectedOutflow: number;
  averageMonthlyOutflow: number;
  runway: RunwayEstimate;
};

export type ForecastDeposit = {
  date: string;
  token: string;
  amount: string;
  status: "expected" | "confirmed";
};

export type ForecastOutflowObservation = {
  date: string;
  token: string;
  amount: string;
};

export type ForecastShortfall = {
  date: string;
  token: string;
  amount: string;
};

export type FundingProjectionOptions = {
  startDate: Date;
  months: number;
  openingBalances?: Record<string, string>;
  deposits?: ForecastDeposit[];
  minimumReserves?: Record<string, string>;
};

export type DepartmentBudgetEntry = {
  department: string;
  amount: string;
};

export type DepartmentBudgetRevision = {
  treasury: string;
  token: string;
  effectiveAt: string;
  entries: DepartmentBudgetEntry[];
};

export type DepartmentBudgetDiff = {
  treasury: string;
  token: string;
  from: string;
  to: string;
  additions: DepartmentBudgetEntry[];
  removals: DepartmentBudgetEntry[];
  changed: Array<{
    department: string;
    fromAmount: string;
    toAmount: string;
  }>;
};

export type DepartmentAllocation = {
  treasury: string;
  token: string;
  proposalId: number;
  department: string;
  amount: string;
};

export type DepartmentBudgetUsage = {
  treasury: string;
  token: string;
  department: string;
  budget: string;
  actual: string;
  committed: string;
};

export type DepartmentBudgetUtilization = DepartmentBudgetUsage & {
  remaining: string;
  actualPercent: number;
  committedPercent: number;
};

export type AssignedDepartmentTransfer = DepartmentAllocation & {
  status: "pending" | "executed";
};

export type DepartmentRollover = {
  sourcePeriod: string;
  targetPeriod: string;
  treasury: string;
  token: string;
  department: string;
  amount: string;
};

function divideExact(numerator: ExactDecimal, denominator: ExactDecimal): number {
  if (denominator.units === 0n) return 0;
  return Number(numerator.units) / Number(denominator.units) * 10 ** (denominator.scale - numerator.scale);
}

export function computeDepartmentBudgetUtilization(
  usages: DepartmentBudgetUsage[],
): DepartmentBudgetUtilization[] {
  return usages.map((usage) => {
    if (!usage.treasury.trim() || !usage.token.trim() || !usage.department.trim()) {
      throw new RangeError("Treasury, token, and department are required");
    }
    const budget = parseExactDecimal(usage.budget, "Budget");
    const actual = parseExactDecimal(usage.actual, "Actual spending");
    const committed = parseExactDecimal(usage.committed, "Committed spending");
    const remaining = subtractExact(subtractExact(budget, actual), committed);
    return {
      ...usage,
      remaining: formatExactDecimal(remaining),
      actualPercent: budget.units === 0n ? (actual.units > 0n ? Infinity : 0) : divideExact(actual, budget) * 100,
      committedPercent: budget.units === 0n ? (committed.units > 0n ? Infinity : 0) : divideExact(committed, budget) * 100,
    };
  });
}

/** Builds usage for one treasury/token revision. Executed allocations supersede their
 * pending assignment by proposal and department, so execution never counts twice. */
export function buildDepartmentBudgetUsage(
  revision: DepartmentBudgetRevision,
  actuals: DepartmentAllocation[],
  assignedTransfers: AssignedDepartmentTransfer[],
): DepartmentBudgetUsage[] {
  const inScope = (row: DepartmentAllocation) => row.treasury === revision.treasury && row.token === revision.token;
  const actualKeys = new Set(actuals.filter(inScope).map((row) => `${row.proposalId}|${row.department}`));
  return revision.entries.map((entry) => {
    let actual = zeroExact();
    let committed = zeroExact();
    for (const row of actuals.filter((item) => inScope(item) && item.department === entry.department)) {
      actual = addExact(actual, parseExactDecimal(row.amount, "Department actual"));
    }
    for (const row of assignedTransfers.filter((item) => inScope(item) && item.department === entry.department && item.status === "pending" && !actualKeys.has(`${item.proposalId}|${item.department}`))) {
      committed = addExact(committed, parseExactDecimal(row.amount, "Department commitment"));
    }
    return { treasury: revision.treasury, token: revision.token, department: entry.department, budget: entry.amount, actual: formatExactDecimal(actual), committed: formatExactDecimal(committed) };
  });
}

export function reallocateDepartmentBudget(
  revision: DepartmentBudgetRevision,
  fromDepartment: string,
  toDepartment: string,
  amount: string,
  actualByDepartment: Record<string, string> = {},
  committedByDepartment: Record<string, string> = {},
): DepartmentBudgetRevision {
  if (!fromDepartment.trim() || !toDepartment.trim() || fromDepartment === toDepartment) {
    throw new RangeError("Choose two different budget centers");
  }
  const transfer = parseExactDecimal(amount, "Reallocation amount");
  const entries = new Map(revision.entries.map((entry) => [entry.department, entry.amount]));
  const fromBudget = parseExactDecimal(entries.get(fromDepartment) ?? "0", "Source budget");
  const actual = parseExactDecimal(actualByDepartment[fromDepartment] ?? "0", "Source actual spending");
  const committed = parseExactDecimal(committedByDepartment[fromDepartment] ?? "0", "Source committed spending");
  if (compareExact(transfer, subtractExact(subtractExact(fromBudget, actual), committed)) > 0) {
    throw new RangeError("Reallocation exceeds unused allowance");
  }
  const toBudget = parseExactDecimal(entries.get(toDepartment) ?? "0", "Destination budget");
  entries.set(fromDepartment, formatExactDecimal(subtractExact(fromBudget, transfer)));
  entries.set(toDepartment, formatExactDecimal(addExact(toBudget, transfer)));
  return { ...revision, entries: [...entries].map(([department, entryAmount]) => ({ department, amount: entryAmount })) };
}

export function carryForwardDepartmentAllowance(
  closed: DepartmentBudgetRevision,
  next: DepartmentBudgetRevision,
  department: string,
  actual: string,
  cap: string,
  appliedRollovers: DepartmentRollover[] = [],
): { revision: DepartmentBudgetRevision; rollover: DepartmentRollover | null } {
  if (closed.treasury !== next.treasury || closed.token !== next.token) {
    throw new RangeError("Rollover periods must use the same treasury and token");
  }
  if (next.effectiveAt <= closed.effectiveAt) throw new RangeError("Target period must follow the closed period");
  const rolloverKey = `${closed.treasury}|${closed.token}|${closed.effectiveAt}|${next.effectiveAt}|${department}`;
  if (appliedRollovers.some((item) => `${item.treasury}|${item.token}|${item.sourcePeriod}|${item.targetPeriod}|${item.department}` === rolloverKey)) {
    return { revision: next, rollover: null };
  }
  const allowance = parseExactDecimal(closed.entries.find((entry) => entry.department === department)?.amount ?? "0", "Closed allowance");
  const spent = parseExactDecimal(actual, "Closed period actual spending");
  const rolloverCap = parseExactDecimal(cap, "Rollover cap");
  let unused = subtractExact(allowance, spent);
  if (unused.units < 0n) unused = zeroExact();
  const amount = compareExact(unused, rolloverCap) < 0 ? unused : rolloverCap;
  const entries = new Map(next.entries.map((entry) => [entry.department, entry.amount]));
  const current = parseExactDecimal(entries.get(department) ?? "0", "Next period allowance");
  entries.set(department, formatExactDecimal(addExact(current, amount)));
  const rollover = { sourcePeriod: closed.effectiveAt, targetPeriod: next.effectiveAt, treasury: closed.treasury, token: closed.token, department, amount: formatExactDecimal(amount) };
  return { revision: { ...next, entries: [...entries].map(([name, value]) => ({ department: name, amount: value })) }, rollover };
}

export type ForecastAssumptionSheet = {
  startDate: string;
  endDate: string;
  startingBalances: Array<{
    token: string;
    amount: string | null;
  }>;
  includedSchedules: Array<{
    id: number;
    token: string;
    amount: string;
  }>;
  unavailableInputs: string[];
};

export type FundingProjection = {
  startDate: string;
  endDate: string;
  shortfalls: ForecastShortfall[];
  reserveBreaches: ForecastShortfall[];
  endingBalances: Record<string, string>;
};

export type FrozenForecast = {
  startDate: string;
  endDate: string;
  projectedOutflows: ForecastOutflowObservation[];
};

export type ForecastAccuracyRow = {
  date: string;
  token: string;
  expected: string;
  actual: string | null;
  absoluteError: string | null;
  status: "observed" | "missing";
};

type ExactDecimal = { units: bigint; scale: number };

function parseExactDecimal(value: string, label: string): ExactDecimal {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new RangeError(`${label} must be a non-negative decimal amount`);
  const fraction = match[2] ?? "";
  return {
    units: BigInt(`${match[1]}${fraction}`),
    scale: fraction.length,
  };
}

function rescale(value: ExactDecimal, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}

function addExact(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  const scale = Math.max(left.scale, right.scale);
  return { units: rescale(left, scale) + rescale(right, scale), scale };
}

function subtractExact(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  const scale = Math.max(left.scale, right.scale);
  return { units: rescale(left, scale) - rescale(right, scale), scale };
}

function compareExact(left: ExactDecimal, right: ExactDecimal): number {
  const scale = Math.max(left.scale, right.scale);
  const difference = rescale(left, scale) - rescale(right, scale);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function formatExactDecimal(value: ExactDecimal): string {
  const negative = value.units < 0n;
  const digits = (negative ? -value.units : value.units).toString().padStart(value.scale + 1, "0");
  if (value.scale === 0) return `${negative ? "-" : ""}${digits}`;
  const whole = digits.slice(0, -value.scale);
  const fraction = digits.slice(-value.scale).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

function zeroExact(): ExactDecimal {
  return { units: 0n, scale: 0 };
}

function dateOnly(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function parseDateOnly(value: string, label: string): number {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(timestamp) ||
    dateOnly(timestamp) !== value
  ) {
    throw new RangeError(`${label} must be a valid YYYY-MM-DD date`);
  }
  return timestamp;
}

function parseBaseUnits(value: string, label: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new RangeError(`${label} must be a non-negative whole-number base-unit amount`);
  }
  return BigInt(value);
}

function proposalBaseUnits(proposal: Proposal): bigint {
  if (proposal.rawAmount !== undefined) {
    return parseBaseUnits(proposal.rawAmount, `Proposal #${proposal.id} raw amount`);
  }
  const amount = parseExactDecimal(proposal.amount, `Proposal #${proposal.id} amount`);
  return rescale(amount, 7);
}

export function allocateExecutedProposal(
  treasury: string,
  proposal: Proposal,
  allocations: Array<{ department: string; amount: string }>,
): DepartmentAllocation[] {
  if (!treasury.trim()) throw new RangeError("Treasury is required");
  if (proposal.status !== "executed" || proposal.kind !== "transfer") {
    throw new RangeError("Only executed transfer proposals can be allocated");
  }

  const payment = proposalBaseUnits(proposal);
  let allocated = 0n;
  const records = allocations.map((allocation, index) => {
    if (!allocation.department.trim()) {
      throw new RangeError(`Department ${index + 1} is required`);
    }
    const amount = parseBaseUnits(
      allocation.amount,
      `Department ${allocation.department} allocation`,
    );
    allocated += amount;
    return {
      treasury,
      token: proposal.tokenAddress ?? proposal.token,
      proposalId: proposal.id,
      department: allocation.department,
      amount: amount.toString(),
    };
  });

  if (allocated !== payment) {
    throw new RangeError(
      `Allocation sum ${allocated} does not match proposal payment ${payment}`,
    );
  }
  return records;
}

export function findUncategorizedDepartmentSpending(
  proposals: Proposal[],
  allocations: DepartmentAllocation[],
): Proposal[] {
  const allocatedProposalIds = new Set(
    allocations.map((allocation) => allocation.proposalId),
  );
  return proposals.filter((proposal) =>
    proposal.status === "executed" &&
    proposal.kind === "transfer" &&
    !allocatedProposalIds.has(proposal.id),
  );
}

export function saveDepartmentBudgetRevision(
  revisions: DepartmentBudgetRevision[],
  revision: DepartmentBudgetRevision,
): DepartmentBudgetRevision[] {
  if (!revision.treasury.trim() || !revision.token.trim()) {
    throw new RangeError("Treasury and token are required");
  }
  parseDateOnly(revision.effectiveAt, "Budget revision date");
  const entries = revision.entries.map((entry) => {
    if (!entry.department.trim()) throw new RangeError("Department is required");
    parseExactDecimal(entry.amount, `${entry.department} budget`);
    return { department: entry.department, amount: entry.amount };
  });
  return [
    ...revisions.map((existing) => ({
      ...existing,
      entries: existing.entries.map((entry) => ({ ...entry })),
    })),
    { ...revision, entries },
  ];
}

export function compareDepartmentBudgetRevisions(
  from: DepartmentBudgetRevision,
  to: DepartmentBudgetRevision,
): DepartmentBudgetDiff {
  if (from.treasury !== to.treasury || from.token !== to.token) {
    throw new RangeError("Budget revisions must belong to the same treasury and token");
  }
  parseDateOnly(from.effectiveAt, "From revision date");
  parseDateOnly(to.effectiveAt, "To revision date");
  if (to.effectiveAt < from.effectiveAt) {
    throw new RangeError("To revision must not predate the from revision");
  }

  const before = new Map(from.entries.map((entry) => [entry.department, entry.amount]));
  const after = new Map(to.entries.map((entry) => [entry.department, entry.amount]));
  const additions: DepartmentBudgetEntry[] = [];
  const removals: DepartmentBudgetEntry[] = [];
  const changed: DepartmentBudgetDiff["changed"] = [];

  for (const [department, amount] of [...after.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const previous = before.get(department);
    if (previous === undefined) additions.push({ department, amount });
    else if (previous !== amount) {
      changed.push({ department, fromAmount: previous, toAmount: amount });
    }
  }
  for (const [department, amount] of [...before.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!after.has(department)) removals.push({ department, amount });
  }

  return {
    treasury: from.treasury,
    token: from.token,
    from: from.effectiveAt,
    to: to.effectiveAt,
    additions,
    removals,
    changed,
  };
}

export function buildForecastAssumptionSheet(
  schedules: RecurringSchedule[],
  options: FundingProjectionOptions,
): ForecastAssumptionSheet {
  const horizon = projectionHorizon(options.startDate, options.months);
  const balances = options.openingBalances ?? {};
  const tokens = new Set([
    ...Object.keys(balances),
    ...schedules.map((schedule) => schedule.token ?? "XLM"),
  ]);
  const unavailableInputs: string[] = [];
  const startingBalances = [...tokens].sort().map((token) => {
    const amount = balances[token];
    if (amount === undefined) {
      unavailableInputs.push(`Starting balance for ${token} is unavailable`);
      return { token, amount: null };
    }
    try {
      parseExactDecimal(amount, `${token} starting balance`);
      return { token, amount };
    } catch {
      unavailableInputs.push(`Starting balance for ${token} is invalid`);
      return { token, amount: null };
    }
  });

  const includedSchedules = schedules.flatMap((schedule) => {
    try {
      if (schedule.status !== "active") return [];
      if (!Number.isFinite(schedule.interval) || (schedule.interval ?? 0) <= 0) {
        throw new RangeError("Invalid interval");
      }
      parseExactDecimal(schedule.amount, `Schedule ${schedule.id} amount`);
      return [{
        id: schedule.id,
        token: schedule.token ?? "XLM",
        amount: schedule.amount,
      }];
    } catch {
      unavailableInputs.push(`Schedule ${schedule.id} input is unavailable`);
      return [];
    }
  });

  return {
    startDate: dateOnly(horizon.start),
    endDate: dateOnly(horizon.end),
    startingBalances,
    includedSchedules,
    unavailableInputs,
  };
}

type ScheduledOutflow = ForecastOutflowObservation & {
  timestamp: number;
  scheduleId: number;
};

function projectScheduleOutflows(
  schedules: RecurringSchedule[],
  startTimestamp: number,
  endTimestamp: number,
): ScheduledOutflow[] {
  const outflows: ScheduledOutflow[] = [];

  for (const schedule of schedules) {
    if (schedule.status !== "active") continue;
    const intervalSeconds = schedule.interval ?? 0;
    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) continue;

    const amount = parseExactDecimal(schedule.amount, `Schedule ${schedule.id} amount`);
    if (amount.units <= 0n) continue;
    const disbursed = parseExactDecimal(schedule.totalDisbursed || "0", `Schedule ${schedule.id} total disbursed`);
    const cap = schedule.cap === undefined
      ? null
      : parseExactDecimal(schedule.cap, `Schedule ${schedule.id} cap`);
    let remaining = cap === null ? null : subtractExact(cap, disbursed);
    if (remaining !== null && remaining.units < 0n) remaining = zeroExact();

    const toTimestamp = (value: number | string | undefined): number | undefined => {
      if (value === undefined) return undefined;
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) throw new RangeError(`Schedule ${schedule.id} date is invalid`);
      return numeric > 1e11 ? numeric : numeric * 1000;
    };
    const endDate = toTimestamp(schedule.endDate);
    const cliff = toTimestamp(schedule.cliff);
    let timestamp = schedule.nextDisbursementTs ?? startTimestamp;
    const intervalMs = intervalSeconds * 1000;
    if (!Number.isFinite(timestamp) || !Number.isFinite(intervalMs)) {
      throw new RangeError(`Schedule ${schedule.id} timing is invalid`);
    }

    if (timestamp < startTimestamp) timestamp = startTimestamp;
    while (
      timestamp < endTimestamp &&
      (endDate === undefined || timestamp <= endDate) &&
      (remaining === null || remaining.units > 0n)
    ) {
      if (
        (cliff === undefined || timestamp >= cliff) &&
        (remaining === null || remaining.units > 0n)
      ) {
        const payout = remaining === null || compareExact(amount, remaining) <= 0
          ? amount
          : remaining;
        outflows.push({
          date: dateOnly(timestamp),
          token: schedule.token ?? "XLM",
          amount: formatExactDecimal(payout),
          timestamp,
          scheduleId: schedule.id,
        });
        if (remaining !== null) remaining = subtractExact(remaining, payout);
      }
      const previousTimestamp = timestamp;
      timestamp += intervalMs;
      if (timestamp <= previousTimestamp) {
        throw new RangeError(`Schedule ${schedule.id} interval is too small to advance its date`);
      }
      if (!Number.isFinite(timestamp)) break;
    }
  }

  return outflows;
}

function projectionHorizon(startDate: Date, months: number): { start: number; end: number } {
  if (!Number.isFinite(startDate.getTime())) throw new RangeError("Forecast start date is invalid");
  if (!Number.isInteger(months) || months < 1) throw new RangeError("Forecast horizon must be at least one month");
  return {
    start: startDate.getTime(),
    end: Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + months, 1),
  };
}

function recordWorst(
  records: Map<string, ForecastShortfall>,
  date: string,
  token: string,
  amount: ExactDecimal,
): void {
  if (amount.units <= 0n) return;
  const key = `${date}\u0000${token}`;
  const existing = records.get(key);
  if (!existing || compareExact(amount, parseExactDecimal(existing.amount, "Recorded amount")) > 0) {
    records.set(key, { date, token, amount: formatExactDecimal(amount) });
  }
}

function projectFunding(
  schedules: RecurringSchedule[],
  options: FundingProjectionOptions,
): FundingProjection {
  const horizon = projectionHorizon(options.startDate, options.months);
  const endDate = dateOnly(horizon.end);
  const outflows = projectScheduleOutflows(schedules, horizon.start, horizon.end);
  const deposits = (options.deposits ?? []).map((deposit, index) => {
    const timestamp = parseDateOnly(deposit.date, `Deposit ${index + 1} date`);
    parseExactDecimal(deposit.amount, `Deposit ${index + 1} amount`);
    if (!deposit.token.trim()) throw new RangeError(`Deposit ${index + 1} token is required`);
    return { ...deposit, timestamp, index };
  });
  // Process same-day outflows first so temporary intraday funding gaps are not hidden by later deposits.
  const transactions = [
    ...outflows.map((outflow) => ({ ...outflow, direction: "outflow" as const })),
    ...deposits
      .filter((deposit) => deposit.timestamp >= horizon.start && deposit.timestamp < horizon.end)
      .map((deposit) => ({
        ...deposit,
        scheduleId: Number.MAX_SAFE_INTEGER,
        direction: "inflow" as const,
      })),
  ].sort((left, right) =>
    left.date.localeCompare(right.date) ||
    (left.direction === right.direction ? 0 : left.direction === "outflow" ? -1 : 1) ||
    left.timestamp - right.timestamp ||
    left.scheduleId - right.scheduleId ||
    ("index" in left ? left.index : 0) - ("index" in right ? right.index : 0),
  );

  const balances = new Map<string, ExactDecimal>();
  const reserves = new Map<string, ExactDecimal>();
  for (const [token, amount] of Object.entries(options.openingBalances ?? {})) {
    if (!token.trim()) throw new RangeError("Opening balance token is required");
    balances.set(token, parseExactDecimal(amount, `${token} opening balance`));
  }
  for (const [token, amount] of Object.entries(options.minimumReserves ?? {})) {
    if (!token.trim()) throw new RangeError("Reserve token is required");
    reserves.set(token, parseExactDecimal(amount, `${token} minimum reserve`));
  }

  const shortfalls = new Map<string, ForecastShortfall>();
  const reserveBreaches = new Map<string, ForecastShortfall>();
  for (const [token, reserve] of reserves) {
    const balance = balances.get(token) ?? zeroExact();
    if (compareExact(balance, reserve) < 0) {
      recordWorst(reserveBreaches, dateOnly(horizon.start), token, subtractExact(reserve, balance));
    }
  }
  for (const transaction of transactions) {
    const balance = balances.get(transaction.token) ?? zeroExact();
    const amount = parseExactDecimal(transaction.amount, `${transaction.token} transaction amount`);
    const nextBalance = transaction.direction === "outflow"
      ? subtractExact(balance, amount)
      : addExact(balance, amount);
    balances.set(transaction.token, nextBalance);

    if (nextBalance.units < 0n) {
      recordWorst(shortfalls, transaction.date, transaction.token, {
        units: -nextBalance.units,
        scale: nextBalance.scale,
      });
    }
    const reserve = reserves.get(transaction.token);
    if (reserve && compareExact(nextBalance, reserve) < 0) {
      recordWorst(reserveBreaches, transaction.date, transaction.token, subtractExact(reserve, nextBalance));
    }
  }

  return {
    startDate: dateOnly(horizon.start),
    endDate,
    shortfalls: [...shortfalls.values()].sort((a, b) => a.date.localeCompare(b.date) || a.token.localeCompare(b.token)),
    reserveBreaches: [...reserveBreaches.values()].sort((a, b) => a.date.localeCompare(b.date) || a.token.localeCompare(b.token)),
    endingBalances: Object.fromEntries(
      [...balances.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([token, amount]) => [token, formatExactDecimal(amount)]),
    ),
  };
}

export function computeFundingProjection(
  schedules: RecurringSchedule[],
  options: FundingProjectionOptions,
): FundingProjection {
  return projectFunding(schedules.map((schedule) => ({ ...schedule })), {
    ...options,
    openingBalances: { ...(options.openingBalances ?? {}) },
    deposits: (options.deposits ?? []).map((deposit) => ({ ...deposit })),
    minimumReserves: { ...options.minimumReserves },
  });
}

export function stressDelayedDeposits(
  schedules: RecurringSchedule[],
  options: FundingProjectionOptions,
  delayDays: number,
): {
  original: FundingProjection;
  delayed: FundingProjection;
  delayedDepositsOutsideHorizon: ForecastDeposit[];
} {
  if (!Number.isInteger(delayDays) || delayDays < 0) {
    throw new RangeError("Deposit delay must be a non-negative whole number of days");
  }
  const delayedDeposits = (options.deposits ?? []).map((deposit) => ({
    ...deposit,
    date: dateOnly(parseDateOnly(deposit.date, "Deposit date") + delayDays * 86_400_000),
  }));
  const delayedDepositsOutsideHorizon = delayedDeposits.filter((deposit) =>
    parseDateOnly(deposit.date, "Delayed deposit date") >= projectionHorizon(options.startDate, options.months).end,
  );
  return {
    original: computeFundingProjection(schedules, options),
    delayed: computeFundingProjection(schedules, { ...options, deposits: delayedDeposits }),
    delayedDepositsOutsideHorizon,
  };
}

export function exportProjectedShortfallsCsv(shortfalls: ForecastShortfall[]): string {
  const escape = (value: string) => {
    const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return [
    ["date", "token", "amount"].join(","),
    ...shortfalls.map((shortfall) =>
      [shortfall.date, shortfall.token, shortfall.amount].map(escape).join(","),
    ),
  ].join("\r\n");
}

export function freezeForecastProjection(
  schedules: RecurringSchedule[],
  startDate: Date,
  months: number,
): FrozenForecast {
  const horizon = projectionHorizon(startDate, months);
  const totals = new Map<string, ExactDecimal>();
  for (const outflow of projectScheduleOutflows(schedules.map((schedule) => ({ ...schedule })), horizon.start, horizon.end)) {
    const key = `${outflow.date}\u0000${outflow.token}`;
    totals.set(
      key,
      addExact(totals.get(key) ?? zeroExact(), parseExactDecimal(outflow.amount, "Projected outflow")),
    );
  }
  return {
    startDate: dateOnly(horizon.start),
    endDate: dateOnly(horizon.end),
    projectedOutflows: [...totals.entries()]
      .map(([key, amount]) => {
        const [date, token] = key.split("\u0000");
        return { date, token, amount: formatExactDecimal(amount) };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.token.localeCompare(b.token)),
  };
}

export function measureForecastAccuracy(
  frozen: FrozenForecast,
  observations: ForecastOutflowObservation[],
  completedThrough: string,
): ForecastAccuracyRow[] {
  const completedTimestamp = parseDateOnly(completedThrough, "Completed-through date");
  const startTimestamp = parseDateOnly(frozen.startDate, "Frozen forecast start date");
  const endTimestamp = parseDateOnly(frozen.endDate, "Frozen forecast end date");
  const expected = new Map<string, ExactDecimal>();
  const actual = new Map<string, ExactDecimal>();
  const display = new Map<string, { date: string; token: string }>();
  const addObservation = (
    target: Map<string, ExactDecimal>,
    observation: ForecastOutflowObservation,
    label: string,
  ) => {
    const timestamp = parseDateOnly(observation.date, `${label} date`);
    if (timestamp < startTimestamp || timestamp >= endTimestamp || timestamp > completedTimestamp) return;
    if (!observation.token.trim()) throw new RangeError(`${label} token is required`);
    const amount = parseExactDecimal(observation.amount, `${label} amount`);
    const key = `${observation.date}\u0000${observation.token}`;
    target.set(key, addExact(target.get(key) ?? zeroExact(), amount));
    display.set(key, { date: observation.date, token: observation.token });
  };
  for (const point of frozen.projectedOutflows) addObservation(expected, point, "Frozen forecast");
  for (const point of observations) addObservation(actual, point, "Actual observation");

  return [...new Set([...expected.keys(), ...actual.keys()])]
    .map((key) => {
      const identity = display.get(key)!;
      const expectedAmount = expected.get(key) ?? zeroExact();
      const actualAmount = actual.get(key);
      const difference = actualAmount === undefined
        ? null
        : subtractExact(
          compareExact(actualAmount, expectedAmount) >= 0 ? actualAmount : expectedAmount,
          compareExact(actualAmount, expectedAmount) >= 0 ? expectedAmount : actualAmount,
        );
      return {
        ...identity,
        expected: formatExactDecimal(expectedAmount),
        actual: actualAmount === undefined ? null : formatExactDecimal(actualAmount),
        absoluteError: difference === null ? null : formatExactDecimal(difference),
        status: actualAmount === undefined ? "missing" as const : "observed" as const,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.token.localeCompare(b.token));
}

export function computeProjectedOutflowSeries(
  schedules: RecurringSchedule[],
  options: {
    months?: number;
    startDate?: Date;
  } = {},
): ProjectedOutflowPoint[] {
  const monthsCount = Math.max(1, options.months ?? 6);
  const now = options.startDate ?? new Date();

  // Create monthly time windows
  const windows: { start: number; end: number; monthKey: string; label: string }[] = [];
  for (let i = 0; i < monthsCount; i++) {
    const start = new Date(now.getFullYear(), now.getMonth() + i, 1, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth() + i + 1, 0, 23, 59, 59, 999);
    const monthKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`;
    const label = start.toLocaleDateString("en-US", { month: "short", year: "numeric" });
    windows.push({ start: start.getTime(), end: end.getTime(), monthKey, label });
  }

  const horizonEnd = windows[windows.length - 1].end;

  // Filter active schedules and initialize simulation state
  const activeSchedules = schedules.filter((s) => s.status === "active");

  const scheduleSimStates = activeSchedules.map((s) => {
    const amount = Number.parseFloat(s.amount);
    const intervalSecs = s.interval ?? 0;
    const intervalMs = Math.max(1, intervalSecs * 1000);

    const capNum = s.cap !== undefined ? Number.parseFloat(s.cap) : Infinity;
    const disbursedNum = s.totalDisbursed ? Number.parseFloat(s.totalDisbursed) : 0;
    const remainingCap = Number.isFinite(capNum) ? Math.max(0, capNum - disbursedNum) : Infinity;

    const endDateTs =
      s.endDate !== undefined
        ? Number(s.endDate) > 1e11
          ? Number(s.endDate)
          : Number(s.endDate) * 1000
        : undefined;

    const cliffTs =
      s.cliff !== undefined
        ? Number(s.cliff) > 1e11
          ? Number(s.cliff)
          : Number(s.cliff) * 1000
        : undefined;

    const nextDisbursementTs = s.nextDisbursementTs ?? now.getTime();

    return {
      id: s.id,
      amount: Number.isFinite(amount) ? Math.max(0, amount) : 0,
      intervalMs,
      remainingCap,
      endDateTs,
      cliffTs,
      currentNextTs: nextDisbursementTs,
      valid: Number.isFinite(amount) && amount > 0 && intervalSecs > 0,
    };
  });

  const points: ProjectedOutflowPoint[] = [];
  let cumulativeOutflow = 0;

  for (const window of windows) {
    let windowOutflow = 0;
    let activeInWindow = 0;

    for (const sim of scheduleSimStates) {
      if (!sim.valid) continue;
      if (sim.remainingCap <= 0) continue;
      if (sim.endDateTs !== undefined && window.start > sim.endDateTs) continue;

      let scheduleContributedInWindow = false;

      // Disburse all occurrences that land within or before this window end
      while (sim.currentNextTs <= window.end && sim.currentNextTs <= horizonEnd) {
        if (sim.currentNextTs >= window.start) {
          if (sim.cliffTs === undefined || sim.currentNextTs >= sim.cliffTs) {
            if (sim.endDateTs === undefined || sim.currentNextTs <= sim.endDateTs) {
              if (sim.remainingCap > 0) {
                const payout = Math.min(sim.amount, sim.remainingCap);
                windowOutflow += payout;
                sim.remainingCap -= payout;
                scheduleContributedInWindow = true;
              }
            }
          }
        }

        // Advance to next disbursement
        sim.currentNextTs += sim.intervalMs;

        // If cap reached, stop processing this schedule
        if (sim.remainingCap <= 0) break;
      }

      if (scheduleContributedInWindow || (sim.remainingCap > 0 && (sim.endDateTs === undefined || window.end <= sim.endDateTs))) {
        activeInWindow++;
      }
    }

    cumulativeOutflow += windowOutflow;

    points.push({
      month: window.monthKey,
      label: window.label,
      timestamp: window.start,
      outflow: Math.round(windowOutflow * 100) / 100,
      cumulativeOutflow: Math.round(cumulativeOutflow * 100) / 100,
      activeSchedulesCount: activeInWindow,
    });
  }

  return points;
}

export function computeRunway(
  currentBalance: number,
  averageMonthlyOutflow: number,
  points: ProjectedOutflowPoint[] = [],
): RunwayEstimate {
  if (!Number.isFinite(currentBalance) || currentBalance <= 0) {
    return {
      runwayMonths: 0,
      label: "0 months (depleted)",
      isDepleted: true,
    };
  }

  if (!Number.isFinite(averageMonthlyOutflow) || averageMonthlyOutflow <= 0) {
    return {
      runwayMonths: null,
      label: "Runway: ∞ (No recurring outflow)",
      isDepleted: false,
    };
  }

  // Check if balance runs out during projected points
  for (let i = 0; i < points.length; i++) {
    if (points[i].cumulativeOutflow >= currentBalance) {
      const prevCumulative = i > 0 ? points[i - 1].cumulativeOutflow : 0;
      const neededInMonth = currentBalance - prevCumulative;
      const monthOutflow = points[i].outflow;
      const fraction = monthOutflow > 0 ? neededInMonth / monthOutflow : 0;
      const months = Math.max(0, Math.round((i + fraction) * 10) / 10);
      return {
        runwayMonths: months,
        label: `${months} months`,
        isDepleted: false,
      };
    }
  }

  // If balance exceeds cumulative outflow of window, project based on average monthly outflow
  const estimatedMonths = Math.round((currentBalance / averageMonthlyOutflow) * 10) / 10;
  return {
    runwayMonths: estimatedMonths,
    label: `${estimatedMonths} months`,
    isDepleted: false,
  };
}

export function computeRecurringForecast(
  schedules: RecurringSchedule[],
  currentBalance = 0,
  months = 6,
  startDate?: Date,
): ForecastSummary {
  const points = computeProjectedOutflowSeries(schedules, { months, startDate });
  const totalProjectedOutflow = points.reduce((acc, p) => acc + p.outflow, 0);
  const averageMonthlyOutflow = points.length > 0 ? totalProjectedOutflow / points.length : 0;
  const runway = computeRunway(currentBalance, averageMonthlyOutflow, points);

  return {
    points,
    totalProjectedOutflow: Math.round(totalProjectedOutflow * 100) / 100,
    averageMonthlyOutflow: Math.round(averageMonthlyOutflow * 100) / 100,
    runway,
  };
}

export type ForecastScenario = {
  id: string;
  name: string;
  currentBalance: number;
  schedules: RecurringSchedule[];
};

export function createForecastScenario(
  name: string,
  schedules: RecurringSchedule[],
  currentBalance = 0,
): ForecastScenario {
  return {
    id: `scenario-${name.toLowerCase().replace(/\s+/g, "-")}`,
    name,
    currentBalance,
    schedules: schedules.map((s) => ({ ...s })),
  };
}

export function updateScenarioSchedule(
  scenario: ForecastScenario,
  scheduleId: RecurringSchedule["id"],
  patch: Partial<RecurringSchedule>,
): ForecastScenario {
  return {
    ...scenario,
    schedules: scenario.schedules.map((s) =>
      s.id === scheduleId ? { ...s, ...patch } : { ...s },
    ),
  };
}

export type SettlementCashEvent = {
  id: string;
  date: string;
  kind: "inflow" | "outflow";
  amount: number;
};

export type FundingGapReport = {
  closingBalance: number;
  worstIntradayDeficit: number;
  deficitDates: string[];
};

export function calculateFundingGapsByDate(
  startingBalance: number,
  events: SettlementCashEvent[],
): FundingGapReport {
  const sorted = [...events].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.kind !== b.kind) return a.kind === "outflow" ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  let balance = startingBalance;
  let minBalance = startingBalance;
  const deficitDates = new Set<string>();

  for (const ev of sorted) {
    balance += ev.kind === "inflow" ? ev.amount : -ev.amount;
    if (balance < 0) {
      deficitDates.add(ev.date);
    }
    if (balance < minBalance) {
      minBalance = balance;
    }
  }

  return {
    closingBalance: balance,
    worstIntradayDeficit: minBalance < 0 ? Math.abs(minBalance) : 0,
    deficitDates: Array.from(deficitDates),
  };
}

export type CashPlanPoint = {
  date: string;
  asset: string;
  balance: number;
};

export type CashPlanDiffRow = {
  date: string;
  asset: string;
  planABalance: number;
  planBBalance: number;
  difference: number;
};

export function compareCashPlans(
  planA: CashPlanPoint[],
  planB: CashPlanPoint[],
): CashPlanDiffRow[] {
  const index = new Map<string, { date: string; asset: string; a: number; b: number }>();

  for (const pt of planA) {
    const key = `${pt.date}::${pt.asset}`;
    const entry = index.get(key) ?? { date: pt.date, asset: pt.asset, a: 0, b: 0 };
    entry.a = pt.balance;
    index.set(key, entry);
  }

  for (const pt of planB) {
    const key = `${pt.date}::${pt.asset}`;
    const entry = index.get(key) ?? { date: pt.date, asset: pt.asset, a: 0, b: 0 };
    entry.b = pt.balance;
    index.set(key, entry);
  }

  return Array.from(index.values())
    .sort((x, y) => x.date.localeCompare(y.date) || x.asset.localeCompare(y.asset))
    .map((entry) => ({
      date: entry.date,
      asset: entry.asset,
      planABalance: entry.a,
      planBBalance: entry.b,
      difference: entry.b - entry.a,
    }));
}
