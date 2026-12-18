// Restrictions are off-chain. All amounts are decimal strings in token units.
type RecordBase = { id: string; date: string; amount: string };
type Activity = RecordBase &
  (
    | { kind: "allocation"; source: string }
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

function day(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("Use a valid calendar date.");
  }
}

function units(value: string) {
  if (typeof value !== "string" || !/^\d+(\.\d{1,7})?$/.test(value)) {
    throw new Error("Enter a token amount with up to seven decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole + fraction.padEnd(7, "0"));
  if (amount <= 0n) throw new Error("Amount must be positive.");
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
