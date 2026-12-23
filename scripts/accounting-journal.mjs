#!/usr/bin/env node

// Local accounting journal for treasury movements. Amounts are exact decimals
// (7 places, like Stellar stroops) held as BigInt, never floats. Every posting
// keeps its source treasury and asset, and corrections are new linked postings
// so the original is never edited.

import { createHash } from "node:crypto";

const DECIMALS = 7;
const UNIT = 10n ** BigInt(DECIMALS);
const AMOUNT = /^-?\d+(\.\d{1,7})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function fail(message) {
  throw new Error(message);
}

export function parseAmount(text) {
  const value = String(text).trim();
  if (!AMOUNT.test(value)) fail(`invalid amount: ${text}`);
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = value.replace("-", "").split(".");
  const units = BigInt(whole) * UNIT + BigInt(fraction.padEnd(DECIMALS, "0"));
  return negative ? -units : units;
}

export function formatAmount(units) {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const fraction = String(abs % UNIT).padStart(DECIMALS, "0");
  return `${negative ? "-" : ""}${abs / UNIT}.${fraction}`;
}

export function periodOf(date) {
  return date.slice(0, 7);
}

function requireText(value, name) {
  if (typeof value !== "string" || value.trim() === "") fail(`${name} is required`);
  return value.trim();
}

function requireDate(value) {
  const date = requireText(value, "date");
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!DATE.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    fail(`invalid date: ${date}`);
  }
  return date;
}

export function createJournal() {
  return { postings: [], reversals: {}, openingBatches: [], closedPeriods: {} };
}

function record(journal, input) {
  const id = requireText(input.id, "id");
  const date = requireDate(input.date);
  if (journal.closedPeriods[periodOf(date)]) fail(`period ${periodOf(date)} is closed`);
  if (journal.postings.some((posting) => posting.id === id)) fail(`duplicate posting id: ${id}`);
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail("a posting needs at least one line");
  const posting = {
    id,
    treasury: requireText(input.treasury, "treasury"),
    asset: requireText(input.asset, "asset"),
    date,
    memo: input.memo ?? "",
    lines: input.lines.map((line) =>
      Object.freeze({
        account: requireText(line.account, "account"),
        category: line.category ?? "",
        amount: formatAmount(parseAmount(line.amount)),
      }),
    ),
  };
  if (input.reverses) {
    posting.reverses = input.reverses;
    posting.reason = input.reason;
  }
  Object.freeze(posting.lines);
  Object.freeze(posting);
  journal.postings.push(posting);
  return posting;
}

export function addPosting(journal, input) {
  return record(journal, input);
}

// Reverse a posting with a new linked entry. The original stays as it was and
// can only be reversed once.
export function reversePosting(journal, id, { reason, reversalId, date } = {}) {
  const original = journal.postings.find((posting) => posting.id === id);
  if (!original) fail(`unknown posting: ${id}`);
  const why = requireText(reason, "reason");
  if (original.reverses) fail(`posting ${id} is itself a reversal`);
  if (journal.reversals[id]) fail(`posting ${id} is already reversed by ${journal.reversals[id]}`);
  const reversal = record(journal, {
    id: reversalId ?? `${id}-rev`,
    treasury: original.treasury,
    asset: original.asset,
    date: date ?? original.date,
    memo: `Reversal of ${id}`,
    lines: original.lines.map((line) => ({
      account: line.account,
      category: line.category,
      amount: formatAmount(-parseAmount(line.amount)),
    })),
    reverses: id,
    reason: why,
  });
  journal.reversals[id] = reversal.id;
  return reversal;
}

// Import a dated batch of opening balances. Balances are signed (debits
// positive, credits negative) and every asset has to net to zero, otherwise the
// whole batch is rejected. A batch id can only be applied once.
export function importOpeningBalances(journal, batch) {
  const batchId = requireText(batch?.batchId, "batchId");
  const date = requireDate(batch.date);
  const treasury = requireText(batch.treasury, "treasury");
  if (journal.openingBatches.includes(batchId)) fail(`opening batch already applied: ${batchId}`);
  if (!Array.isArray(batch.balances) || batch.balances.length === 0) fail("balances are required");

  const byAsset = new Map();
  for (const balance of batch.balances) {
    const asset = requireText(balance.asset, "asset");
    const lines = byAsset.get(asset) ?? { total: 0n, lines: [] };
    lines.total += parseAmount(balance.amount);
    lines.lines.push({
      account: balance.account,
      category: "opening-balance",
      amount: balance.amount,
    });
    byAsset.set(asset, lines);
  }
  for (const [asset, { total }] of byAsset) {
    if (total !== 0n) fail(`unbalanced opening balances for ${asset}: ${formatAmount(total)}`);
  }

  // Check ids first so a clash cannot leave half a batch behind.
  const inputs = [...byAsset].map(([asset, { lines }]) => ({
    id: `opening-${batchId}-${asset}`,
    treasury,
    asset,
    date,
    memo: `Opening balances ${batchId}`,
    lines,
  }));
  for (const input of inputs) {
    if (journal.postings.some((posting) => posting.id === input.id)) fail(`duplicate posting id: ${input.id}`);
  }
  const postings = inputs.map((input) => record(journal, input));
  journal.openingBatches.push(batchId);
  return postings;
}

// Checksum over everything posted in a period, independent of insert order.
export function periodChecksum(journal, period) {
  const rows = journal.postings
    .filter((posting) => periodOf(posting.date) === period)
    .map((posting) => ({
      id: posting.id,
      treasury: posting.treasury,
      asset: posting.asset,
      date: posting.date,
      reverses: posting.reverses ?? null,
      lines: posting.lines.map((line) => [line.account, line.category, line.amount]),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

// Freeze a period. New postings dated inside it are rejected from then on, so
// a fix has to be a linked reversal dated in an open period.
export function closePeriod(journal, period, { closedAt } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) fail(`invalid period: ${period}`);
  if (journal.closedPeriods[period]) fail(`period ${period} is already closed`);
  const postingIds = journal.postings.filter((posting) => periodOf(posting.date) === period).map((posting) => posting.id);
  const closed = { checksum: periodChecksum(journal, period), postingIds, closedAt: closedAt ?? null };
  journal.closedPeriods[period] = closed;
  return closed;
}

// A closed period is intact while its posting set still matches the checksum.
export function verifyPeriod(journal, period) {
  const closed = journal.closedPeriods[period];
  if (!closed) fail(`period ${period} is not closed`);
  return periodChecksum(journal, period) === closed.checksum;
}

// Month-end checklist, recomputed from the journal on every call so it always
// reflects the current postings. `categories` is the set of mapped categories.
export function monthEndChecklist(journal, period, { categories = [] } = {}) {
  const mapped = new Set(categories);
  const postings = journal.postings.filter((posting) => periodOf(posting.date) === period);

  const unmapped = [
    ...new Set(postings.flatMap((posting) => posting.lines.map((line) => line.category || "uncategorized"))),
  ]
    .filter((category) => !mapped.has(category))
    .sort();

  const imbalances = postings
    .map((posting) => ({
      postingId: posting.id,
      treasury: posting.treasury,
      asset: posting.asset,
      difference: posting.lines.reduce((sum, line) => sum + parseAmount(line.amount), 0n),
    }))
    .filter((entry) => entry.difference !== 0n)
    .map((entry) => ({ ...entry, difference: formatAmount(entry.difference) }));

  const closed = journal.closedPeriods[period];
  const items = [
    { id: "postings", done: postings.length > 0, detail: `${postings.length} postings` },
    { id: "categories-mapped", done: unmapped.length === 0, detail: unmapped },
    { id: "balanced", done: imbalances.length === 0, detail: imbalances },
    { id: "period-closed", done: Boolean(closed) && verifyPeriod(journal, period), detail: closed ? closed.checksum : null },
  ];
  const completed = items.filter((item) => item.done).length;
  return { period, items, completed, total: items.length, complete: completed === items.length };
}

// General ledger for one account. Entries are sorted by execution date and
// then posting id, so postings that share a date always land in the same
// order. The running balance is kept per treasury and asset, never mixed.
export function generalLedger(journal, account) {
  const wanted = requireText(account, "account");
  const entries = journal.postings
    .flatMap((posting) =>
      posting.lines
        .filter((line) => line.account === wanted)
        .map((line) => ({
          postingId: posting.id,
          date: posting.date,
          treasury: posting.treasury,
          asset: posting.asset,
          category: line.category,
          amount: line.amount,
        })),
    )
    .sort((a, b) => (a.date === b.date ? (a.postingId < b.postingId ? -1 : a.postingId > b.postingId ? 1 : 0) : a.date < b.date ? -1 : 1));

  const balances = new Map();
  return entries.map((entry) => {
    const key = `${entry.treasury}|${entry.asset}`;
    const balance = (balances.get(key) ?? 0n) + parseAmount(entry.amount);
    balances.set(key, balance);
    return { ...entry, balance: formatAmount(balance) };
  });
}

// Recompute running balances from the amounts and confirm they match, which
// also catches entries that are out of order for the same timestamp.
export function verifyRunningBalances(ledger) {
  const balances = new Map();
  let previous = null;
  for (const entry of ledger) {
    if (previous && (entry.date < previous.date || (entry.date === previous.date && entry.postingId < previous.postingId))) {
      return false;
    }
    const key = `${entry.treasury}|${entry.asset}`;
    const balance = (balances.get(key) ?? 0n) + parseAmount(entry.amount);
    balances.set(key, balance);
    if (formatAmount(balance) !== entry.balance) return false;
    previous = entry;
  }
  return true;
}
