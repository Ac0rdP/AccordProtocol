// Restrictions are off-chain. All amounts are decimal strings in token units.
type RecordBase = { id: string; date: string; amount: string };
type Activity = RecordBase &
  (
    | { kind: "allocation"; source: string; depositId?: string }
    | { kind: "payment"; source: string; evidence: Record<string, string> }
    | {
        kind: "transfer in" | "transfer out";
        counterpart: string;
        reason: string;
      }
  );

export type Fund = {
  id: string;
  treasury: string;
  token: string;
  purpose: string;
  start: string;
  end?: string;
  conditions: string[];
  activity: Activity[];
};

export type DepositReference = {
  id: string;
  treasury: string;
  token: string;
  date: string;
  amount: string;
  source: string;
};

export type DepositSplit = { fundId: string; amount: string };

export type ExecutedProposalPayment = {
  proposalId: string;
  status: "executed";
  treasury: string;
  token: string;
  date: string;
  amount: string;
  source: string;
  evidence: Record<string, string>;
};

function day(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("Use a valid calendar date.");
  }
}

function units(value: string, allowZero = false) {
  if (typeof value !== "string" || !/^\d+(\.\d{1,7})?$/.test(value)) {
    throw new Error("Enter a token amount with up to seven decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole + fraction.padEnd(7, "0"));
  if (amount === 0n && !allowZero)
    throw new Error("Amount must be positive.");
  return amount;
}

export function displayUnits(value: bigint): string {
  if (value < 0n) return "-" + displayUnits(-value);
  const digits = value.toString().padStart(8, "0");
  return (digits.slice(0, -7) + "." + digits.slice(-7)).replace(/\.?0+$/, "");
}

function required(text: string) {
  if (typeof text !== "string" || !text.trim())
    throw new Error("A required field is blank.");
}

export function parseFunds(json: string): Fund[] {
  const funds: Fund[] = JSON.parse(json);
  if (!Array.isArray(funds) || !funds.length)
    throw new Error("Provide at least one fund.");
  const ids = new Set<string>();
  for (const fund of funds) {
    for (const field of [fund.id, fund.treasury, fund.token, fund.purpose])
      required(field);
    if (ids.has(fund.id)) throw new Error("Fund IDs must be unique.");
    ids.add(fund.id);
    day(fund.start);
    if (fund.end !== undefined) {
      day(fund.end);
      if (fund.end < fund.start) throw new Error("Fund ends before it starts.");
    }
    if (!Array.isArray(fund.conditions) || !Array.isArray(fund.activity)) {
      throw new Error("Provide conditions and activity arrays.");
    }
    fund.conditions = [
      ...new Set(fund.conditions.map((value) => value.trim()).filter(Boolean)),
    ];
    const records = new Set<string>();
    for (const record of fund.activity) {
      if (
        ("treasury" in record && record.treasury !== fund.treasury) ||
        ("token" in record && record.token !== fund.token)
      ) {
        throw new Error("Activity must match its fund treasury and token.");
      }
      required(record.id);
      if (records.has(record.id)) throw new Error("Duplicate activity ID.");
      records.add(record.id);
      day(record.date);
      units(record.amount);
      if (record.kind !== "allocation" && record.kind !== "payment") {
        throw new Error("Import only allocations and executed payments.");
      }
      required(record.source);
      if (new URL(record.source).protocol !== "https:")
        throw new Error("Use HTTPS source links.");
      if (
        record.kind === "payment" &&
        (!record.evidence ||
          typeof record.evidence !== "object" ||
          Array.isArray(record.evidence) ||
          Object.values(record.evidence).some((v) => typeof v !== "string"))
      ) {
        throw new Error(
          "Provide payment evidence as a map of descriptions to references.",
        );
      }
    }
  }
  return funds;
}

function active(fund: Fund, date: string) {
  return date >= fund.start && (!fund.end || date <= fund.end);
}

export function timeline(fund: Fund) {
  return [...fund.activity]
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
    })
    .map((record) => ({
      ...record,
      outsidePeriod: !active(fund, record.date),
      missing:
        record.kind === "payment"
          ? fund.conditions.filter(
              (key) =>
                !Object.hasOwn(record.evidence, key) ||
                !record.evidence[key].trim(),
            )
          : [],
    }));
}

export function allocateDeposit(
  funds: Fund[],
  deposit: DepositReference,
  splits: DepositSplit[],
): Fund[] {
  for (const field of [
    deposit.id,
    deposit.treasury,
    deposit.token,
    deposit.amount,
    deposit.source,
  ])
    required(field);
  day(deposit.date);
  const depositAmount = units(deposit.amount);
  if (new URL(deposit.source).protocol !== "https:")
    throw new Error("Use HTTPS source links.");
  if (!Array.isArray(splits) || splits.length === 0)
    throw new Error("Allocate the deposit to at least one fund.");

  const priorAllocations = funds.flatMap((fund) =>
    fund.activity.filter(
      (record) => record.kind === "allocation" && record.depositId === deposit.id,
    ),
  );
  const allocated = priorAllocations.reduce(
    (total, record) => total + units(record.amount),
    0n,
  );
  if (allocated > depositAmount)
    throw new Error("Existing allocations exceed the deposit amount.");
  const seenFunds = new Set<string>();
  const additions = new Map<string, Activity>();
  let newAmount = 0n;
  for (const split of splits) {
    const fund = funds.find((item) => item.id === split.fundId);
    if (!fund || fund.treasury !== deposit.treasury || fund.token !== deposit.token)
      throw new Error("Choose funds in the deposit's treasury and token.");
    if (seenFunds.has(fund.id))
      throw new Error("A deposit can only be split once per fund.");
    seenFunds.add(fund.id);
    const amount = units(split.amount);
    newAmount += amount;
    if (allocated + newAmount > depositAmount)
      throw new Error("Allocations cannot exceed the deposit amount.");
    const id = `deposit:${deposit.id}:${fund.id}`;
    if (fund.activity.some((record) => record.id === id))
      throw new Error("This deposit is already allocated to that fund.");
    additions.set(fund.id, {
      id,
      date: deposit.date,
      amount: split.amount,
      kind: "allocation",
      source: deposit.source,
      depositId: deposit.id,
    });
  }

  return funds.map((fund) => {
    const record = additions.get(fund.id);
    return record ? { ...fund, activity: [...fund.activity, record] } : fund;
  });
}

export function assignProposalSpending(
  fund: Fund,
  proposal: ExecutedProposalPayment,
): Fund {
  if (proposal.status !== "executed")
    throw new Error("Only executed proposals can be assigned.");
  if (proposal.treasury !== fund.treasury || proposal.token !== fund.token)
    throw new Error("Proposal must match the fund treasury and token.");
  required(proposal.proposalId);
  required(proposal.source);
  day(proposal.date);
  units(proposal.amount);
  if (new URL(proposal.source).protocol !== "https:")
    throw new Error("Use HTTPS source links.");
  if (
    !proposal.evidence ||
    typeof proposal.evidence !== "object" ||
    Array.isArray(proposal.evidence) ||
    Object.values(proposal.evidence).some((value) => typeof value !== "string")
  ) {
    throw new Error("Provide payment evidence as a map of descriptions to references.");
  }
  if (fund.activity.some((record) => record.id === proposal.proposalId))
    throw new Error("This proposal is already assigned to the fund.");
  return {
    ...fund,
    activity: [
      ...fund.activity,
      {
        id: proposal.proposalId,
        kind: "payment",
        date: proposal.date,
        amount: proposal.amount,
        source: proposal.source,
        evidence: proposal.evidence,
      },
    ],
  };
}

export type ObservedBalance = {
  treasury: string;
  token: string;
  amount: string;
};

export type UnrestrictedReserve = {
  treasury: string;
  token: string;
  observed: bigint | null;
  restricted: bigint;
  unrestricted: bigint | null;
  status: "available" | "negative" | "missing-balance";
};

export function calculateUnrestrictedReserves(
  funds: Fund[],
  balances: ObservedBalance[],
  asOf: string,
): UnrestrictedReserve[] {
  day(asOf);
  const scopes = new Map<string, { treasury: string; token: string }>();
  const observed = new Map<string, bigint>();
  for (const balance of balances) {
    required(balance.treasury);
    required(balance.token);
    const key = JSON.stringify([balance.treasury, balance.token]);
    if (observed.has(key))
      throw new Error("Provide only one observed balance per treasury and token.");
    observed.set(key, units(balance.amount, true));
    scopes.set(key, { treasury: balance.treasury, token: balance.token });
  }
  const restricted = new Map<string, bigint>();
  for (const fund of funds) {
    const key = JSON.stringify([fund.treasury, fund.token]);
    scopes.set(key, { treasury: fund.treasury, token: fund.token });
    const outstanding = statement(fund, "0001-01-01", asOf).closing;
    restricted.set(key, (restricted.get(key) ?? 0n) + outstanding);
  }
  return [...scopes.entries()].map(([key, scope]) => {
    const observedAmount = observed.get(key) ?? null;
    const restrictedAmount = restricted.get(key) ?? 0n;
    const unrestricted =
      observedAmount === null ? null : observedAmount - restrictedAmount;
    return {
      ...scope,
      observed: observedAmount,
      restricted: restrictedAmount,
      unrestricted,
      status:
        unrestricted === null
          ? "missing-balance"
          : unrestricted < 0n
            ? "negative"
            : "available",
    };
  });
}

export type ExpiringFund = { fund: Fund; remainingDays: number };

export function listExpiringFunds(funds: Fund[], asOf: string): {
  expiring: ExpiringFund[];
  openEnded: Fund[];
} {
  day(asOf);
  const asOfTime = Date.parse(`${asOf}T00:00:00.000Z`);
  const expiring: ExpiringFund[] = [];
  const openEnded: Fund[] = [];
  for (const fund of funds) {
    if (fund.end === undefined) {
      openEnded.push(fund);
      continue;
    }
    day(fund.end);
    expiring.push({
      fund,
      remainingDays: Math.floor(
        (Date.parse(`${fund.end}T00:00:00.000Z`) - asOfTime) / 86_400_000,
      ),
    });
  }
  expiring.sort(
    (left, right) =>
      left.remainingDays - right.remainingDays ||
      left.fund.id.localeCompare(right.fund.id),
  );
  openEnded.sort((left, right) => left.id.localeCompare(right.id));
  return { expiring, openEnded };
}

export function statement(fund: Fund, start: string, end: string) {
  day(start);
  day(end);
  if (end < start) throw new Error("End date must be on or after start date.");
  let opening = 0n,
    additions = 0n,
    spending = 0n,
    transferredIn = 0n,
    transferredOut = 0n;
  for (const record of fund.activity) {
    if (record.date > end) continue;
    const amount = units(record.amount);
    if (record.date < start) {
      opening +=
        record.kind === "allocation" || record.kind === "transfer in"
          ? amount
          : -amount;
    } else if (record.kind === "allocation") additions += amount;
    else if (record.kind === "payment") spending += amount;
    else if (record.kind === "transfer in") transferredIn += amount;
    else transferredOut += amount;
  }
  const closing =
    opening + additions - spending + transferredIn - transferredOut;
  return {
    opening,
    additions,
    spending,
    transferredIn,
    transferredOut,
    closing,
  };
}

export function sponsorCsv(fund: Fund, start: string, end: string) {
  const amounts = statement(fund, start, end);
  const fields = [fund.treasury, fund.token, fund.id, fund.purpose].map(
    (value) =>
      '"' + value.replace(/^(?=\s*[=+@-])/, "'").replaceAll('"', '""') + '"',
  );
  return [
    "Treasury,Token,Fund,Purpose,Start,End,Opening allocation,Additions,Spending,Transfers in,Transfers out,Closing balance",
    [...fields, start, end, ...Object.values(amounts).map(displayUnits)].join(
      ",",
    ),
  ].join("\r\n");
}

export function previewTransfer(
  from: Fund,
  to: Fund,
  amount: string,
  date: string,
  reason: string,
): [Fund, Fund] {
  day(date);
  if (!reason.trim()) throw new Error("Provide a transfer reason.");
  if (
    from.id === to.id ||
    from.treasury !== to.treasury ||
    from.token !== to.token
  ) {
    throw new Error("Choose another fund in the same treasury and token.");
  }
  if (!active(from, date) || !active(to, date))
    throw new Error("Both funds must be active.");
  const debit = units(amount);
  let available = statement(from, date, date).closing;
  if (available < debit) throw new Error("Insufficient available allocation.");
  const future = new Map<string, bigint>();
  for (const row of timeline(from)) {
    if (row.date <= date) continue;
    const sign =
      row.kind === "allocation" || row.kind === "transfer in" ? 1n : -1n;
    future.set(
      row.date,
      (future.get(row.date) ?? 0n) + sign * units(row.amount),
    );
  }
  for (const change of future.values()) {
    available += change;
    if (available < debit)
      throw new Error("Insufficient available allocation.");
  }
  const id = crypto.randomUUID();
  const entry = { id, date, amount, reason: reason.trim() };
  const outgoing: Activity = {
    ...entry,
    kind: "transfer out",
    counterpart: to.id,
  };
  const incoming: Activity = {
    ...entry,
    kind: "transfer in",
    counterpart: from.id,
  };
  return [
    { ...from, activity: [...from.activity, outgoing] },
    { ...to, activity: [...to.activity, incoming] },
  ];
}

export type ReplayConflict = { id: string; reason: string };
export type ReplayResult = {
  fund: Fund;
  applied: string[];
  /** Records already present with identical content. Importing them again changes nothing. */
  ignored: string[];
  /** Records reusing an existing ID with different content, or outside the fund scope. */
  conflicts: ReplayConflict[];
  balance: bigint;
};

function fingerprint(record: Activity) {
  return JSON.stringify(record, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/**
 * Replays allocation, payment and transfer records onto one fund by stable ID.
 * Repeated imports are ignored; a reused ID with different content is reported
 * and left out. Records for another treasury or token are rejected.
 */
export function replayActivity(fund: Fund, records: Activity[]): ReplayResult {
  const known = new Map(fund.activity.map((record) => [record.id, fingerprint(record)]));
  const activity = [...fund.activity];
  const applied: string[] = [];
  const ignored: string[] = [];
  const conflicts: ReplayConflict[] = [];
  for (const record of records) {
    const scoped = record as Activity & { treasury?: string; token?: string };
    try {
      required(record.id);
      day(record.date);
      units(record.amount);
    } catch (error) {
      conflicts.push({ id: String(record.id), reason: (error as Error).message });
      continue;
    }
    if (
      (scoped.treasury !== undefined && scoped.treasury !== fund.treasury) ||
      (scoped.token !== undefined && scoped.token !== fund.token)
    ) {
      conflicts.push({ id: record.id, reason: "Record belongs to another treasury or token." });
      continue;
    }
    const print = fingerprint(record);
    const existing = known.get(record.id);
    if (existing === undefined) {
      known.set(record.id, print);
      activity.push(record);
      applied.push(record.id);
    } else if (existing === print) ignored.push(record.id);
    else conflicts.push({ id: record.id, reason: "ID already used by a different record." });
  }
  const rebuilt = { ...fund, activity };
  const end = activity.reduce((latest, record) => (record.date > latest ? record.date : latest), fund.start);
  return { fund: rebuilt, applied, ignored, conflicts, balance: statement(rebuilt, "0001-01-01", end).closing };
}
