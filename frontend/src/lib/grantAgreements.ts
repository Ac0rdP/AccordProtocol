export type GrantMilestoneStatus = "planned" | "accepted" | "paid";

export type GrantMilestoneRevision = {
  id: string;
  /** Untrusted evidence reference. Always displayed as text, never as markup. */
  reference: string;
  /** ISO-8601 timestamp of when the evidence was attached. */
  recordedAt: string;
};

export type GrantMilestone = {
  id: string;
  dueDate: string;
  amount: string;
  status: GrantMilestoneStatus;
  revisions?: GrantMilestoneRevision[];
  review?: GrantMilestoneReview;
  payoutDraftId?: string;
  pendingPaymentId?: string;
};

export type GrantAgreement = {
  id: string;
  treasury: string;
  beneficiary: string;
  token: string;
  awardLimit: string;
  startDate: string;
  endDate: string;
  milestones: GrantMilestone[];
};

export type GrantRegister = Record<string, GrantAgreement[]>;

export type GrantReviewDecision = "accept" | "reject" | "requestChanges";

export type GrantMilestoneReview = {
  /** The deliverable revision this decision was recorded against. */
  revisionId?: string;
  decision: GrantReviewDecision;
  decidedAt?: string;
};

export type OverdueGrantMilestone = {
  grantId: string;
  treasury: string;
  milestoneId: string;
  dueDate: string;
  amount: string;
  beneficiary: string;
  status: "overdue";
};

export type GrantPayoutDraft = {
  id: string;
  grantId: string;
  milestoneId: string;
  treasury: string;
  to: string;
  token: string;
  amount: string;
  description: string;
  acceptedRevisionId?: string;
  authorizesTransfer: false;
};

export type GrantPayoutDraftResult = {
  register: GrantRegister;
  draft: GrantPayoutDraft;
  authorizesTransfer: false;
};

export type GrantReviewResult = {
  register: GrantRegister;
  milestone: GrantMilestone;
  authorizesTransfer: false;
};

export type GrantSummary = {
  awardLimit: string;
  allocated: string;
  unallocated: string;
  planned: string;
  accepted: string;
  paid: string;
};

const MILESTONE_STATUSES: GrantMilestoneStatus[] = ["planned", "accepted", "paid"];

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

function timestamp(value: string): void {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error("Use a valid ISO-8601 timestamp.");
  }
}

function isReviewDecision(value: string): value is GrantReviewDecision {
  return value === "accept" || value === "reject" || value === "requestChanges";
}

const UNTRUSTED_TEXT_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Evidence references are untrusted. Escape markup characters so a reference
 * such as `<img onerror=...>` is rendered as literal text instead of HTML.
 */
export function renderUntrustedGrantReference(reference: string): string {
  required(reference, "An evidence reference is required.");
  return reference.replace(/[&<>"']/g, (char) => UNTRUSTED_TEXT_ESCAPES[char]);
}

function validateMilestone(
  milestone: GrantMilestone,
  startDate: string,
  endDate: string,
  seen: Set<string>,
): void {
  required(milestone.id, "A milestone ID is required.");
  if (seen.has(milestone.id)) throw new Error("Milestone IDs must be unique within a grant.");
  seen.add(milestone.id);
  day(milestone.dueDate);
  if (milestone.dueDate < startDate || milestone.dueDate > endDate) {
    throw new Error("Milestone dates must fall within the grant period.");
  }
  parseUnits(milestone.amount);
  if (!MILESTONE_STATUSES.includes(milestone.status)) {
    throw new Error("Use a valid milestone status.");
  }

  if (milestone.revisions !== undefined) {
    if (!Array.isArray(milestone.revisions)) {
      throw new Error("Milestone revisions must be a list.");
    }
    const revisionIds = new Set<string>();
    for (const revision of milestone.revisions) {
      if (!revision || typeof revision !== "object") {
        throw new Error("A milestone revision is invalid.");
      }
      required(revision.id, "A revision ID is required.");
      if (revisionIds.has(revision.id)) {
        throw new Error("Revision IDs must be unique within a milestone.");
      }
      revisionIds.add(revision.id);
      required(revision.reference, "An evidence reference is required.");
      timestamp(revision.recordedAt);
    }
  }

  if (milestone.review !== undefined) {
    if (
      !milestone.review ||
      typeof milestone.review !== "object" ||
      !isReviewDecision(milestone.review.decision)
    ) {
      throw new Error("Use a valid review decision.");
    }
    if (milestone.review.revisionId !== undefined) {
      required(milestone.review.revisionId, "A reviewed revision ID is required.");
      if (!milestone.revisions?.some((item) => item.id === milestone.review?.revisionId)) {
        throw new Error("A review must reference a recorded revision.");
      }
    }
    if (milestone.review.decidedAt !== undefined) timestamp(milestone.review.decidedAt);
  }

  if (milestone.payoutDraftId !== undefined) {
    required(milestone.payoutDraftId, "A payout draft ID is required.");
  }
  if (milestone.pendingPaymentId !== undefined) {
    required(milestone.pendingPaymentId, "A pending payment ID is required.");
  }
}

function validateGrant(grant: GrantAgreement, activeTreasury: string): bigint {
  required(activeTreasury, "An active treasury is required.");
  if (grant.treasury !== activeTreasury) {
    throw new Error("Grant records are scoped to the active treasury.");
  }
  required(grant.id, "A grant ID is required.");
  required(grant.beneficiary, "A grant beneficiary is required.");
  required(grant.token, "A grant token is required.");
  day(grant.startDate);
  day(grant.endDate);
  if (grant.endDate < grant.startDate) {
    throw new Error("Grant end date cannot be before its start date.");
  }
  const limit = parseUnits(grant.awardLimit);
  const seen = new Set<string>();
  let allocated = 0n;
  for (const milestone of grant.milestones) {
    validateMilestone(milestone, grant.startDate, grant.endDate, seen);
    allocated += parseUnits(milestone.amount);
    if (allocated > limit) {
      throw new Error("Milestone allocations exceed the grant award limit.");
    }
  }
  return limit;
}

function cloneGrant(grant: GrantAgreement): GrantAgreement {
  return { ...grant, milestones: grant.milestones.map((milestone) => ({ ...milestone })) };
}

function cloneRegister(register: GrantRegister): GrantRegister {
  const next: GrantRegister = {};
  for (const [treasury, grants] of Object.entries(register)) {
    next[treasury] = grants.map(cloneGrant);
  }
  return next;
}

export function createGrantRegister(): GrantRegister {
  return {};
}

export function listGrantAgreements(
  register: GrantRegister,
  activeTreasury: string,
): GrantAgreement[] {
  required(activeTreasury, "An active treasury is required.");
  return (register[activeTreasury] ?? []).map(cloneGrant);
}

export function addGrantAgreement(
  register: GrantRegister,
  activeTreasury: string,
  grant: GrantAgreement,
): GrantRegister {
  validateGrant(grant, activeTreasury);
  const existing = register[activeTreasury] ?? [];
  if (existing.some((item) => item.id === grant.id)) {
    throw new Error("Grant ID already exists for this treasury.");
  }
  const next = cloneRegister(register);
  next[activeTreasury] = [...(next[activeTreasury] ?? []), cloneGrant(grant)];
  return next;
}

function findGrantIndex(register: GrantRegister, activeTreasury: string, grantId: string): number {
  required(activeTreasury, "An active treasury is required.");
  required(grantId, "A grant ID is required.");
  const index = (register[activeTreasury] ?? []).findIndex((grant) => grant.id === grantId);
  if (index === -1) throw new Error("Grant not found for the active treasury.");
  return index;
}

export function addGrantMilestone(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestone: Omit<GrantMilestone, "status"> & { status?: GrantMilestoneStatus },
): GrantRegister {
  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const grant = next[activeTreasury][index];
  if (milestone.status !== undefined && milestone.status !== "planned") {
    throw new Error("New milestones must start as planned.");
  }
  const candidate: GrantMilestone = { ...milestone, status: "planned" };
  const seen = new Set(grant.milestones.map((item) => item.id));
  validateMilestone(candidate, grant.startDate, grant.endDate, seen);
  const limit = parseUnits(grant.awardLimit);
  let allocated = 0n;
  for (const item of grant.milestones) allocated += parseUnits(item.amount);
  allocated += parseUnits(candidate.amount);
  if (allocated > limit) {
    throw new Error("Milestone allocation exceeds the grant award limit.");
  }
  grant.milestones = [...grant.milestones, candidate];
  return next;
}

/** #1151: incomplete milestones whose due date has arrived (the due date is inclusive). */
export function listOverdueGrantMilestones(
  register: GrantRegister,
  activeTreasury: string,
  asOf: string,
): OverdueGrantMilestone[] {
  day(asOf);
  const overdue: OverdueGrantMilestone[] = [];
  for (const grant of listGrantAgreements(register, activeTreasury)) {
    for (const milestone of grant.milestones) {
      if (milestone.status !== "planned") continue;
      if (milestone.dueDate <= asOf) {
        overdue.push({
          grantId: grant.id,
          treasury: activeTreasury,
          milestoneId: milestone.id,
          dueDate: milestone.dueDate,
          amount: milestone.amount,
          beneficiary: grant.beneficiary,
          status: "overdue",
        });
      }
    }
  }
  return overdue;
}

/** #1152: append a timestamped evidence reference while preserving earlier versions. */
export function recordGrantMilestoneRevision(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  revision: { id?: string; reference: string; recordedAt: string },
): GrantRegister {
  required(revision.reference, "An evidence reference is required.");
  timestamp(revision.recordedAt);
  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const milestone = next[activeTreasury][index].milestones.find(
    (item) => item.id === milestoneId,
  );
  if (!milestone) throw new Error("Milestone not found for the grant.");
  if (milestone.status === "paid") throw new Error("Paid milestones are final.");

  const prior = milestone.revisions ?? [];
  const id = revision.id?.trim() || `rev-${prior.length + 1}`;
  if (prior.some((item) => item.id === id)) {
    throw new Error("Revision ID already exists for this milestone.");
  }
  milestone.revisions = [
    ...prior,
    { id, reference: revision.reference, recordedAt: revision.recordedAt },
  ];

  if (prior.length > 0) {
    // A replacement revision invalidates any decision on the previous version.
    delete milestone.review;
    milestone.status = "planned";
    delete milestone.payoutDraftId;
  }
  return next;
}

export function listGrantMilestoneRevisions(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
): GrantMilestoneRevision[] {
  const index = findGrantIndex(register, activeTreasury, grantId);
  const milestone = register[activeTreasury][index].milestones.find(
    (item) => item.id === milestoneId,
  );
  if (!milestone) throw new Error("Milestone not found for the grant.");
  return (milestone.revisions ?? []).map((revision) => ({ ...revision }));
}

/** #1153: record acceptance or requested changes against one specific revision. */
export function recordGrantRevisionReviewDecision(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  revisionId: string,
  decision: GrantReviewDecision,
  decidedAt?: string,
): GrantReviewResult {
  required(revisionId, "A revision ID is required to record a review decision.");
  if (!isReviewDecision(decision)) throw new Error("Use a valid review decision.");
  if (decidedAt !== undefined) timestamp(decidedAt);

  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const milestone = next[activeTreasury][index].milestones.find(
    (item) => item.id === milestoneId,
  );
  if (!milestone) throw new Error("Milestone not found for the grant.");
  if (milestone.status === "paid") throw new Error("Paid milestones are final.");

  const revisions = milestone.revisions ?? [];
  if (revisions.length === 0) {
    throw new Error("Record a deliverable revision before reviewing a milestone.");
  }
  if (!revisions.some((item) => item.id === revisionId)) {
    throw new Error("Review must reference a recorded revision.");
  }
  if (revisions[revisions.length - 1].id !== revisionId) {
    throw new Error("A replacement revision requires fresh review.");
  }

  milestone.status = decision === "accept" ? "accepted" : "planned";
  const review: GrantMilestoneReview = { revisionId, decision };
  if (decidedAt !== undefined) review.decidedAt = decidedAt;
  milestone.review = review;
  delete milestone.payoutDraftId;
  return {
    register: next,
    milestone: { ...milestone },
    authorizesTransfer: false,
  };
}

/**
 * Backwards-compatible review entry point. When revisions exist, the decision
 * applies to the latest one; otherwise it records a decision on an unreviewed
 * milestone. Either way a review never authorizes a transfer.
 */
export function recordGrantReviewDecision(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  decision: GrantReviewDecision,
): GrantReviewResult {
  if (!isReviewDecision(decision)) throw new Error("Use a valid review decision.");
  const index = findGrantIndex(register, activeTreasury, grantId);
  const milestone = register[activeTreasury][index].milestones.find((item) => item.id === milestoneId);
  if (!milestone) throw new Error("Milestone not found for the grant.");
  const revisions = milestone.revisions ?? [];
  if (revisions.length > 0) {
    return recordGrantRevisionReviewDecision(
      register,
      activeTreasury,
      grantId,
      milestoneId,
      revisions[revisions.length - 1].id,
      decision,
    );
  }

  const next = cloneRegister(register);
  const target = next[activeTreasury][index].milestones.find(
    (item) => item.id === milestoneId,
  )!;
  if (target.status === "paid") throw new Error("Paid milestones are final.");
  target.status = decision === "accept" ? "accepted" : "planned";
  target.review = { decision };
  delete target.payoutDraftId;
  return {
    register: next,
    milestone: { ...target },
    authorizesTransfer: false,
  };
}

/** Link a pending payment so a second payout draft can be blocked. */
export function linkGrantMilestonePendingPayment(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  paymentId: string,
): GrantRegister {
  required(paymentId, "A pending payment ID is required.");
  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const milestone = next[activeTreasury][index].milestones.find(
    (item) => item.id === milestoneId,
  );
  if (!milestone) throw new Error("Milestone not found for the grant.");
  if (milestone.pendingPaymentId && milestone.pendingPaymentId !== paymentId) {
    throw new Error("A different pending payment is already linked to this milestone.");
  }
  milestone.pendingPaymentId = paymentId;
  return next;
}

/** #1154: copy accepted review terms into a payout draft for the proposal form. */
export function prepareGrantMilestonePayoutDraft(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  draftId: string,
): GrantPayoutDraftResult {
  required(draftId, "A payout draft ID is required.");
  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const grant = next[activeTreasury][index];
  const milestone = grant.milestones.find((item) => item.id === milestoneId);
  if (!milestone) throw new Error("Milestone not found for the grant.");
  if (milestone.status !== "accepted") {
    throw new Error("Only accepted milestones can be prepared for payout.");
  }
  if (milestone.pendingPaymentId) {
    throw new Error("A milestone with a linked pending payment cannot have a second draft.");
  }
  if (milestone.payoutDraftId) {
    throw new Error("A payout draft already exists for this milestone.");
  }
  const review = milestone.review;
  if (!review || review.decision !== "accept") {
    throw new Error("Only accepted review terms can be copied into a payout draft.");
  }
  const revisions = milestone.revisions ?? [];
  if (revisions.length > 0) {
    const latest = revisions[revisions.length - 1];
    if (review.revisionId && review.revisionId !== latest.id) {
      throw new Error("A replacement revision requires fresh review.");
    }
  }

  const draft: GrantPayoutDraft = {
    id: draftId.trim(),
    grantId: grant.id,
    milestoneId: milestone.id,
    treasury: activeTreasury,
    to: grant.beneficiary,
    token: grant.token,
    amount: milestone.amount,
    description: `Grant ${grant.id} milestone ${milestone.id} payout`,
    acceptedRevisionId: review.revisionId,
    authorizesTransfer: false,
  };
  milestone.payoutDraftId = draft.id;
  return { register: next, draft, authorizesTransfer: false };
}

export function recordGrantMilestonePayment(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  executedTransferId: string,
): GrantRegister {
  required(executedTransferId, "An executed transfer ID is required to mark a milestone paid.");
  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const grant = next[activeTreasury][index];
  const milestone = grant.milestones.find((item) => item.id === milestoneId);
  if (!milestone) throw new Error("Milestone not found for the grant.");
  if (milestone.status === "paid") throw new Error("Milestone has already been paid.");
  if (milestone.status !== "accepted") {
    throw new Error("Only accepted milestones with an executed transfer can be marked paid.");
  }
  milestone.status = "paid";
  delete milestone.payoutDraftId;
  delete milestone.pendingPaymentId;
  return next;
}

export function summarizeGrant(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
): GrantSummary {
  const index = findGrantIndex(register, activeTreasury, grantId);
  const grant = register[activeTreasury][index];
  const limit = parseUnits(grant.awardLimit);
  let allocated = 0n;
  let planned = 0n;
  let accepted = 0n;
  let paid = 0n;
  for (const milestone of grant.milestones) {
    const amount = parseUnits(milestone.amount);
    allocated += amount;
    if (milestone.status === "planned") planned += amount;
    else if (milestone.status === "accepted") accepted += amount;
    else paid += amount;
  }
  return {
    awardLimit: formatUnits(limit),
    allocated: formatUnits(allocated),
    unallocated: formatUnits(limit - allocated),
    planned: formatUnits(planned),
    accepted: formatUnits(accepted),
    paid: formatUnits(paid),
  };
}

/** Synthetic fixtures: no live treasury, wallet, or network access is needed. */
export const syntheticGrantAgreementFixtures: GrantAgreement[] = [
  {
    id: "grant-deliverables",
    treasury: "GSYNTHETICTREASURY",
    beneficiary: "GBENEFICIARYDELIVERABLES",
    token: "USDC",
    awardLimit: "1000",
    startDate: "2026-01-01",
    endDate: "2027-12-31",
    milestones: [
      { id: "late", dueDate: "2026-02-01", amount: "100", status: "planned" },
      {
        id: "accepted",
        dueDate: "2026-05-01",
        amount: "200",
        status: "accepted",
        revisions: [
          { id: "rev-1", reference: "ipfs://prototype", recordedAt: "2026-04-28T10:00:00Z" },
        ],
        review: { revisionId: "rev-1", decision: "accept" },
      },
      { id: "future", dueDate: "2027-01-01", amount: "300", status: "planned" },
    ],
  },
  {
    id: "grant-paid",
    treasury: "GSYNTHETICTREASURY",
    beneficiary: "GBENEFICIARYPAID",
    token: "USDC",
    awardLimit: "500",
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    milestones: [
      {
        id: "finished",
        dueDate: "2026-03-01",
        amount: "500",
        status: "paid",
        revisions: [
          { id: "rev-1", reference: "ipfs://final-report", recordedAt: "2026-02-25T10:00:00Z" },
        ],
        review: { revisionId: "rev-1", decision: "accept" },
      },
    ],
  },
];

export function createSyntheticGrantRegister(
  activeTreasury = "GSYNTHETICTREASURY",
): GrantRegister {
  let register = createGrantRegister();
  for (const grant of syntheticGrantAgreementFixtures) {
    register = addGrantAgreement(register, activeTreasury, { ...grant, treasury: activeTreasury });
  }
  return register;
}
