export type ReviewOutcome = "accepted" | "rejected" | "pending";
export type InstallmentStatus = "paid" | "pending" | "unpaid";

export type GrantMilestone = {
  id: string;
  title: string;
  deadline: string;
  reviewOutcome: ReviewOutcome;
  evidence?: string[];
  amount: number;
};

export type GrantPayment = {
  id: string;
  installmentId: string;
  amount: number;
  status: InstallmentStatus;
  recipient: string;
  token: string;
  treasury: string;
};

export type GrantAward = {
  issue: number;
  title: string;
  treasury: string;
  recipient: string;
  token: string;
  amount: number;
  reviewOutcome: ReviewOutcome;
  milestones: GrantMilestone[];
  payments: GrantPayment[];
  privateEvidence?: string[];
};

export type GrantReportRow = {
  issue: number;
  title: string;
  recipient: string;
  token: string;
  award: number;
  reviewOutcome: ReviewOutcome;
  milestones: Array<{
    id: string;
    deadline: string;
    reviewOutcome: ReviewOutcome;
  }>;
  paymentIds: string[];
  evidence?: string[];
};

export type GrantBalances = {
  paid: number;
  pending: number;
  remaining: number;
  total: number;
};

export type GrantAmendment = {
  issue: number;
  deadline?: string;
  amount?: number;
};

export type AmendmentPreview = {
  issue: number;
  currentDeadline: string;
  proposedDeadline: string;
  currentAmount: number;
  proposedAmount: number;
  committedPayments: number;
  protectedPaidInstallments: string[];
  valid: boolean;
  errors: string[];
};

export type ExecutionEvent = {
  eventId: string;
  issue: number;
  paymentId: string;
  recipient: string;
  token: string;
  amount: number;
};

export type ReconciliationResult = {
  recordedPaymentIds: string[];
  replayedEventIds: string[];
  mismatches: Array<{ eventId: string; reasons: string[] }>;
};

function inTreasury<T extends { treasury: string }>(items: T[], treasury: string): T[] {
  return items.filter((item) => item.treasury === treasury);
}

export function exportGrantProgressReport(
  awards: GrantAward[],
  activeTreasury: string,
  includePrivateEvidence = false,
): GrantReportRow[] {
  return awards
    .filter((award) => award.treasury === activeTreasury)
    .map((award) => ({
      issue: award.issue,
      title: award.title,
      recipient: award.recipient,
      token: award.token,
      award: award.amount,
      reviewOutcome: award.reviewOutcome,
      milestones: award.milestones.map(({ id, deadline, reviewOutcome }) => ({
        id,
        deadline,
        reviewOutcome,
      })),
      paymentIds: inTreasury(award.payments, activeTreasury).map((payment) => payment.id),
      ...(includePrivateEvidence
        ? { evidence: award.milestones.flatMap((milestone) => milestone.evidence ?? []) }
        : {}),
    }));
}

export function getGrantBalances(award: GrantAward, activeTreasury: string): GrantBalances {
  if (award.treasury !== activeTreasury) {
    return { paid: 0, pending: 0, remaining: 0, total: 0 };
  }

  const payments = inTreasury(award.payments, activeTreasury);
  const paid = payments
    .filter((payment) => payment.status === "paid")
    .reduce((sum, payment) => sum + payment.amount, 0);
  const pending = payments
    .filter((payment) => payment.status === "pending")
    .reduce((sum, payment) => sum + payment.amount, 0);
  return { paid, pending, remaining: award.amount - paid - pending, total: award.amount };
}

export function previewGrantAmendment(
  award: GrantAward,
  amendment: GrantAmendment,
  activeTreasury: string,
): AmendmentPreview {
  const payments = award.treasury === activeTreasury
    ? inTreasury(award.payments, activeTreasury)
    : [];
  const committedPayments = payments.reduce((sum, payment) => sum + payment.amount, 0);
  const proposedAmount = amendment.amount ?? award.amount;
  const errors: string[] = [];

  if (award.treasury !== activeTreasury) errors.push("Grant is outside the active treasury");
  if (amendment.issue !== award.issue) errors.push("Amendment issue does not match grant");
  if (proposedAmount < committedPayments) {
    errors.push("Revised award cannot be below committed payments");
  }
  if (amendment.deadline !== undefined && amendment.deadline < award.milestones[0]?.deadline) {
    errors.push("Revised deadline cannot precede the first milestone deadline");
  }

  return {
    issue: award.issue,
    currentDeadline: award.milestones[0]?.deadline ?? "",
    proposedDeadline: amendment.deadline ?? award.milestones[0]?.deadline ?? "",
    currentAmount: award.amount,
    proposedAmount,
    committedPayments,
    protectedPaidInstallments: payments
      .filter((payment) => payment.status === "paid")
      .map((payment) => payment.installmentId),
    valid: errors.length === 0,
    errors,
  };
}

export function reconcileGrantPayouts(
  award: GrantAward,
  events: ExecutionEvent[],
  activeTreasury: string,
  seenEventIds: ReadonlySet<string> = new Set(),
): ReconciliationResult {
  const result: ReconciliationResult = {
    recordedPaymentIds: [],
    replayedEventIds: [],
    mismatches: [],
  };
  if (award.treasury !== activeTreasury) return result;

  for (const event of events) {
    if (seenEventIds.has(event.eventId)) {
      result.replayedEventIds.push(event.eventId);
      continue;
    }
    const reasons: string[] = [];
    if (event.issue !== award.issue) reasons.push("grant issue does not match");
    if (event.recipient !== award.recipient) reasons.push("recipient does not match");
    if (event.token !== award.token) reasons.push("token does not match");
    if (event.amount <= 0 || event.amount > award.amount) reasons.push("amount is invalid");
    if (award.payments.some((payment) => payment.id === event.paymentId)) {
      result.replayedEventIds.push(event.eventId);
      continue;
    }
    if (reasons.length > 0) {
      result.mismatches.push({ eventId: event.eventId, reasons });
    } else {
      result.recordedPaymentIds.push(event.paymentId);
    }
  }
  return result;
}

export const syntheticGrantFixtures: GrantAward[] = [
  {
    issue: 1155,
    title: "Community tooling grant",
    treasury: "treasury-alpha",
    recipient: "GRECIPIENT1155",
    token: "USDC",
    amount: 1000,
    reviewOutcome: "accepted",
    privateEvidence: ["private://1155/invoice.pdf"],
    milestones: [
      { id: "m1", title: "Prototype", deadline: "2026-01-15", reviewOutcome: "accepted", evidence: ["private://1155/prototype.zip"], amount: 300 },
      { id: "m2", title: "Release", deadline: "2026-03-01", reviewOutcome: "pending", amount: 700 },
    ],
    payments: [
      { id: "pay-1155-1", installmentId: "m1", amount: 300, status: "paid", recipient: "GRECIPIENT1155", token: "USDC", treasury: "treasury-alpha" },
      { id: "pay-1155-2", installmentId: "m2", amount: 250, status: "pending", recipient: "GRECIPIENT1155", token: "USDC", treasury: "treasury-alpha" },
    ],
  },
  {
    issue: 1150,
    title: "Documentation amendment",
    treasury: "treasury-alpha",
    recipient: "GRECIPIENT1150",
    token: "USDC",
    amount: 800,
    reviewOutcome: "accepted",
    milestones: [{ id: "m1", title: "Draft", deadline: "2026-02-01", reviewOutcome: "accepted", amount: 200 }],
    payments: [{ id: "pay-1150-1", installmentId: "m1", amount: 200, status: "paid", recipient: "GRECIPIENT1150", token: "USDC", treasury: "treasury-alpha" }],
  },
  {
    issue: 1154,
    title: "Unpaid research award",
    treasury: "treasury-alpha",
    recipient: "GRECIPIENT1154",
    token: "USDC",
    amount: 400,
    reviewOutcome: "accepted",
    milestones: [{ id: "m1", title: "Research note", deadline: "2026-04-01", reviewOutcome: "accepted", amount: 400 }],
    payments: [],
  },
  {
    issue: 9999,
    title: "Other treasury award",
    treasury: "treasury-beta",
    recipient: "GOTHER",
    token: "USDC",
    amount: 999,
    reviewOutcome: "accepted",
    milestones: [],
    payments: [],
  },
];
