import { RestrictedFunds } from "../components/RestrictedFunds";
import { useMemo, useState, type FormEvent } from "react";
import { jsPDF } from "jspdf";
import { StatCard } from "../components/StatCard";
import { SpendByCategoryChart } from "../components/SpendByCategoryChart";
import { SpendByOwnerChart } from "../components/SpendByOwnerChart";
import { TreasuryBalanceChart } from "../components/TreasuryBalanceChart";
import { ProposalActivityChart } from "../components/ProposalActivityChart";
import { TreasuryFlowChart } from "../components/TreasuryFlowChart";
import { SavedViews } from "../components/SavedViews";
import { useTreasuryAnalytics } from "../hooks/useTreasuryAnalytics";
import { formatCurrency, formatTimeSeriesLabel } from "../lib/soroban";
import {
  buildExportFilename,
  buildSpendCsv,
  buildTreasuryCsv,
  DEFAULT_ANALYTICS_FILTERS,
  downloadCsv,
  type AnalyticsFilters,
  type CategoryFilter,
  type SpendByCategoryRow,
  type SpendByOwner,
  type TreasuryFlowPoint,
} from "../lib/analytics";
import { DepartmentBudgetsSection } from "../components/DepartmentBudgetsSection";
import { getSavedViews, removeSavedView, saveView, type SavedView } from "../lib/savedViews";
import {
  allocateExecutedProposal,
  carryForwardDepartmentAllowance,
  computeDepartmentBudgetUtilization,
  compareDepartmentBudgetRevisions,
  findUncategorizedDepartmentSpending,
  reallocateDepartmentBudget,
  saveDepartmentBudgetRevision,
  type DepartmentAllocation,
  type DepartmentBudgetRevision,
  type DepartmentRollover,
} from "../lib/forecast";
import type {
  AnalyticsAmount,
  AnalyticsGranularity,
  AnalyticsQuery,
  CategorySpendBucket,
  OwnerSpendBucket,
  ProposalCategory,
  TreasuryFlowBucket,
  Proposal,
} from "../types/accord";

const CATEGORY_OPTIONS: { key: CategoryFilter; label: string }[] = [
  { key: "all", label: "All Categories" },
  { key: "Transfer", label: "Transfer" },
  { key: "Payroll", label: "Payroll" },
  { key: "Grant", label: "Grant" },
  { key: "Ops", label: "Ops" },
  { key: "Other", label: "Other" },
];

function toQuery(filters: AnalyticsFilters): AnalyticsQuery {
  return {
    ...(filters.startDate ? { startDate: filters.startDate } : {}),
    ...(filters.endDate ? { endDate: filters.endDate } : {}),
    ...(filters.category !== "all" ? { category: filters.category as ProposalCategory } : {}),
    ...(filters.owner ? { owner: filters.owner } : {}),
    granularity: "month",
  };
}

function formatTotals(totals: Record<string, AnalyticsAmount>): string {
  const entries = Object.entries(totals).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return entries.length
    ? entries.map(([token, amount]) => formatCurrency(amount, token)).join(" · ")
    : "—";
}

function toSpendByCategory(rows: CategorySpendBucket[]): SpendByCategoryRow[] {
  return rows.map((row) => ({
    category: row.category,
    total: Number(row.total) || 0,
    count: row.count,
    share: row.share,
  }));
}

function toSpendByOwner(rows: OwnerSpendBucket[]): SpendByOwner[] {
  return rows.map((row) => ({
    owner: row.owner,
    shortOwner:
      row.owner.length > 10
        ? `${row.owner.slice(0, 6)}...${row.owner.slice(-4)}`
        : row.owner,
    total: Number(row.total) || 0,
    count: row.count,
  }));
}

const SYNTHETIC_PROPOSAL: Proposal = {
  id: 1169,
  kind: "transfer",
  to: "GSYNTHETIC",
  amount: "100",
  rawAmount: "1000000000",
  token: "XLM",
  description: "Synthetic department payment",
  approvals: 2,
  threshold: 2,
  status: "executed",
  deadline: "2026-01-01",
  deadlineTs: 1767225600,
  createdAt: "2026-01-01",
  proposer: "GSYNTHETIC",
  userHasApproved: false,
  approverAddresses: [],
};

const SYNTHETIC_REVISIONS: DepartmentBudgetRevision[] = [
  {
    treasury: "synthetic-treasury",
    token: "XLM",
    effectiveAt: "2026-01-01",
    entries: [
      { department: "Engineering", amount: "1000" },
      { department: "Operations", amount: "500" },
    ],
  },
  {
    treasury: "synthetic-treasury",
    token: "XLM",
    effectiveAt: "2026-02-01",
    entries: [
      { department: "Engineering", amount: "1200" },
      { department: "People", amount: "300" },
    ],
  },
];

const SYNTHETIC_BUDGET_UTILIZATION = computeDepartmentBudgetUtilization([
  { treasury: "synthetic-treasury", token: "XLM", department: "Engineering", budget: "1200", actual: "450", committed: "200" },
  { treasury: "synthetic-treasury", token: "XLM", department: "People", budget: "300", actual: "0", committed: "75" },
]);

function DepartmentBudgetTools() {
  const [allocations, setAllocations] = useState<DepartmentAllocation[]>([]);
  const [centerA, setCenterA] = useState("Engineering");
  const [centerB, setCenterB] = useState("Operations");
  const [amountA, setAmountA] = useState("600000000");
  const [amountB, setAmountB] = useState("400000000");
  const [allocationError, setAllocationError] = useState<string | null>(null);
  const [reallocation, setReallocation] = useState<DepartmentBudgetRevision | null>(null);
  const [rolloverState, setRolloverState] = useState<{ revision: DepartmentBudgetRevision; records: DepartmentRollover[]; message: string } | null>(null);
  const [revisions] = useState(() =>
    SYNTHETIC_REVISIONS.reduce(
      (current, revision) => saveDepartmentBudgetRevision(current, revision),
      [] as DepartmentBudgetRevision[],
    ),
  );

  const uncategorized = useMemo(
    () => findUncategorizedDepartmentSpending([SYNTHETIC_PROPOSAL], allocations),
    [allocations],
  );
  const revisionDiff = useMemo(
    () => compareDepartmentBudgetRevisions(revisions[0], revisions[1]),
    [revisions],
  );

  const allocate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      setAllocations(
        allocateExecutedProposal("synthetic-treasury", SYNTHETIC_PROPOSAL, [
          { department: centerA, amount: amountA },
          { department: centerB, amount: amountB },
        ]),
      );
      setAllocationError(null);
    } catch (error) {
      setAllocationError(error instanceof Error ? error.message : "Could not allocate proposal");
    }
  };

  const previewReallocation = () => {
    try {
      setReallocation(reallocateDepartmentBudget(revisions[1], "Engineering", "People", "100", { Engineering: "0" }, { Engineering: "0" }));
      setAllocationError(null);
    } catch (error) {
      setAllocationError(error instanceof Error ? error.message : "Could not preview reallocation");
    }
  };

  const applyRollover = () => {
    const previous = rolloverState ?? { revision: revisions[1], records: [], message: "" };
    const result = carryForwardDepartmentAllowance(revisions[0], previous.revision, "Engineering", "450", "200", previous.records);
    setRolloverState({
      revision: result.revision,
      records: result.rollover ? [...previous.records, result.rollover] : previous.records,
      message: result.rollover ? `Carried ${result.rollover.amount} XLM into ${result.revision.effectiveAt}.` : "This period's rollover was already applied.",
    });
  };

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-6 mb-6" aria-labelledby="department-budgets-title">
      <h3 id="department-budgets-title" className="font-semibold text-sm sm:text-base">Department budgets</h3>
      <p className="mt-1 text-xs text-zinc-400">Synthetic fixture only. Planning records never change live treasury limits.</p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2" aria-label="Synthetic budget utilization">
        {SYNTHETIC_BUDGET_UTILIZATION.map((item) => (
          <div key={item.department} className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs">
            <h4 className="font-medium text-zinc-200">{item.department} · {item.token}</h4>
            <p className="mt-1 text-zinc-400">Allowance {item.budget} · Actual {item.actual} · Actual utilization: {Number.isFinite(item.actualPercent) ? `${item.actualPercent.toFixed(1)}%` : "Over budget (100%+)"}</p>
            <p className="text-zinc-400">Committed {item.committed} · Committed utilization: {Number.isFinite(item.committedPercent) ? `${item.committedPercent.toFixed(1)}%` : "Over budget (100%+)"} · Remaining {item.remaining}</p>
            <div className="mt-2 flex gap-1" aria-hidden="true">
              <div className="h-2 rounded bg-sky-500" style={{ width: `${Math.min(item.actualPercent, 100)}%` }} />
              <div className="h-2 rounded bg-amber-500" style={{ width: `${Math.min(item.committedPercent, 100)}%` }} />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
        <button type="button" onClick={previewReallocation} className="rounded bg-zinc-700 px-3 py-2 text-white">Preview reallocation: Engineering to People (100 XLM)</button>
        {reallocation && <span role="status">Preview preserves total: Engineering {reallocation.entries.find((entry) => entry.department === "Engineering")?.amount}, People {reallocation.entries.find((entry) => entry.department === "People")?.amount} XLM.</span>}
        <button type="button" onClick={applyRollover} className="rounded bg-zinc-700 px-3 py-2 text-white">Carry forward closed period #1170 (cap 200 XLM)</button>
        {rolloverState && <span role="status">{rolloverState.message}</span>}
      </div>

      <form onSubmit={allocate} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="text-xs text-zinc-300">
          Center A and base units
          <div className="mt-1 flex">
            <input aria-label="Center A" value={centerA} onChange={(event) => setCenterA(event.target.value)} className="w-1/2 rounded-l border border-zinc-700 bg-zinc-950 px-2 py-2" />
            <input aria-label="Center A base units" inputMode="numeric" value={amountA} onChange={(event) => setAmountA(event.target.value)} className="w-1/2 rounded-r border border-l-0 border-zinc-700 bg-zinc-950 px-2 py-2" />
          </div>
        </label>
        <label className="text-xs text-zinc-300">
          Center B and base units
          <div className="mt-1 flex">
            <input aria-label="Center B" value={centerB} onChange={(event) => setCenterB(event.target.value)} className="w-1/2 rounded-l border border-zinc-700 bg-zinc-950 px-2 py-2" />
            <input aria-label="Center B base units" inputMode="numeric" value={amountB} onChange={(event) => setAmountB(event.target.value)} className="w-1/2 rounded-r border border-l-0 border-zinc-700 bg-zinc-950 px-2 py-2" />
          </div>
        </label>
        <button type="submit" className="self-end rounded bg-emerald-700 px-3 py-2 text-xs text-white">Allocate proposal #1169</button>
      </form>
      {allocationError && <p role="alert" className="mt-2 text-xs text-red-400">{allocationError}</p>}

      <div className="mt-4 grid gap-4 sm:grid-cols-2 text-xs">
        <div>
          <h4 className="font-medium text-zinc-200">Uncategorized executed transfers</h4>
          {uncategorized.length === 0
            ? <p className="mt-1 text-zinc-400">No uncategorized transfers.</p>
            : uncategorized.map((proposal) => <p key={proposal.id} className="mt-1 text-amber-300">Proposal #{proposal.id}: {proposal.amount} {proposal.token}</p>)}
        </div>
        <div>
          <h4 className="font-medium text-zinc-200">Budget revision diff</h4>
          <p className="mt-1 text-zinc-400">{revisionDiff.from} to {revisionDiff.to}</p>
          {revisionDiff.additions.map((entry) => <p key={`add-${entry.department}`} className="text-emerald-300">+ {entry.department}: {entry.amount}</p>)}
          {revisionDiff.removals.map((entry) => <p key={`remove-${entry.department}`} className="text-red-300">- {entry.department}: {entry.amount}</p>)}
          {revisionDiff.changed.map((entry) => <p key={`change-${entry.department}`} className="text-amber-300">{entry.department}: {entry.fromAmount} → {entry.toAmount}</p>)}
        </div>
      </div>
    </section>
  );
}

/**
 * Convert raw TreasuryFlowBucket[] (per-token per-window rows from the API)
 * into chart-ready TreasuryFlowPoint[] for the legacy export helper.
 *
 * Buckets with the same period label are merged by summing outflows.
 * The running cumulative is computed in chronological order.
 */
export function toTreasuryFlowChart(
  rows: TreasuryFlowBucket[],
  granularity: AnalyticsGranularity = "month",
): TreasuryFlowPoint[] {
  const byPeriod = new Map<
    string,
    { inflow: number; outflow: number; sortKey: string }
  >();

  for (const row of rows) {
    const label = formatTimeSeriesLabel(row.timestamp, granularity);
    const existing = byPeriod.get(label);
    const inflow = Number(row.inflow) || 0;
    const outflow = Number(row.outflow) || 0;
    if (existing) {
      existing.inflow += inflow;
      existing.outflow += outflow;
    } else {
      byPeriod.set(label, { inflow, outflow, sortKey: row.timestamp });
    }
  }

  let cumulative = 0;
  return [...byPeriod.entries()]
    .sort(([, a], [, b]) => a.sortKey.localeCompare(b.sortKey))
    .map(([period, { inflow, outflow }]) => {
      cumulative += outflow;
      return { period, inflow, outflow, cumulative };
    });
}

export function AnalyticsPage() {
  const [filters, setFilters] = useState<AnalyticsFilters>(
    DEFAULT_ANALYTICS_FILTERS,
  );
  const [savedViews, setSavedViews] = useState<SavedView<AnalyticsFilters>[]>(() => getSavedViews<AnalyticsFilters>("analytics"));
  const query = useMemo(() => toQuery(filters), [filters]);
  const { data, loading, error, refresh } = useTreasuryAnalytics(query);

  const spendByCategory = useMemo(
    () => toSpendByCategory(data?.spendByCategory ?? []),
    [data?.spendByCategory],
  );
  const spendByOwner = useMemo(
    () => toSpendByOwner(data?.spendByOwner ?? []),
    [data?.spendByOwner],
  );
  // Flat TreasuryFlowPoint[] used by CSV export; TreasuryFlowChart consumes
  // raw data?.flow directly so it can re-bucket on granularity change.
  const treasuryFlow = useMemo(
    () => toTreasuryFlowChart(data?.flow ?? []),
    [data?.flow],
  );
  // Balance time-series from the hook (may be undefined when not requested yet)
  const balanceHistory = useMemo(() => {
    const ts = data?.balance?.timeSeries;
    if (!ts) return [];
    return ts.map((point) => ({
      timestamp: point.timestamp,
      ...Object.fromEntries(
        Object.entries(point.values).map(([k, v]) => [k.toLowerCase(), Number(v) || 0]),
      ),
    }));
  }, [data?.balance?.timeSeries]);

  const hasExportData = spendByCategory.length > 0 || treasuryFlow.length > 0;

  const handleExportSpendCsv = () =>
    downloadCsv(
      `${buildExportFilename("spend", filters)}.csv`,
      buildSpendCsv(spendByCategory),
    );
  const handleExportTreasuryCsv = () =>
    downloadCsv(
      `${buildExportFilename("treasury", filters)}.csv`,
      buildTreasuryCsv(treasuryFlow),
    );
  const handleDownloadStatement = () => {
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text("Accord Treasury Statement", 14, 20);
    doc.setFontSize(10);
    doc.text(
      `Total disbursed: ${formatTotals(data?.summary.totalDisbursed ?? {})}`,
      14,
      34,
    );
    doc.text(
      `Total inflows: ${formatTotals(data?.summary.totalInflows ?? {})}`,
      14,
      40,
    );
    doc.text(`Active proposals: ${data?.summary.activeProposals ?? 0}`, 14, 46);
    doc.save(`${buildExportFilename("statement", filters)}.pdf`);
  };
  const saveCurrentView = (name: string) => {
    const saved = saveView("analytics", name, filters);
    setSavedViews((current) => [...current.filter((view) => view.name !== saved.name), saved]);
  };
  const deleteSavedView = (id: string) => {
    removeSavedView("analytics", id);
    setSavedViews((current) => current.filter((view) => view.id !== id));
  };

  return (
    <>
      {/* ── Page header + export actions ─────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h2 className="font-semibold">Analytics</h2>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportSpendCsv}
            disabled={!hasExportData}
            aria-label="Export spend CSV for the current analytics filters"
            className="text-xs px-3 py-1 bg-zinc-800 text-zinc-200 hover:bg-zinc-700 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            Export Spend CSV
          </button>
          <button
            type="button"
            onClick={handleExportTreasuryCsv}
            disabled={!hasExportData}
            aria-label="Export treasury CSV for the current analytics filters"
            className="text-xs px-3 py-1 bg-zinc-800 text-zinc-200 hover:bg-zinc-700 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            Export Treasury CSV
          </button>
          <button
            type="button"
            onClick={handleDownloadStatement}
            disabled={!data}
            aria-label="Download PDF treasury statement for the current analytics filters"
            className="text-xs px-3 py-1 bg-emerald-700 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            Download Statement (PDF)
          </button>
        </div>
      </div>

      {/* ── Filters ───────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <label className="block text-xs text-zinc-400">
          From
          <input
            type="date"
            aria-label="Filter start date"
            value={filters.startDate}
            onChange={(event) =>
              setFilters((previous) => ({
                ...previous,
                startDate: event.target.value,
              }))
            }
            className="mt-1 w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </label>
        <label className="block text-xs text-zinc-400">
          To
          <input
            type="date"
            aria-label="Filter end date"
            value={filters.endDate}
            onChange={(event) =>
              setFilters((previous) => ({
                ...previous,
                endDate: event.target.value,
              }))
            }
            className="mt-1 w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </label>
        <label className="block text-xs text-zinc-400">
          Category
          <select
            aria-label="Filter by category"
            value={filters.category}
            onChange={(event) =>
              setFilters((previous) => ({
                ...previous,
                category: event.target.value as ProposalCategory | "all",
              }))
            }
            className="mt-1 w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            {CATEGORY_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs text-zinc-400">
          Owner
          <input
            type="text"
            aria-label="Filter by owner"
            value={filters.owner}
            onChange={(event) =>
              setFilters((previous) => ({
                ...previous,
                owner: event.target.value,
              }))
            }
            placeholder="Filter by proposer…"
            className="mt-1 w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-white text-sm placeholder-zinc-600 focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          />
        </label>
      </div>

      <div className="mb-6">
        <SavedViews
          label="Analytics"
          views={savedViews}
          onApply={setFilters}
          onSave={saveCurrentView}
          onRemove={deleteSavedView}
        />
      </div>

      {/* ── Summary stat cards ────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6" aria-live="polite">
        <StatCard
          label="Total Disbursed"
          value={loading ? "…" : formatTotals(data?.summary.totalDisbursed ?? {})}
          sub="from executed transfers"
        />
        <StatCard
          label="Total Inflows"
          value={loading ? "…" : formatTotals(data?.summary.totalInflows ?? {})}
          sub="into the treasury"
        />
        <StatCard
          label="Active Proposals"
          value={loading ? "…" : String(data?.summary.activeProposals ?? 0)}
          sub="pending or ready"
        />
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 mb-6">
        <h3 className="font-semibold text-sm mb-4">Spend by Category</h3>
        <AnalyticsSectionState
          loading={state.loading}
          error={state.error}
          empty={isEmpty}
          emptyMessage="No spend data matches the selected filters."
          onRetry={fetchData}
        >
          <div className="w-full h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={spendByCategory}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="rgba(113, 113, 122, 0.3)"
                />
                <XAxis
                  dataKey="category"
                  stroke="#71717a"
                  style={{ fontSize: "0.75rem" }}
                />
                <YAxis stroke="#71717a" style={{ fontSize: "0.75rem" }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#18181b",
                    border: "1px solid #3f3f46",
                    borderRadius: "0.5rem",
                  }}
                  labelStyle={{ color: "#e4e4e7" }}
                />
                <Bar dataKey="total" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </AnalyticsSectionState>
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 mb-6">
        <h3 className="font-semibold text-sm mb-4">
          Treasury Outflow Over Time
        </h3>
        <AnalyticsSectionState
          loading={state.loading}
          error={state.error}
          empty={isEmpty}
          emptyMessage="No treasury flow data matches the selected filters."
          onRetry={fetchData}
        >
          <div className="w-full h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={treasuryFlow}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="rgba(113, 113, 122, 0.3)"
                />
                <XAxis
                  dataKey="period"
                  stroke="#71717a"
                  style={{ fontSize: "0.75rem" }}
                />
                <YAxis stroke="#71717a" style={{ fontSize: "0.75rem" }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#18181b",
                    border: "1px solid #3f3f46",
                    borderRadius: "0.5rem",
                  }}
                  labelStyle={{ color: "#e4e4e7" }}
                />
                <Line
                  type="monotone"
                  dataKey="cumulative"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={{ fill: "#10b981", r: 4 }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </AnalyticsSectionState>
      </div>

      <DepartmentBudgetsSection proposals={state.proposals} />
      {/* ── Charts ────────────────────────────────────────────────── */}
      <SpendByCategoryChart
        data={spendByCategory}
        loading={loading}
        error={error}
        onRetry={refresh}
      />
      <SpendByOwnerChart
        data={spendByOwner}
        loading={loading}
        error={error}
        onRetry={refresh}
      />
      <TreasuryFlowChart
        data={data?.flow ?? []}
        loading={loading}
        error={error}
        onRetry={refresh}
      />
      <ProposalActivityChart
        loading={loading}
        error={error}
        onRetry={refresh}
      />
      <TreasuryBalanceChart
        data={balanceHistory}
        loading={loading}
        error={error}
        onRetry={refresh}
      />
      <DepartmentBudgetTools />
      <RestrictedFunds />
    </>
  );
}
