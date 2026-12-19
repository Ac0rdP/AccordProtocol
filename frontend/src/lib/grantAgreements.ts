export type GrantMilestoneStatus = "planned" | "accepted" | "paid";

export type GrantMilestone = {
  id: string;
  dueDate: string;
  amount: string;
  status: GrantMilestoneStatus;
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

export type GrantReviewDecision = "accept" | "reject";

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

export function recordGrantReviewDecision(
  register: GrantRegister,
  activeTreasury: string,
  grantId: string,
  milestoneId: string,
  decision: GrantReviewDecision,
): GrantReviewResult {
  const index = findGrantIndex(register, activeTreasury, grantId);
  const next = cloneRegister(register);
  const grant = next[activeTreasury][index];
  const milestone = grant.milestones.find((item) => item.id === milestoneId);
  if (!milestone) throw new Error("Milestone not found for the grant.");
  if (milestone.status === "paid") throw new Error("Paid milestones are final.");
  milestone.status = decision === "accept" ? "accepted" : "planned";
  return {
    register: next,
    milestone: { ...milestone },
    authorizesTransfer: false,
  };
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
