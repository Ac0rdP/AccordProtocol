#!/usr/bin/env node

// Local accounting journal for treasury movements. Amounts are exact decimals
// (7 places, like Stellar stroops) held as BigInt, never floats. Every posting
// keeps its source treasury and asset, and corrections are new linked postings
// so the original is never edited.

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
  return { postings: [], reversals: {} };
}

function record(journal, input) {
  const id = requireText(input.id, "id");
  if (journal.postings.some((posting) => posting.id === id)) fail(`duplicate posting id: ${id}`);
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail("a posting needs at least one line");
  const posting = {
    id,
    treasury: requireText(input.treasury, "treasury"),
    asset: requireText(input.asset, "asset"),
    date: requireDate(input.date),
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
