export type ExpenseScope = {
  wallet: string;
  treasury: string;
};

export type ExpenseClaimLine = {
  id: string;
  claimId: string;
  claimant: string;
  date: string;
  token: string;
  amount: string;
  receiptRef?: string;
  privateNote?: string;
};

export type ExpenseClaim = {
  id: string;
  wallet: string;
  treasury: string;
  lines: ExpenseClaimLine[];
};

export type ReimbursementPaymentTerms = {
  treasury: string;
  claimant: string;
  token: string;
  amount: string;
  claimIds: string[];
  lineIds: string[];
};

export type ReimbursementProposalDraft = ReimbursementPaymentTerms & {
  id: string;
};

export type ReimbursementBatchSubmission = {
  batch: ReimbursementProposalDraft;
  proposalId: string;
};

export type ReimbursementSubmissionResult = {
  submitted: ReimbursementBatchSubmission[];
  failed: Array<{ batch: ReimbursementProposalDraft; error: string }>;
  remaining: ReimbursementProposalDraft[];
  proposalToLines: Record<string, string[]>;
};

export type ReimbursementProposalStatus =
  | "pending"
  | "ready"
  | "executed"
  | "revoked"
  | "expired";

export type ReimbursementProposalRecord = {
  proposalId: string;
  kind: string;
  status: ReimbursementProposalStatus;
  wallet: string;
  treasury: string;
  lineIds: string[];
};

export type ExpenseLineOutcomeStatus = "pending" | "reimbursed" | "reopened";

export type ExpenseLineOutcome = {
  lineId: string;
  claimId: string;
  status: ExpenseLineOutcomeStatus;
  proposalIds: string[];
};

export type ReimbursementOutcomeReport = {
  lines: Record<string, ExpenseLineOutcome>;
  proposalToLines: Record<string, string[]>;
  totalsByToken: Record<string, { reimbursed: string; outstanding: string }>;
};

export type RedactedExpenseSummaryRow = {
  date: string;
  claimant: string;
  token: string;
  amount: string;
};

export type RedactedExpenseSummary = {
  claimId: string;
  treasury: string;
  rows: RedactedExpenseSummaryRow[];
  totalsByToken: Record<string, string>;
};

function parseUnits(value: string): bigint {
  if (typeof value !== "string" || !/^\d+(\.\d{1,7})?$/.test(value.trim())) {
    throw new Error("Enter a token amount with up to seven decimal places.");
  }
  const trimmed = value.trim();
  const [whole, fraction = ""] = trimmed.split(".");
  const amount = BigInt(whole + fraction.padEnd(7, "0"));
  if (amount <= 0n) throw new Error("Amount must be positive.");
  return amount;
}

function formatUnits(value: bigint): string {
  if (value < 0n) return "-" + formatUnits(-value);
  const digits = value.toString().padStart(8, "0");
  return (digits.slice(0, -7) + "." + digits.slice(-7)).replace(/\.?0+$/, "");
}

function required(value: string, message: string): void {
  if (typeof value !== "string" || !value.trim()) throw new Error(message);
}

function day(value: string): void {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("Use a valid calendar date.");
  }
}

function assertScope(scope: ExpenseScope): void {
  required(scope.wallet, "An active wallet is required.");
  required(scope.treasury, "An active treasury is required.");
}

function assertClaimScope(claim: ExpenseClaim, scope: ExpenseScope): void {
  assertScope(scope);
  if (claim.wallet !== scope.wallet || claim.treasury !== scope.treasury) {
    throw new Error("Expense claim metadata is scoped to the active wallet and treasury.");
  }
}

function validateLine(line: ExpenseClaimLine, claimId: string): void {
  required(line.id, "A claim line ID is required.");
  required(line.claimId, "A claim ID is required for every line.");
  if (line.claimId !== claimId) throw new Error("Claim line belongs to a different claim.");
  required(line.claimant, "A claimant is required.");
  required(line.token, "A token is required.");
  day(line.date);
  parseUnits(line.amount);
}

export function createExpenseClaim(
  scope: ExpenseScope,
  claimId: string,
  lines: ExpenseClaimLine[] = [],
): ExpenseClaim {
  assertScope(scope);
  required(claimId, "A claim ID is required.");
  const seen = new Set<string>();
  for (const line of lines) {
    validateLine(line, claimId);
    if (seen.has(line.id)) throw new Error("Claim line IDs must be unique.");
    seen.add(line.id);
  }
  return {
    id: claimId,
    wallet: scope.wallet,
    treasury: scope.treasury,
    lines: lines.map((line) => ({ ...line })),
  };
}

export function itemizeClaim(claim: ExpenseClaim, scope: ExpenseScope): Record<string, string> {
  assertClaimScope(claim, scope);
  const totals = new Map<string, bigint>();
  for (const line of claim.lines) {
    validateLine(line, claim.id);
    totals.set(line.token, (totals.get(line.token) ?? 0n) + parseUnits(line.amount));
  }
  return Object.fromEntries(
    [...totals.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([token, total]) => [token, formatUnits(total)]),
  );
}

export function upsertClaimLine(
  claim: ExpenseClaim,
  scope: ExpenseScope,
  line: ExpenseClaimLine,
): ExpenseClaim {
  assertClaimScope(claim, scope);
  validateLine(line, claim.id);
  const exists = claim.lines.some((item) => item.id === line.id);
  const lines = exists
    ? claim.lines.map((item) => (item.id === line.id ? { ...line } : { ...item }))
    : [...claim.lines.map((item) => ({ ...item })), { ...line }];
  return { ...claim, lines };
}

export function removeClaimLine(
  claim: ExpenseClaim,
  scope: ExpenseScope,
  lineId: string,
): ExpenseClaim {
  assertClaimScope(claim, scope);
  const lines = claim.lines.filter((line) => line.id !== lineId);
  if (lines.length === claim.lines.length) throw new Error("Claim line not found.");
  return { ...claim, lines: lines.map((line) => ({ ...line })) };
}

export function prepareReimbursementBatches(
  claim: ExpenseClaim,
  scope: ExpenseScope,
  reviewedLineIds: Iterable<string>,
): ReimbursementProposalDraft[] {
  assertClaimScope(claim, scope);
  const reviewed = new Set(reviewedLineIds);
  const linesById = new Map(claim.lines.map((line) => [line.id, line]));
  for (const id of reviewed) {
    if (!linesById.has(id)) throw new Error("Reviewed line does not belong to the active claim.");
  }

  const groups = new Map<
    string,
    { claimant: string; token: string; amount: bigint; claimIds: Set<string>; lineIds: string[] }
  >();
  for (const line of claim.lines) {
    if (!reviewed.has(line.id)) continue;
    validateLine(line, claim.id);
    const key = `${line.claimant}\u0000${line.token}`;
    const group = groups.get(key) ?? {
      claimant: line.claimant,
      token: line.token,
      amount: 0n,
      claimIds: new Set<string>(),
      lineIds: [],
    };
    group.amount += parseUnits(line.amount);
    group.claimIds.add(claim.id);
    group.lineIds.push(line.id);
    groups.set(key, group);
  }

  return [...groups.entries()]
    .sort(([, a], [, b]) => {
      if (a.claimant !== b.claimant) return a.claimant < b.claimant ? -1 : 1;
      return a.token < b.token ? -1 : a.token > b.token ? 1 : 0;
    })
    .map(([, group]) => ({
      id: `${group.claimant}:${group.token}`,
      treasury: claim.treasury,
      claimant: group.claimant,
      token: group.token,
      amount: formatUnits(group.amount),
      claimIds: [...group.claimIds].sort(),
      lineIds: [...group.lineIds],
    }));
}

function paymentTermsOnly(batch: ReimbursementProposalDraft): ReimbursementProposalDraft {
  return {
    id: batch.id,
    treasury: batch.treasury,
    claimant: batch.claimant,
    token: batch.token,
    amount: batch.amount,
    claimIds: [...batch.claimIds],
    lineIds: [...batch.lineIds],
  };
}

export async function submitReimbursementBatches(
  batches: readonly ReimbursementProposalDraft[],
  submit: (batch: ReimbursementProposalDraft) => Promise<string>,
  options: { stopOnError?: boolean } = {},
): Promise<ReimbursementSubmissionResult> {
  const submitted: ReimbursementBatchSubmission[] = [];
  const failed: Array<{ batch: ReimbursementProposalDraft; error: string }> = [];
  const remaining: ReimbursementProposalDraft[] = [];
  const proposalToLines: Record<string, string[]> = {};

  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    try {
      const proposalId = await submit(paymentTermsOnly(batch));
      if (typeof proposalId !== "string" || !proposalId.trim()) {
        throw new Error("Proposal submission did not return an ID.");
      }
      submitted.push({ batch: paymentTermsOnly(batch), proposalId });
      proposalToLines[proposalId] = [...batch.lineIds];
    } catch (error) {
      failed.push({
        batch: paymentTermsOnly(batch),
        error: error instanceof Error ? error.message : String(error),
      });
      remaining.push(paymentTermsOnly(batch));
      if (options.stopOnError) {
        remaining.push(...batches.slice(index + 1).map(paymentTermsOnly));
        break;
      }
    }
  }

  return { submitted, failed, remaining, proposalToLines };
}

export function trackReimbursementOutcomes(
  claim: ExpenseClaim,
  scope: ExpenseScope,
  proposals: readonly ReimbursementProposalRecord[],
): ReimbursementOutcomeReport {
  assertClaimScope(claim, scope);
  const linesById = new Map(claim.lines.map((line) => [line.id, line]));
  const proposalToLines: Record<string, string[]> = {};
  const lineProposals = new Map<string, ReimbursementProposalRecord[]>();

  for (const proposal of proposals) {
    if (proposal.wallet !== scope.wallet || proposal.treasury !== scope.treasury) continue;
    const matchedLines = proposal.lineIds.filter((lineId) => linesById.has(lineId));
    if (matchedLines.length === 0) continue;
    proposalToLines[proposal.proposalId] = [...matchedLines];
    for (const lineId of matchedLines) {
      const list = lineProposals.get(lineId) ?? [];
      list.push(proposal);
      lineProposals.set(lineId, list);
    }
  }

  const lines: Record<string, ExpenseLineOutcome> = {};
  const totals = new Map<string, { reimbursed: bigint; outstanding: bigint }>();

  for (const line of claim.lines) {
    validateLine(line, claim.id);
    const related = lineProposals.get(line.id) ?? [];
    const executedTransfer = related.some(
      (proposal) => proposal.kind === "transfer" && proposal.status === "executed",
    );
    const revoked = related.some((proposal) => proposal.status === "revoked");
    const status: ExpenseLineOutcomeStatus = executedTransfer
      ? "reimbursed"
      : revoked
        ? "reopened"
        : "pending";
    lines[line.id] = {
      lineId: line.id,
      claimId: line.claimId,
      status,
      proposalIds: related.map((proposal) => proposal.proposalId).sort(),
    };
    const tokenTotal = totals.get(line.token) ?? { reimbursed: 0n, outstanding: 0n };
    if (status === "reimbursed") tokenTotal.reimbursed += parseUnits(line.amount);
    else tokenTotal.outstanding += parseUnits(line.amount);
    totals.set(line.token, tokenTotal);
  }

  const totalsByToken = Object.fromEntries(
    [...totals.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([token, total]) => [
        token,
        {
          reimbursed: formatUnits(total.reimbursed),
          outstanding: formatUnits(total.outstanding),
        },
      ]),
  );

  return { lines, proposalToLines, totalsByToken };
}

export function buildRedactedExpenseSummary(
  claim: ExpenseClaim,
  scope: ExpenseScope,
): RedactedExpenseSummary {
  assertClaimScope(claim, scope);
  const rows = [...claim.lines]
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((line) => {
      validateLine(line, claim.id);
      return {
        date: line.date,
        claimant: line.claimant,
        token: line.token,
        amount: formatUnits(parseUnits(line.amount)),
      };
    });
  return {
    claimId: claim.id,
    treasury: claim.treasury,
    rows,
    totalsByToken: itemizeClaim(claim, scope),
  };
}

export function renderRedactedExpenseSummaryPages(
  claim: ExpenseClaim,
  scope: ExpenseScope,
  options: { rowsPerPage?: number; printedAt?: string } = {},
): string[] {
  const summary = buildRedactedExpenseSummary(claim, scope);
  const rowsPerPage = options.rowsPerPage ?? 25;
  if (!Number.isInteger(rowsPerPage) || rowsPerPage < 1) {
    throw new Error("rowsPerPage must be a positive integer.");
  }
  const pageRows: RedactedExpenseSummaryRow[][] = [];
  for (let index = 0; index < summary.rows.length; index += rowsPerPage) {
    pageRows.push(summary.rows.slice(index, index + rowsPerPage));
  }
  if (pageRows.length === 0) pageRows.push([]);
  const totalPages = pageRows.length;
  const totalsText =
    Object.entries(summary.totalsByToken)
      .map(([token, amount]) => `${amount} ${token}`)
      .join(", ") || "0";

  return pageRows.map((rows, index) => {
    const lines = [
      "Redacted expense summary",
      `Claim: ${summary.claimId}`,
      `Treasury: ${summary.treasury}`,
      `Page ${index + 1} of ${totalPages}`,
      ...(options.printedAt ? [`Printed: ${options.printedAt}`] : []),
      "Date | Claimant | Token | Amount",
      ...rows.map((row) => `${row.date} | ${row.claimant} | ${row.token} | ${row.amount}`),
    ];
    if (index === totalPages - 1) {
      lines.push(`Totals: ${totalsText}`);
    }
    return lines.join("\n");
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderRedactedExpenseSummaryPrintHtml(
  claim: ExpenseClaim,
  scope: ExpenseScope,
  options: { rowsPerPage?: number; printedAt?: string } = {},
): string {
  const pages = renderRedactedExpenseSummaryPages(claim, scope, options);
  const sections = pages
    .map(
      (page, index) =>
        `<section class="expense-summary-page" data-page="${index + 1}">${escapeHtml(page).replaceAll("\n", "<br />")}</section>`,
    )
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Redacted expense summary</title><style>.expense-summary-page{page-break-after:always}.expense-summary-page:last-child{page-break-after:auto}</style></head><body>${sections}</body></html>`;
}
