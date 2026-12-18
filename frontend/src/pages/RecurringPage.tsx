import { useEffect, useState, useMemo, type FormEvent } from "react";
import type { RecurringSchedule, RecurringScheduleStatus } from "../types/accord";
import { EmptyState } from "../components/EmptyState";
import { LoadingState } from "../components/LoadingState";
import { RecurringPaymentCard } from "../components/RecurringPaymentCard";
import { RecurringForecastChart } from "../components/RecurringForecastChart";
import { RecurringCalendar } from "../components/RecurringCalendar";
import { PageState } from "../components/PageState";
import {
  buildForecastAssumptionSheet,
  exportProjectedShortfallsCsv,
  freezeForecastProjection,
  measureForecastAccuracy,
  stressDelayedDeposits,
  type ForecastAccuracyRow,
  type ForecastDeposit,
  type ForecastOutflowObservation,
} from "../lib/forecast";
import {
  getRecurringPaymentsPaged,
  getTotalRecurringPayments,
} from "../lib/contract";

type StatusFilter = "all" | RecurringScheduleStatus;

const TABS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "paused", label: "Paused" },
  { key: "completed", label: "Completed" },
  { key: "cancelled", label: "Cancelled" },
];

const PAGE_SIZE = 20;
const TIMELINE_HORIZON_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

type TimelineEntry = {
  date: Date;
  dateLabel: string;
  scheduleId: number;
  amount: string;
  token?: string;
  recipient: string;
};

function buildTimeline(schedules: RecurringSchedule[]): TimelineEntry[] {
  const now = Date.now();
  const horizon = now + TIMELINE_HORIZON_MS;
  const entries: TimelineEntry[] = [];

  for (const s of schedules) {
    if (s.status !== "active") continue;
    if (s.nextDisbursementTs === undefined || s.interval === undefined) continue;

    let ts = s.nextDisbursementTs;
    while (ts <= horizon) {
      if (ts >= now) {
        const d = new Date(ts);
        entries.push({
          date: d,
          dateLabel: d.toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          }),
          scheduleId: s.id,
          amount: s.amount,
          token: s.token,
          recipient: s.recipient,
        });
      }
      ts += s.interval * 1000;
    }
  }

  entries.sort((a, b) => a.date.getTime() - b.date.getTime());
  return entries;
}

function DisbursementTimeline({ schedules }: { schedules: RecurringSchedule[] }) {
  const entries = useMemo(() => buildTimeline(schedules), [schedules]);

  if (entries.length === 0) return null;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 mb-4">
      <h3 className="text-sm font-semibold text-zinc-300 mb-3">Upcoming Disbursements</h3>
      <div className="relative">
        <div className="absolute left-3 top-0 bottom-0 w-px bg-zinc-800" />
        <div className="space-y-3">
          {entries.slice(0, 20).map((entry, i) => (
            <div key={`${entry.scheduleId}-${i}`} className="flex items-start gap-3 pl-1">
              <div className="relative z-10 mt-1.5">
                <div className="h-2 w-2 rounded-full bg-emerald-500" />
              </div>
              <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs text-zinc-400">{entry.dateLabel}</span>
                  <span className="text-xs text-zinc-400 mx-1.5">·</span>
                  <span className="text-xs text-zinc-400">Schedule #{entry.scheduleId}</span>
                </div>
                <div className="text-xs text-zinc-300 shrink-0">
                  {entry.amount} {entry.token ?? ""}
                </div>
              </div>
            </div>
          ))}
        </div>
        {entries.length > 20 && (
          <p className="text-xs text-zinc-400 mt-2 pl-6">
            + {entries.length - 20} more upcoming disbursements
          </p>
        )}
      </div>
    </div>
  );
}

function ForecastScenarioTools({ schedules }: { schedules: RecurringSchedule[] }) {
  const [startDate] = useState(() => new Date());
  const [openingBalances, setOpeningBalances] = useState<Record<string, string>>({ XLM: "10000" });
  const [minimumReserves, setMinimumReserves] = useState<Record<string, string>>({ XLM: "0" });
  const [deposits, setDeposits] = useState<ForecastDeposit[]>([]);
  const [depositDate, setDepositDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [depositToken, setDepositToken] = useState("XLM");
  const [depositAmount, setDepositAmount] = useState("");
  const [depositStatus, setDepositStatus] = useState<ForecastDeposit["status"]>("expected");
  const [delayDays, setDelayDays] = useState(0);
  const [frozenForecast, setFrozenForecast] = useState<ReturnType<typeof freezeForecastProjection> | null>(null);
  const [observations, setObservations] = useState<ForecastOutflowObservation[]>([]);
  const [actualDate, setActualDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [actualToken, setActualToken] = useState("XLM");
  const [actualAmount, setActualAmount] = useState("");
  const [completedThrough, setCompletedThrough] = useState(() => new Date().toISOString().slice(0, 10));
  const [message, setMessage] = useState<string | null>(null);

  const tokens = useMemo(
    () => [...new Set(["XLM", ...schedules.map((schedule) => schedule.token ?? "XLM"), ...deposits.map((deposit) => deposit.token)])].sort(),
    [schedules, deposits],
  );

  const projectionOptions = useMemo(() => ({
    startDate,
    months: 6,
    openingBalances: Object.fromEntries(
      tokens
        .filter((token) => openingBalances[token]?.trim())
        .map((token) => [token, openingBalances[token]]),
    ),
    minimumReserves: Object.fromEntries(
      tokens
        .filter((token) => minimumReserves[token]?.trim())
        .map((token) => [token, minimumReserves[token]]),
    ),
    deposits,
  }), [startDate, tokens, openingBalances, minimumReserves, deposits]);

  const scenario = useMemo(() => {
    try {
      return {
        result: stressDelayedDeposits(schedules, projectionOptions, delayDays),
        error: null,
      };
    } catch (error) {
      return {
        result: null,
        error: error instanceof Error ? error.message : "Could not calculate the forecast scenario.",
      };
    }
  }, [schedules, projectionOptions, delayDays]);

  const assumptionSheet = useMemo(
    () => buildForecastAssumptionSheet(schedules, projectionOptions),
    [schedules, projectionOptions],
  );

  const accuracy = useMemo((): { rows: ForecastAccuracyRow[]; error: string | null } => {
    if (!frozenForecast) return { rows: [], error: null };
    try {
      return {
        rows: measureForecastAccuracy(frozenForecast, observations, completedThrough),
        error: null,
      };
    } catch (error) {
      return {
        rows: [],
        error: error instanceof Error ? error.message : "Could not compare forecast observations.",
      };
    }
  }, [frozenForecast, observations, completedThrough]);

  const addDeposit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!depositToken.trim() || !depositAmount.trim()) {
      setMessage("Enter a token and amount for the scenario deposit.");
      return;
    }
    setDeposits((current) => [
      ...current,
      { date: depositDate, token: depositToken.trim(), amount: depositAmount.trim(), status: depositStatus },
    ]);
    setDepositAmount("");
    setMessage(null);
  };

  const downloadShortfalls = () => {
    if (!scenario.result) return;
    const csv = exportProjectedShortfallsCsv(scenario.result.delayed.shortfalls);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "projected-shortfalls.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const addActualObservation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!actualToken.trim() || !actualAmount.trim()) {
      setMessage("Enter an asset and amount; use 0 to record a genuine zero-spend observation.");
      return;
    }
    setObservations((current) => [
      ...current,
      { date: actualDate, token: actualToken.trim(), amount: actualAmount.trim() },
    ]);
    setActualAmount("");
    setMessage(null);
  };

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-6 mb-6" aria-labelledby="forecast-scenario-title">
      <div className="mb-4">
        <h3 id="forecast-scenario-title" className="font-semibold text-sm sm:text-base text-zinc-100">
          Forecast scenarios
        </h3>
        <p className="text-xs text-zinc-400 mt-1">
          Local scenario inputs only. They do not change treasury balances or recurring schedules.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 mb-4">
        {tokens.map((token) => (
          <div key={token} className="grid grid-cols-2 gap-3">
            <label className="text-xs text-zinc-300">
              Scenario {token} starting balance
              <input
                aria-label={`Scenario ${token} starting balance`}
                className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                inputMode="decimal"
                value={openingBalances[token] ?? ""}
                placeholder="Unavailable"
                onChange={(event) =>
                  setOpeningBalances((current) => ({ ...current, [token]: event.target.value }))
                }
              />
            </label>
            <label className="text-xs text-zinc-300">
              Scenario {token} minimum reserve
              <input
                aria-label={`Scenario ${token} minimum reserve`}
                className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                inputMode="decimal"
                value={minimumReserves[token] ?? ""}
                placeholder="No reserve"
                onChange={(event) =>
                  setMinimumReserves((current) => ({ ...current, [token]: event.target.value }))
                }
              />
            </label>
          </div>
        ))}
      </div>

      <div className="mb-4 rounded border border-zinc-800 bg-zinc-950 p-3 text-xs" aria-label="Forecast assumption sheet">
        <h4 className="font-medium text-zinc-200">Forecast assumption sheet</h4>
        <p className="mt-1 text-zinc-400">
          Date range: {assumptionSheet.startDate} to {assumptionSheet.endDate}
        </p>
        <p className="mt-1 text-zinc-400">
          Starting balances: {assumptionSheet.startingBalances.map((balance) =>
            `${balance.token}=${balance.amount ?? "Unavailable"}`,
          ).join(", ") || "None"}
        </p>
        <p className="mt-1 text-zinc-400">
          Included schedules: {assumptionSheet.includedSchedules.map((schedule) =>
            `#${schedule.id} ${schedule.amount} ${schedule.token}`,
          ).join(", ") || "None"}
        </p>
        {assumptionSheet.unavailableInputs.map((input) => (
          <p key={input} role="alert" className="mt-1 text-amber-300">{input}</p>
        ))}
      </div>

      <form onSubmit={addDeposit} className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] mb-3">
        <label className="text-xs text-zinc-300">
          Inflow date
          <input
            aria-label="Inflow date"
            type="date"
            className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            value={depositDate}
            onChange={(event) => setDepositDate(event.target.value)}
          />
        </label>
        <label className="text-xs text-zinc-300">
          Inflow asset and amount
          <div className="mt-1 flex">
            <input
              aria-label="Inflow asset"
              className="w-20 rounded-l border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
              value={depositToken}
              onChange={(event) => setDepositToken(event.target.value)}
            />
            <input
              aria-label="Inflow amount"
              inputMode="decimal"
              className="min-w-0 flex-1 rounded-r border border-l-0 border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
              value={depositAmount}
              onChange={(event) => setDepositAmount(event.target.value)}
            />
          </div>
        </label>
        <label className="text-xs text-zinc-300">
          Inflow status
          <select
            aria-label="Inflow status"
            className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            value={depositStatus}
            onChange={(event) => setDepositStatus(event.target.value as ForecastDeposit["status"])}
          >
            <option value="expected">Expected</option>
            <option value="confirmed">Confirmed</option>
          </select>
        </label>
        <button type="submit" className="self-end rounded bg-zinc-800 px-3 py-2 text-xs text-zinc-100 hover:bg-zinc-700">
          Add inflow
        </button>
      </form>

      {deposits.length > 0 && (
        <ul className="mb-4 space-y-1 text-xs text-zinc-400" aria-label="Scenario inflows">
          {deposits.map((deposit, index) => (
            <li key={`${deposit.date}-${deposit.token}-${index}`}>
              {deposit.date}: {deposit.amount} {deposit.token} ({deposit.status})
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-end gap-3 mb-4">
        <label className="text-xs text-zinc-300">
          Delay inflows (days)
          <input
            aria-label="Delay inflows (days)"
            type="number"
            min="0"
            step="1"
            className="mt-1 block w-28 rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            value={delayDays}
            onChange={(event) => setDelayDays(Number(event.target.value))}
          />
        </label>
        <button
          type="button"
          onClick={downloadShortfalls}
          disabled={!scenario.result}
          className="rounded bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
        >
          Export delayed-plan shortfalls CSV
        </button>
        <button
          type="button"
          onClick={() => {
            try {
              setFrozenForecast(freezeForecastProjection(schedules, startDate, 6));
              setMessage("Forecast snapshot frozen for accuracy comparison.");
            } catch (error) {
              setMessage(error instanceof Error ? error.message : "Could not freeze the forecast.");
            }
          }}
          className="rounded bg-zinc-800 px-3 py-2 text-xs text-zinc-100 hover:bg-zinc-700"
        >
          Freeze forecast
        </button>
      </div>

      {scenario.error && <p role="alert" className="mb-3 text-xs text-red-400">{scenario.error}</p>}
      {message && <p role="status" className="mb-3 text-xs text-zinc-300">{message}</p>}
      {scenario.result && (
        <div className="grid gap-4 sm:grid-cols-2 text-xs">
          <div>
            <h4 className="font-medium text-zinc-200">Delayed inflow scenario</h4>
            <p className="mt-1 text-zinc-400">
              {scenario.result.delayed.shortfalls.length} projected shortfall date(s);{" "}
              {scenario.result.delayed.reserveBreaches.length} reserve breach date(s).
            </p>
            {scenario.result.delayedDepositsOutsideHorizon.length > 0 && (
              <p className="mt-1 text-amber-300">
                {scenario.result.delayedDepositsOutsideHorizon.length} delayed inflow(s) fall beyond the forecast horizon.
              </p>
            )}
            {scenario.result.delayed.shortfalls.map((shortfall) => (
              <p key={`${shortfall.date}-${shortfall.token}`} className="mt-1 text-red-300">
                {shortfall.date}: {shortfall.amount} {shortfall.token} short
              </p>
            ))}
          </div>
          <div>
            <h4 className="font-medium text-zinc-200">Original plan comparison</h4>
            <p className="mt-1 text-zinc-400">
              {scenario.result.original.shortfalls.length} projected shortfall date(s);{" "}
              {scenario.result.original.reserveBreaches.length} reserve breach date(s).
            </p>
          </div>
        </div>
      )}

      {frozenForecast && (
        <div className="mt-5 border-t border-zinc-800 pt-4">
          <h4 className="font-medium text-sm text-zinc-200">Frozen forecast accuracy</h4>
          <form onSubmit={addActualObservation} className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <label className="text-xs text-zinc-300">
              Completed through
              <input
                aria-label="Completed through"
                type="date"
                className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                value={completedThrough}
                onChange={(event) => setCompletedThrough(event.target.value)}
              />
            </label>
            <label className="text-xs text-zinc-300">
              Actual outflow date
              <input
                aria-label="Actual outflow date"
                type="date"
                className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                value={actualDate}
                onChange={(event) => setActualDate(event.target.value)}
              />
            </label>
            <label className="text-xs text-zinc-300">
              Actual asset and amount
              <div className="mt-1 flex">
                <input
                  aria-label="Actual asset"
                  className="w-20 rounded-l border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
                  value={actualToken}
                  onChange={(event) => setActualToken(event.target.value)}
                />
                <input
                  aria-label="Actual outflow amount"
                  inputMode="decimal"
                  className="min-w-0 flex-1 rounded-r border border-l-0 border-zinc-700 bg-zinc-950 px-2 py-2 text-sm"
                  value={actualAmount}
                  onChange={(event) => setActualAmount(event.target.value)}
                />
              </div>
            </label>
            <button type="submit" className="self-end rounded bg-zinc-800 px-3 py-2 text-xs text-zinc-100 hover:bg-zinc-700">
              Record actual
            </button>
          </form>
          {accuracy.error && <p role="alert" className="mt-2 text-xs text-red-400">{accuracy.error}</p>}
          {accuracy.rows.map((row) => (
            <p key={`${row.date}-${row.token}`} className="mt-2 text-xs text-zinc-400">
              {row.date} {row.token}: forecast {row.expected},{" "}
              {row.status === "missing" ? "observation missing" : `actual ${row.actual}, error ${row.absoluteError}`}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

export function RecurringPage({
  walletAddress,
  loading: forcedLoading = false,
  error = null,
  onRetry,
}: {
  walletAddress?: string | null;
  /** Forces the loading state (used by the page-state matrix tests). */
  loading?: boolean;
  /** Forces the error state (used by the page-state matrix tests). */
  error?: string | null;
  onRetry?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<StatusFilter>("all");
  const [schedules, setSchedules] = useState<RecurringSchedule[]>([]);
  const [offset, setOffset] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    (async () => {
      try {
        const total = await getTotalRecurringPayments();
        if (cancelled) return;
        setTotalCount(total);

        if (total > 0) {
          const initial = await getRecurringPaymentsPaged(0, Math.min(total, PAGE_SIZE));
          if (!cancelled) {
            setSchedules(initial);
            setOffset(initial.length);
          }
        }
      } catch {
        if (!cancelled) setLoadError("Could not load recurring schedules.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, []);

  const hasMore = offset < totalCount;

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const next = await getRecurringPaymentsPaged(offset, PAGE_SIZE);
      setSchedules((prev) => [...prev, ...next]);
      setOffset((prev) => prev + next.length);
    } catch {
      // noop
    } finally {
      setLoadingMore(false);
    }
  };

  const filtered = activeTab === "all"
    ? schedules
    : schedules.filter((s) => s.status === activeTab);

  const activeSchedules = schedules.filter((s) => s.status === "active");

  if (forcedLoading) {
    return <PageState status="loading" title="Loading recurring schedules…" />;
  }

  if (error) {
    return (
      <PageState
        status="error"
        title="Could not load recurring schedules"
        description={error}
        onRetry={onRetry}
      />
    );
  }

  return (
    <>
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-semibold">Recurring Schedules</h2>
        <div className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 p-1 rounded-lg">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              aria-label={`Filter by ${tab.label} status`}
              aria-pressed={activeTab === tab.key}
              className={`text-xs px-3 py-1 rounded-md capitalize transition-colors focus:ring-2 focus:ring-zinc-400 focus:outline-none ${
                activeTab === tab.key
                  ? "bg-zinc-700 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <RecurringForecastChart schedules={schedules} loading={loading} />

      <ForecastScenarioTools schedules={activeSchedules} />

      <RecurringCalendar schedules={schedules} loading={loading} error={loadError} />

      {!loading && activeSchedules.length > 0 && (
        <DisbursementTimeline schedules={activeSchedules} />
      )}

      <div className="space-y-3">
        {loading ? (
          <LoadingState message="Loading schedules…" variant="section" />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No schedules found"
            description={
              activeTab === "all"
                ? "No recurring schedules have been created yet."
                : `No ${activeTab} schedules found.`
            }
          />
        ) : (
          filtered.map((schedule) => (
            <RecurringPaymentCard
              key={schedule.id}
              schedule={schedule}
              walletAddress={walletAddress}
            />
          ))
        )}
      </div>

      {hasMore && (
        <div className="flex justify-center mt-6">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            aria-label="Load more schedules"
            className="w-full py-3 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl text-sm font-medium text-zinc-300 hover:text-white transition-all flex items-center justify-center gap-2 focus:ring-2 focus:ring-zinc-400 focus:outline-none"
          >
            {loadingMore ? (
              <>
                <svg className="animate-spin h-4 w-4 text-zinc-400" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                <span>Loading schedules...</span>
              </>
            ) : (
              "Load More"
            )}
          </button>
        </div>
      )}
    </>
  );
}
