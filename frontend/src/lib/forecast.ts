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
  scheduleId: string,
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
