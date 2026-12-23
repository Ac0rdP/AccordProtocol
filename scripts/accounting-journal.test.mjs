import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addPosting,
  closePeriod,
  createJournal,
  formatAmount,
  importOpeningBalances,
  monthEndChecklist,
  parseAmount,
  reversePosting,
  verifyPeriod,
} from "./accounting-journal.mjs";

// Synthetic fixture, no live treasury access needed.
function sampleJournal() {
  const journal = createJournal();
  addPosting(journal, {
    id: "p-1",
    treasury: "GSYNTHTREASURY1",
    asset: "USDC",
    date: "2026-10-15",
    memo: "October payroll",
    lines: [
      { account: "expenses:payroll", category: "payroll", amount: "125.5" },
      { account: "treasury:main", category: "treasury", amount: "-125.5" },
    ],
  });
  return journal;
}

test("amounts are exact decimals", () => {
  assert.equal(parseAmount("0.1") + parseAmount("0.2"), parseAmount("0.3"));
  assert.equal(formatAmount(parseAmount("-125.5")), "-125.5000000");
  assert.throws(() => parseAmount("1.00000001"), /invalid amount/);
  assert.throws(() => parseAmount("abc"), /invalid amount/);
});

test("a reversal links to the original and keeps treasury and asset", () => {
  const journal = sampleJournal();
  const before = JSON.stringify(journal.postings[0]);
  const reversal = reversePosting(journal, "p-1", { reason: "wrong payee" });

  assert.equal(reversal.reverses, "p-1");
  assert.equal(reversal.reason, "wrong payee");
  assert.equal(reversal.treasury, "GSYNTHTREASURY1");
  assert.equal(reversal.asset, "USDC");
  assert.deepEqual(
    reversal.lines.map((line) => line.amount),
    ["-125.5000000", "125.5000000"],
  );
  assert.equal(JSON.stringify(journal.postings[0]), before);
});

test("a second reversal is rejected", () => {
  const journal = sampleJournal();
  reversePosting(journal, "p-1", { reason: "wrong payee" });
  assert.throws(() => reversePosting(journal, "p-1", { reason: "again", reversalId: "p-1-rev2" }), /already reversed/);
  assert.throws(() => reversePosting(journal, "p-1-rev", { reason: "undo the undo" }), /itself a reversal/);
  assert.equal(journal.postings.length, 2);
});

test("a reversal needs a reason and a known posting", () => {
  const journal = sampleJournal();
  assert.throws(() => reversePosting(journal, "p-1", {}), /reason is required/);
  assert.throws(() => reversePosting(journal, "missing", { reason: "x" }), /unknown posting/);
});

function openingBatch() {
  return {
    batchId: "ob-2026-10",
    date: "2026-10-01",
    treasury: "GSYNTHTREASURY1",
    balances: [
      { account: "treasury:main", asset: "USDC", amount: "1000.25" },
      { account: "equity:opening", asset: "USDC", amount: "-1000.25" },
      { account: "treasury:main", asset: "XLM", amount: "50" },
      { account: "equity:opening", asset: "XLM", amount: "-50" },
    ],
  };
}

test("balanced opening balances become one posting per asset", () => {
  const journal = createJournal();
  const postings = importOpeningBalances(journal, openingBatch());
  assert.deepEqual(
    postings.map((posting) => [posting.asset, posting.date, posting.treasury]),
    [
      ["USDC", "2026-10-01", "GSYNTHTREASURY1"],
      ["XLM", "2026-10-01", "GSYNTHTREASURY1"],
    ],
  );
  assert.equal(journal.postings.length, 2);
});

test("an unbalanced asset total rejects the whole batch", () => {
  const journal = createJournal();
  const batch = openingBatch();
  batch.balances[3].amount = "-49.9999999";
  assert.throws(() => importOpeningBalances(journal, batch), /unbalanced opening balances for XLM: 0.0000001/);
  assert.equal(journal.postings.length, 0);
});

test("an opening batch is applied only once", () => {
  const journal = createJournal();
  importOpeningBalances(journal, openingBatch());
  assert.throws(() => importOpeningBalances(journal, openingBatch()), /already applied/);
  assert.equal(journal.postings.length, 2);
});

test("closing a period freezes its posting set under a checksum", () => {
  const journal = sampleJournal();
  const closed = closePeriod(journal, "2026-10", { closedAt: "2026-11-02" });
  assert.deepEqual(closed.postingIds, ["p-1"]);
  assert.match(closed.checksum, /^[0-9a-f]{64}$/);
  assert.equal(verifyPeriod(journal, "2026-10"), true);
  assert.throws(() => closePeriod(journal, "2026-10"), /already closed/);
});

test("edits to a closed period are rejected", () => {
  const journal = sampleJournal();
  closePeriod(journal, "2026-10");
  assert.throws(
    () =>
      addPosting(journal, {
        id: "late",
        treasury: "GSYNTHTREASURY1",
        asset: "USDC",
        date: "2026-10-31",
        lines: [{ account: "expenses:fees", amount: "1" }],
      }),
    /period 2026-10 is closed/,
  );
  assert.throws(() => reversePosting(journal, "p-1", { reason: "wrong payee" }), /period 2026-10 is closed/);
  assert.equal(verifyPeriod(journal, "2026-10"), true);
});

test("a linked correction is allowed in an open period", () => {
  const journal = sampleJournal();
  closePeriod(journal, "2026-10");
  const reversal = reversePosting(journal, "p-1", { reason: "wrong payee", date: "2026-11-03" });
  assert.equal(reversal.reverses, "p-1");
  assert.equal(journal.reversals["p-1"], "p-1-rev");
  assert.equal(verifyPeriod(journal, "2026-10"), true);
});

function item(checklist, id) {
  return checklist.items.find((entry) => entry.id === id);
}

test("the checklist surfaces unmapped categories and imbalances", () => {
  const journal = sampleJournal();
  addPosting(journal, {
    id: "p-2",
    treasury: "GSYNTHTREASURY1",
    asset: "XLM",
    date: "2026-10-20",
    lines: [
      { account: "expenses:hosting", category: "hosting", amount: "10" },
      { account: "treasury:main", category: "treasury", amount: "-9.9999999" },
    ],
  });

  const checklist = monthEndChecklist(journal, "2026-10", { categories: ["payroll", "treasury"] });
  assert.deepEqual(item(checklist, "categories-mapped").detail, ["hosting"]);
  assert.deepEqual(item(checklist, "balanced").detail, [
    { postingId: "p-2", treasury: "GSYNTHTREASURY1", asset: "XLM", difference: "0.0000001" },
  ]);
  assert.equal(checklist.complete, false);
});

test("completion is recomputed when the journal changes", () => {
  const journal = sampleJournal();
  const categories = ["payroll", "treasury"];
  let checklist = monthEndChecklist(journal, "2026-10", { categories });
  assert.equal(checklist.completed, 3);
  assert.equal(item(checklist, "period-closed").done, false);

  closePeriod(journal, "2026-10");
  checklist = monthEndChecklist(journal, "2026-10", { categories });
  assert.equal(checklist.complete, true);

  // A new category shows up as unmapped in the next period right away.
  addPosting(journal, {
    id: "p-3",
    treasury: "GSYNTHTREASURY1",
    asset: "USDC",
    date: "2026-11-02",
    lines: [
      { account: "expenses:legal", category: "legal", amount: "5" },
      { account: "treasury:main", category: "treasury", amount: "-5" },
    ],
  });
  checklist = monthEndChecklist(journal, "2026-11", { categories });
  assert.deepEqual(item(checklist, "categories-mapped").detail, ["legal"]);
  assert.equal(checklist.complete, false);
});

test("a general ledger sorts by date then posting id and keeps running balances", () => {
  const journal = createJournal();
  const post = (id, date, amount) =>
    addPosting(journal, {
      id,
      treasury: "GSYNTHTREASURY1",
      asset: "USDC",
      date,
      lines: [
        { account: "treasury:main", category: "treasury", amount },
        { account: "income:grants", category: "grants", amount: formatAmount(-parseAmount(amount)) },
      ],
    });
  post("p-b", "2026-10-02", "10");
  post("p-c", "2026-10-01", "5");
  post("p-a", "2026-10-02", "-4");

  const ledger = generalLedger(journal, "treasury:main");
  assert.deepEqual(ledger.map((entry) => entry.postingId), ["p-c", "p-a", "p-b"]);
  assert.deepEqual(ledger.map((entry) => entry.balance), ["5.0000000", "1.0000000", "11.0000000"]);
  assert.equal(verifyRunningBalances(ledger), true);
  assert.equal(verifyRunningBalances([ledger[2], ledger[1]]), false);
  assert.deepEqual(generalLedger(journal, "expenses:none"), []);
});
