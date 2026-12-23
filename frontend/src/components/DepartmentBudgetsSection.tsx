import { useMemo, useState, type FormEvent } from "react";
import type { Proposal } from "../types/accord";
import {
  computeBudgetUtilizations,
  DEFAULT_TREASURY_ID,
  proposalsToDepartmentSpend,
  removePeriodBudget,
  setPeriodBudget,
  SYNTHETIC_BUDGET_FIXTURES,
  SYNTHETIC_SPEND_FIXTURES,
  type BudgetStatus,
  type PeriodBudget,
} from "../lib/forecast";

type DepartmentBudgetsSectionProps = {
  proposals?: Proposal[];
};

const STATUS_BADGE_STYLES: Record<BudgetStatus, string> = {
  under: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  warning: "bg-amber-500/10 text-amber-300 border-amber-500/20",
  exceeded: "bg-red-500/10 text-red-400 border-red-500/20",
};

const STATUS_LABELS: Record<BudgetStatus, string> = {
  under: "Under Budget",
  warning: "Near Limit",
  exceeded: "Over Budget",
};

function formatTokenAmount(value: number, token: string): string {
  return `${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${token}`;
}

export function DepartmentBudgetsSection({
  proposals = [],
}: DepartmentBudgetsSectionProps) {
  const [budgets, setBudgets] = useState<PeriodBudget[]>(() => [
    ...SYNTHETIC_BUDGET_FIXTURES,
  ]);
  const [includeLiveProposals, setIncludeLiveProposals] = useState(false);

  const [treasuryFilter, setTreasuryFilter] = useState<string>("all");
  const [tokenFilter, setTokenFilter] = useState<string>("all");

  // Off-chain planning form state
  const [treasury, setTreasury] = useState<string>(DEFAULT_TREASURY_ID);
  const [costCenter, setCostCenter] = useState<string>("Engineering");
  const [token, setToken] = useState<string>("USDC");
  const [periodStart, setPeriodStart] = useState<string>("2026-07-01");
  const [periodEnd, setPeriodEnd] = useState<string>("2026-09-30");
  const [limitInput, setLimitInput] = useState<string>("28000");
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const treasuryOptions = useMemo(() => {
    const set = new Set<string>(budgets.map((b) => b.treasury));
    return ["all", ...Array.from(set).sort()];
  }, [budgets]);

  const tokenOptions = useMemo(() => {
    const set = new Set<string>(budgets.map((b) => b.token));
    return ["all", ...Array.from(set).sort()];
  }, [budgets]);

  const spendRecords = useMemo(() => {
    if (!includeLiveProposals || proposals.length === 0) {
      return SYNTHETIC_SPEND_FIXTURES;
    }
    return [
      ...SYNTHETIC_SPEND_FIXTURES,
      ...proposalsToDepartmentSpend(proposals, DEFAULT_TREASURY_ID),
    ];
  }, [includeLiveProposals, proposals]);

  const utilizations = useMemo(() => {
    const filteredBudgets = budgets.filter((b) => {
      if (treasuryFilter !== "all" && b.treasury !== treasuryFilter) {
        return false;
      }
      if (tokenFilter !== "all" && b.token !== tokenFilter) {
        return false;
      }
      return true;
    });
    return computeBudgetUtilizations(filteredBudgets, spendRecords);
  }, [budgets, spendRecords, treasuryFilter, tokenFilter]);

  const handleAddBudget = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const parsedLimit = Number(limitInput);
    const result = setPeriodBudget(budgets, {
      treasury,
      costCenter,
      token,
      periodStart,
      periodEnd,
      limit: parsedLimit,
    });

    if (!result.ok) {
      setFormError(result.error);
      return;
    }

    setBudgets(result.budgets);
    setFormSuccess(
      `Saved off-chain budget for ${result.budget.costCenter} (${result.budget.token}) from ${result.budget.periodStart} to ${result.budget.periodEnd}. On-chain limits untouched.`,
    );
  };

  const handleRemoveBudget = (id: string) => {
    setFormError(null);
    setFormSuccess(null);
    setBudgets((prev) => removePeriodBudget(prev, id));
  };

  const handleResetFixtures = () => {
    setFormError(null);
    setFormSuccess(null);
    setTreasuryFilter("all");
    setTokenFilter("all");
    setBudgets([...SYNTHETIC_BUDGET_FIXTURES]);
  };

  return (
    <section
      aria-labelledby="department-budgets-heading"
      className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 mb-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h3 id="department-budgets-heading" className="font-semibold text-sm">
            Department Period Budgets
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            Off-chain planning allowances by treasury, cost center, and token.
            Planning edits leave on-chain spending limits untouched.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs px-2.5 py-1 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">
            Synthetic Fixtures
          </span>
          <button
            type="button"
            onClick={handleResetFixtures}
            className="text-xs px-3 py-1 bg-zinc-800 text-zinc-200 hover:bg-zinc-700 hover:text-white rounded-md transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            Reset Fixtures
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 mb-5">
        <div>
          <label
            htmlFor="budget-filter-treasury"
            className="block text-xs text-zinc-500 mb-1"
          >
            Filter Treasury
          </label>
          <select
            id="budget-filter-treasury"
            value={treasuryFilter}
            onChange={(e) => setTreasuryFilter(e.target.value)}
            className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            {treasuryOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt === "all" ? "All Treasuries" : opt}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label
            htmlFor="budget-filter-token"
            className="block text-xs text-zinc-500 mb-1"
          >
            Filter Token
          </label>
          <select
            id="budget-filter-token"
            value={tokenFilter}
            onChange={(e) => setTokenFilter(e.target.value)}
            className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            {tokenOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt === "all" ? "All Tokens" : opt}
              </option>
            ))}
          </select>
        </div>
        {proposals.length > 0 && (
          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 pb-2 cursor-pointer">
            <input
              type="checkbox"
              checked={includeLiveProposals}
              onChange={(e) => setIncludeLiveProposals(e.target.checked)}
              className="rounded border-zinc-700 bg-zinc-950 text-emerald-500 focus:ring-zinc-400"
            />
            Include executed proposals in spend
          </label>
        )}
      </div>

      <form
        onSubmit={handleAddBudget}
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 mb-5 p-4 rounded-lg bg-zinc-950/60 border border-zinc-800/80"
      >
        <div>
          <label
            htmlFor="budget-treasury"
            className="block text-xs text-zinc-500 mb-1"
          >
            Treasury
          </label>
          <input
            id="budget-treasury"
            type="text"
            value={treasury}
            onChange={(e) => setTreasury(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="budget-cost-center"
            className="block text-xs text-zinc-500 mb-1"
          >
            Cost Center
          </label>
          <input
            id="budget-cost-center"
            type="text"
            value={costCenter}
            onChange={(e) => setCostCenter(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="budget-token"
            className="block text-xs text-zinc-500 mb-1"
          >
            Token
          </label>
          <input
            id="budget-token"
            type="text"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm uppercase focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="budget-period-start"
            className="block text-xs text-zinc-500 mb-1"
          >
            Period Start
          </label>
          <input
            id="budget-period-start"
            type="date"
            value={periodStart}
            onChange={(e) => setPeriodStart(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="budget-period-end"
            className="block text-xs text-zinc-500 mb-1"
          >
            Period End
          </label>
          <input
            id="budget-period-end"
            type="date"
            value={periodEnd}
            onChange={(e) => setPeriodEnd(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </div>
        <div className="flex flex-col justify-between gap-2">
          <div>
            <label
              htmlFor="budget-limit"
              className="block text-xs text-zinc-500 mb-1"
            >
              Allowance Limit
            </label>
            <input
              id="budget-limit"
              type="number"
              min="0"
              step="any"
              value={limitInput}
              onChange={(e) => setLimitInput(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="w-full text-xs px-3 py-2 bg-emerald-600 text-white hover:bg-emerald-500 rounded-lg font-medium transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            Add Period Budget
          </button>
        </div>
      </form>

      {formError && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
        >
          {formError}
        </div>
      )}

      {formSuccess && (
        <div
          role="status"
          className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300"
        >
          {formSuccess}
        </div>
      )}

      {utilizations.length === 0 ? (
        <div className="py-10 text-center text-sm text-zinc-500">
          No department budgets match the selected treasury and token filters.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-500">
                <th className="py-2 pr-3 font-medium">Treasury</th>
                <th className="py-2 pr-3 font-medium">Cost Center</th>
                <th className="py-2 pr-3 font-medium">Period</th>
                <th className="py-2 pr-3 font-medium">Allowance</th>
                <th className="py-2 pr-3 font-medium">Spent</th>
                <th className="py-2 pr-3 font-medium">Remaining</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {utilizations.map(
                ({ budget, spent, remaining, utilizationPct, status }) => {
                  const barWidth = Math.min(100, Math.max(0, utilizationPct));
                  const barColor =
                    status === "exceeded"
                      ? "bg-red-500"
                      : status === "warning"
                        ? "bg-amber-400"
                        : "bg-emerald-500";
                  return (
                    <tr key={budget.id} className="text-zinc-200">
                      <td className="py-3 pr-3 whitespace-nowrap">
                        {budget.treasury}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-medium text-white">
                        {budget.costCenter}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-mono text-zinc-400">
                        {budget.periodStart} → {budget.periodEnd}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-mono">
                        {formatTokenAmount(budget.limit, budget.token)}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-mono">
                        <div>{formatTokenAmount(spent, budget.token)}</div>
                        <div className="mt-1 h-1.5 w-24 rounded-full bg-zinc-800 overflow-hidden">
                          <div
                            role="progressbar"
                            aria-label={`${budget.costCenter} ${budget.periodStart} budget utilization`}
                            aria-valuenow={Math.round(utilizationPct)}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            className={`h-full ${barColor}`}
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      </td>
                      <td
                        className={`py-3 pr-3 whitespace-nowrap font-mono ${
                          remaining < 0 ? "text-red-400" : "text-zinc-300"
                        }`}
                      >
                        {formatTokenAmount(remaining, budget.token)}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-medium ${STATUS_BADGE_STYLES[status]}`}
                        >
                          {STATUS_LABELS[status]} ({utilizationPct.toFixed(1)}%)
                        </span>
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleRemoveBudget(budget.id)}
                          aria-label={`Remove ${budget.costCenter} ${budget.token} ${budget.periodStart} budget`}
                          className="text-xs text-zinc-400 hover:text-red-300 px-2 py-1 rounded hover:bg-zinc-800 transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                },
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
