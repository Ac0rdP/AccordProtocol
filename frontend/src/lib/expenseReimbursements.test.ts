import { describe, expect, test, vi } from "vitest";
import {
  buildRedactedExpenseSummary,
  createExpenseClaim,
  itemizeClaim,
  prepareReimbursementBatches,
  removeClaimLine,
  renderRedactedExpenseSummaryPages,
  renderRedactedExpenseSummaryPrintHtml,
  submitReimbursementBatches,
  trackReimbursementOutcomes,
  upsertClaimLine,
  type ExpenseClaim,
  type ExpenseClaimLine,
  type ExpenseScope,
  type ReimbursementProposalRecord,
} from "./expenseReimbursements";

const scope: ExpenseScope = { wallet: "GWALLET", treasury: "GTREASURY" };

const fixtureLines: ExpenseClaimLine[] = [
  {
    id: "l1",
    claimId: "claim-1",
    claimant: "GA",
    date: "2026-01-01",
    token: "XLM",
    amount: "0.1",
    receiptRef: "REC-PRIVATE-1",
    privateNote: "Private note one",
  },
  {
    id: "l2",
    claimId: "claim-1",
    claimant: "GA",
    date: "2026-01-02",
    token: "XLM",
    amount: "0.2",
    receiptRef: "REC-PRIVATE-2",
    privateNote: "Private note two",
  },
  {
    id: "l3",
    claimId: "claim-1",
    claimant: "GA",
    date: "2026-01-03",
    token: "USDC",
    amount: "1.0000001",
    receiptRef: "REC-PRIVATE-3",
    privateNote: "Private note three",
  },
  {
    id: "l4",
    claimId: "claim-1",
    claimant: "GB",
    date: "2026-01-04",
    token: "XLM",
    amount: "2.5",
    receiptRef: "REC-PRIVATE-4",
    privateNote: "Private note four",
  },
];

function makeClaim(lines: ExpenseClaimLine[] = fixtureLines): ExpenseClaim {
  return createExpenseClaim(scope, "claim-1", lines);
}

describe("expense reimbursement claims", () => {
  test("itemizes exact totals per token without combining assets", () => {
    const claim = makeClaim();
    expect(itemizeClaim(claim, scope)).toEqual({
      USDC: "1.0000001",
      XLM: "2.8",
    });
  });

  test("updating or removing a line updates totals without combining different assets", () => {
    const claim = makeClaim();
    const edited = upsertClaimLine(claim, scope, {
      ...fixtureLines[1],
      amount: "0.25",
    });
    expect(itemizeClaim(edited, scope)).toEqual({
      USDC: "1.0000001",
      XLM: "2.85",
    });

    const removed = removeClaimLine(edited, scope, "l1");
    expect(itemizeClaim(removed, scope)).toEqual({
      USDC: "1.0000001",
      XLM: "2.75",
    });
    expect(claim.lines).toHaveLength(4);
    expect(() => removeClaimLine(claim, scope, "missing")).toThrow("not found");
  });

  test("keeps private claim metadata scoped to the active wallet and treasury", () => {
    const claim = makeClaim();
    expect(() =>
      itemizeClaim(claim, { wallet: "GOTHER", treasury: scope.treasury }),
    ).toThrow("scoped to the active wallet and treasury");
    expect(() =>
      prepareReimbursementBatches(claim, { wallet: scope.wallet, treasury: "GOTHER" }, ["l1"]),
    ).toThrow("scoped to the active wallet and treasury");
  });

  test("groups reviewed lines by claimant and token and sends only payment terms", () => {
    const claim = makeClaim();
    const drafts = prepareReimbursementBatches(claim, scope, ["l1", "l2", "l3"]);
    expect(drafts).toEqual([
      {
        id: "GA:USDC",
        treasury: "GTREASURY",
        claimant: "GA",
        token: "USDC",
        amount: "1.0000001",
        claimIds: ["claim-1"],
        lineIds: ["l3"],
      },
      {
        id: "GA:XLM",
        treasury: "GTREASURY",
        claimant: "GA",
        token: "XLM",
        amount: "0.3",
        claimIds: ["claim-1"],
        lineIds: ["l1", "l2"],
      },
    ]);
    const serialized = JSON.stringify(drafts);
    expect(serialized).not.toContain("REC-PRIVATE");
    expect(serialized).not.toContain("Private note");
    expect(() => prepareReimbursementBatches(claim, scope, ["unknown-line"])).toThrow(
      "does not belong",
    );
  });

  test("preserves unsubmitted groups after a partial submission failure", async () => {
    const claim = makeClaim();
    const batches = prepareReimbursementBatches(claim, scope, ["l1", "l2", "l3", "l4"]);
    expect(batches).toHaveLength(3);

    const submittedPayloads: string[] = [];
    const submit = vi.fn(async (batch: { id: string; claimant: string }) => {
      submittedPayloads.push(JSON.stringify(batch));
      if (batch.id === "GA:USDC") throw new Error("RPC unavailable");
      return `proposal-${batch.id}`;
    });

    const result = await submitReimbursementBatches(batches, submit);
    expect(result.submitted.map((item) => item.proposalId)).toEqual([
      "proposal-GA:XLM",
      "proposal-GB:XLM",
    ]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].batch.id).toBe("GA:USDC");
    expect(result.failed[0].error).toBe("RPC unavailable");
    expect(result.remaining.map((batch) => batch.id)).toEqual(["GA:USDC"]);
    expect(result.proposalToLines).toEqual({
      "proposal-GA:XLM": ["l1", "l2"],
      "proposal-GB:XLM": ["l4"],
    });
    expect(submittedPayloads.join("")).not.toContain("REC-PRIVATE");
    expect(submittedPayloads.join("")).not.toContain("Private note");
  });

  test("preserves later groups when stopping on the first partial failure", async () => {
    const claim = makeClaim();
    const batches = prepareReimbursementBatches(claim, scope, ["l1", "l2", "l3", "l4"]);
    const submit = vi.fn(async (batch: { id: string }) => {
      if (batch.id === "GA:USDC") throw new Error("Rejected");
      return `proposal-${batch.id}`;
    });
    const result = await submitReimbursementBatches(batches, submit, { stopOnError: true });
    expect(result.submitted).toHaveLength(0);
    expect(result.failed).toHaveLength(1);
    expect(result.remaining.map((batch) => batch.id)).toEqual([
      "GA:USDC",
      "GA:XLM",
      "GB:XLM",
    ]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  test("maps proposal IDs to claim lines and counts only executed transfers as reimbursed", () => {
    const claim = makeClaim();
    const proposals: ReimbursementProposalRecord[] = [
      {
        proposalId: "p-exec",
        kind: "transfer",
        status: "executed",
        wallet: scope.wallet,
        treasury: scope.treasury,
        lineIds: ["l1"],
      },
      {
        proposalId: "p-revoked",
        kind: "transfer",
        status: "revoked",
        wallet: scope.wallet,
        treasury: scope.treasury,
        lineIds: ["l2"],
      },
      {
        proposalId: "p-policy",
        kind: "policy",
        status: "executed",
        wallet: scope.wallet,
        treasury: scope.treasury,
        lineIds: ["l3"],
      },
      {
        proposalId: "p-other-scope",
        kind: "transfer",
        status: "executed",
        wallet: "GOTHER",
        treasury: scope.treasury,
        lineIds: ["l4"],
      },
    ];

    const report = trackReimbursementOutcomes(claim, scope, proposals);
    expect(report.lines.l1).toMatchObject({ status: "reimbursed", proposalIds: ["p-exec"] });
    expect(report.lines.l2).toMatchObject({ status: "reopened", proposalIds: ["p-revoked"] });
    expect(report.lines.l3).toMatchObject({ status: "pending", proposalIds: ["p-policy"] });
    expect(report.lines.l4).toMatchObject({ status: "pending", proposalIds: [] });
    expect(report.proposalToLines).toEqual({
      "p-exec": ["l1"],
      "p-revoked": ["l2"],
      "p-policy": ["l3"],
    });
    expect(report.totalsByToken).toEqual({
      USDC: { reimbursed: "0", outstanding: "1.0000001" },
      XLM: { reimbursed: "0.1", outstanding: "2.7" },
    });
  });

  test("builds a redacted summary without receipt references or private notes", () => {
    const claim = makeClaim();
    const summary = buildRedactedExpenseSummary(claim, scope);
    expect(summary).toEqual({
      claimId: "claim-1",
      treasury: "GTREASURY",
      rows: [
        { date: "2026-01-01", claimant: "GA", token: "XLM", amount: "0.1" },
        { date: "2026-01-02", claimant: "GA", token: "XLM", amount: "0.2" },
        { date: "2026-01-03", claimant: "GA", token: "USDC", amount: "1.0000001" },
        { date: "2026-01-04", claimant: "GB", token: "XLM", amount: "2.5" },
      ],
      totalsByToken: { USDC: "1.0000001", XLM: "2.8" },
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("REC-PRIVATE");
    expect(serialized).not.toContain("Private note");
    expect(serialized).not.toContain("receiptRef");
    expect(serialized).not.toContain("privateNote");
  });

  test("renders multi-page print output with dates, totals, and no private metadata", () => {
    const multiPageLines: ExpenseClaimLine[] = Array.from({ length: 5 }, (_, index) => ({
      id: `page-line-${index + 1}`,
      claimId: "claim-1",
      claimant: "GA",
      date: `2026-02-0${index + 1}`,
      token: "XLM",
      amount: "0.1",
      receiptRef: `SECRET-RECEIPT-${index + 1}`,
      privateNote: `SECRET-NOTE-${index + 1}`,
    }));
    const claim = makeClaim(multiPageLines);
    const pages = renderRedactedExpenseSummaryPages(claim, scope, {
      rowsPerPage: 2,
      printedAt: "2026-02-10",
    });
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain("Page 1 of 3");
    expect(pages[0]).toContain("2026-02-01 | GA | XLM | 0.1");
    expect(pages[1]).toContain("Page 2 of 3");
    expect(pages[1]).toContain("2026-02-04 | GA | XLM | 0.1");
    expect(pages[2]).toContain("Page 3 of 3");
    expect(pages[2]).toContain("Totals: 0.5 XLM");
    const joined = pages.join("\n");
    expect(joined).not.toContain("SECRET-RECEIPT");
    expect(joined).not.toContain("SECRET-NOTE");

    const html = renderRedactedExpenseSummaryPrintHtml(claim, scope, { rowsPerPage: 2 });
    expect(html.match(/class="expense-summary-page"/g)).toHaveLength(3);
    expect(html).toContain("page-break-after:always");
    expect(html).toContain("Totals: 0.5 XLM");
    expect(html).not.toContain("SECRET-RECEIPT");
    expect(html).not.toContain("SECRET-NOTE");
  });

  test("rejects amounts with more than seven decimal places", () => {
    expect(() =>
      makeClaim([{ ...fixtureLines[0], amount: "0.00000001" }]),
    ).toThrow("seven decimal places");
  });
});
