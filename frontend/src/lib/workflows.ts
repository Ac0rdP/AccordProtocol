import type { Delegation, Owner, Proposal, RecurringPayment, Role } from "../types/accord";

export type WebhookTargetType = "zapier" | "generic";

export type WorkflowTriggerEvent =
  | "proposal.created"
  | "proposal.approved"
  | "proposal.executed"
  | "treasury.disbursed"
  | "alert.fired";

export const WORKFLOW_TRIGGERS: Array<{ event: WorkflowTriggerEvent; label: string }> = [
  { event: "proposal.created", label: "Proposal created" },
  { event: "proposal.approved", label: "Proposal approved" },
  { event: "proposal.executed", label: "Proposal executed" },
  { event: "treasury.disbursed", label: "Treasury disbursed" },
  { event: "alert.fired", label: "Alert rule fired" },
];

export type WorkflowWebhook = {
  id: number;
  network: string;
  contractId: string;
  name: string;
  targetType: WebhookTargetType;
  url: string;
  events: WorkflowTriggerEvent[];
  enabled: boolean;
  createdAt: string;
};

export type CreateWebhookDraft = {
  name: string;
  targetType: WebhookTargetType;
  url: string;
  events: WorkflowTriggerEvent[];
};

const PRIVATE_HOST_RE = /^(localhost|127\.0\.0\.1|::1|10\.|192\.168\.|169\.254\.)/i;

export function isValidWebhookUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://") || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !PRIVATE_HOST_RE.test(parsed.hostname) &&
      !parsed.hostname.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function validateWebhookDraft(draft: CreateWebhookDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = draft.name.trim();
  if (!name || name.length > 80) {
    errors.name = "Webhook name must be between 1 and 80 characters.";
  }
  if (!isValidWebhookUrl(draft.url)) {
    errors.url = "Webhook URL must be a public https:// endpoint.";
  }
  if (draft.events.length === 0) {
    errors.events = "Select at least one trigger event.";
  }
  return errors;
}

function apiBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, "") ?? "";
}

export async function listWorkflowWebhooks(
  contractId: string,
  network = "testnet",
): Promise<WorkflowWebhook[]> {
  const base = apiBaseUrl();
  if (!base) return [];
  const params = new URLSearchParams({ contractId, network });
  const res = await fetch(`${base}/workflows/webhooks?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`Failed to load workflow webhooks (${res.status})`);
  }
  const data = (await res.json()) as { items?: WorkflowWebhook[] };
  return data.items ?? [];
}

export async function createWorkflowWebhook(
  contractId: string,
  network: string,
  draft: CreateWebhookDraft,
  adminToken?: string,
): Promise<WorkflowWebhook> {
  const base = apiBaseUrl();
  if (!base) {
    throw new Error("Analytics API base URL is not configured.");
  }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }
  const params = new URLSearchParams({ contractId, network });
  const res = await fetch(`${base}/workflows/webhooks?${params.toString()}`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: draft.name.trim(),
      targetType: draft.targetType,
      url: draft.url.trim(),
      events: draft.events,
    }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as
      | { error?: { message?: string } }
      | null;
    throw new Error(errBody?.error?.message ?? `Failed to create webhook (${res.status})`);
  }
  return (await res.json()) as WorkflowWebhook;
}

export async function deleteWorkflowWebhook(
  id: number,
  contractId: string,
  network: string,
  adminToken?: string,
): Promise<void> {
  const base = apiBaseUrl();
  if (!base) {
    throw new Error("Analytics API base URL is not configured.");
  }
  const headers: Record<string, string> = {};
  if (adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }
  const params = new URLSearchParams({ contractId, network });
  const res = await fetch(`${base}/workflows/webhooks/${id}?${params.toString()}`, {
    method: "DELETE",
    headers,
  });
  if (!res.ok) {
    throw new Error(`Failed to delete webhook (${res.status})`);
  }
}

export type OwnerInvolvement = "proposer" | "approver" | "both";

/**
 * #1240 — open proposals where the departing owner is the proposer and/or
 * an approver. Each matching proposal is returned exactly once, even when
 * both roles apply (involvement is reported as "both" in that case).
 */
export function getOpenProposalsForDepartingOwner(
  proposals: Proposal[],
  departingAddress: string,
): Array<{ proposal: Proposal; involvement: OwnerInvolvement }> {
  const results: Array<{ proposal: Proposal; involvement: OwnerInvolvement }> = [];
  for (const proposal of proposals) {
    if (proposal.status !== "pending") continue;
    const isProposer = proposal.proposer === departingAddress;
    const isApprover = proposal.approverAddresses.includes(departingAddress);
    if (!isProposer && !isApprover) continue;
    results.push({
      proposal,
      involvement: isProposer && isApprover ? "both" : isProposer ? "proposer" : "approver",
    });
  }
  return results;
}

export type HandoverTask = {
  id: string;
  label: string;
  ownerAddress?: string;
  dueDate?: string;
  done: boolean;
};

export type HandoverChecklist = {
  treasuryId: string;
  departingAddress: string;
  targetDate: string;
  tasks: HandoverTask[];
};

/**
 * #1244 — attach an owner and due date to a handover task. Returns a
 * warning (not an error — the checklist is still saved) when the task is
 * assigned to the departing owner, since that assignee won't be around to
 * finish it.
 */
export function assignHandoverTask(
  checklist: HandoverChecklist,
  taskId: string,
  assignee: { ownerAddress: string; dueDate: string },
): { checklist: HandoverChecklist; warning?: string } {
  const tasks = checklist.tasks.map((task) =>
    task.id === taskId
      ? { ...task, ownerAddress: assignee.ownerAddress, dueDate: assignee.dueDate }
      : task,
  );
  const warning =
    assignee.ownerAddress === checklist.departingAddress
      ? "This task is assigned to the departing owner."
      : undefined;
  return { checklist: { ...checklist, tasks }, warning };
}

/** #1244 — an unfinished task past its due date. */
export function isHandoverTaskOverdue(task: HandoverTask, now: Date = new Date()): boolean {
  if (task.done || !task.dueDate) return false;
  return new Date(task.dueDate).getTime() < now.getTime();
}

export type RecurringInvolvement = "creator" | "recipient";

/**
 * #1243 — recurring payment schedules created by, or paying, the departing
 * address. An unresolvable creator/recipient is simply omitted rather than
 * guessed, so "unknown creator" is never confused with "no matches".
 */
export function getRecurringPaymentsForDepartingOwner(
  schedules: RecurringPayment[],
  departingAddress: string,
): Array<{ schedule: RecurringPayment; involvement: RecurringInvolvement }> {
  const results: Array<{ schedule: RecurringPayment; involvement: RecurringInvolvement }> = [];
  for (const schedule of schedules) {
    if (schedule.status !== "active" && schedule.status !== "paused") continue;
    if (schedule.proposer === departingAddress) {
      results.push({ schedule, involvement: "creator" });
    } else if (schedule.recipient === departingAddress) {
      results.push({ schedule, involvement: "recipient" });
    }
  }
  return results;
}

export type HandoverStep =
  | { type: "add_owner"; address: string; weight: number }
  | { type: "grant_role"; address: string; role: Role }
  | { type: "change_threshold"; threshold: number }
  | { type: "remove_owner"; address: string };

export type HandoverPlanResult = {
  valid: boolean;
  error?: string;
};

/**
 * #1245 — simulate a sequence-replacement handover plan (add a successor,
 * grant its role, adjust the threshold, remove the departing owner)
 * without ever submitting anything on-chain. Rejects any plan where an
 * intermediate step would leave the threshold unreachable given the
 * owners' total weight at that point in the sequence.
 */
export function simulateHandoverPlan(
  owners: Array<{ address: string; weight: number }>,
  threshold: number,
  steps: HandoverStep[],
): HandoverPlanResult {
  let currentOwners = owners.map((owner) => ({ ...owner }));
  let currentThreshold = threshold;

  for (const step of steps) {
    if (step.type === "add_owner") {
      currentOwners.push({ address: step.address, weight: step.weight });
    } else if (step.type === "change_threshold") {
      currentThreshold = step.threshold;
    } else if (step.type === "remove_owner") {
      currentOwners = currentOwners.filter((owner) => owner.address !== step.address);
    }
    // grant_role does not affect quorum weight.

    const totalWeight = currentOwners.reduce((sum, owner) => sum + owner.weight, 0);
    if (currentThreshold > totalWeight) {
      return {
        valid: false,
        error: `Step "${step.type}" leaves the threshold (${currentThreshold}) unreachable against total weight (${totalWeight}).`,
      };
    }
  }

  return { valid: true };
}

export async function testWorkflowWebhook(
  id: number,
  contractId: string,
  network: string,
  adminToken?: string,
): Promise<{ eventType: string; dispatched: boolean }> {
  const base = apiBaseUrl();
  if (!base) {
    throw new Error("Analytics API base URL is not configured.");
  }
  const headers: Record<string, string> = {};
  if (adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }
  const params = new URLSearchParams({ contractId, network });
  const res = await fetch(`${base}/workflows/webhooks/${id}/test?${params.toString()}`, {
    method: "POST",
    headers,
  });
  if (!res.ok) {
    throw new Error(`Failed to send test trigger (${res.status})`);
  }
  return (await res.json()) as { eventType: string; dispatched: boolean };
}

// ─── Treasury handover (#1246, #1247, #1248) ────────────────────────────────
// Pure helpers only: nothing here submits a governance change or touches a
// wallet. Every function is scoped to a single treasury (`contractId`).

export type HandoverMembership = Record<string, number>;

export type HandoverPlanTaskStatus = "open" | "done" | "blocked";

export type HandoverPlanTask = {
  id: string;
  title: string;
  status: HandoverPlanTaskStatus;
  /** Public proposal id this task references, if any. */
  proposalId?: number;
  /** Private; never exported. */
  privateNote?: string;
  /** Local-only contact alias; never exported. */
  contactAlias?: string;
};

export type HandoverPlan = {
  network: string;
  contractId: string;
  /** Source membership and weights captured when the plan was previewed. */
  sourceMembership: HandoverMembership;
  tasks: HandoverPlanTask[];
};

export type HandoverDiff = {
  added: string[];
  removed: string[];
  weightChanged: Array<{ address: string; from: number; to: number }>;
};

export type StaleHandoverResult =
  | { stale: false }
  | { stale: true; reason: "treasury-mismatch" }
  | { stale: true; reason: "membership-changed"; diff: HandoverDiff };

/** Compares the plan's captured membership/weights with live state on reopen. */
export function diffHandoverMembership(
  source: HandoverMembership,
  live: HandoverMembership,
): HandoverDiff {
  const added = Object.keys(live).filter((a) => !(a in source)).sort();
  const removed = Object.keys(source).filter((a) => !(a in live)).sort();
  const weightChanged = Object.keys(source)
    .filter((a) => a in live && source[a] !== live[a])
    .sort()
    .map((address) => ({ address, from: source[address], to: live[address] }));
  return { added, removed, weightChanged };
}

export function detectStaleHandoverPlan(
  plan: HandoverPlan,
  live: { contractId: string; membership: HandoverMembership },
): StaleHandoverResult {
  if (plan.contractId !== live.contractId) {
    return { stale: true, reason: "treasury-mismatch" };
  }
  const diff = diffHandoverMembership(plan.sourceMembership, live.membership);
  if (diff.added.length || diff.removed.length || diff.weightChanged.length) {
    return { stale: true, reason: "membership-changed", diff };
  }
  return { stale: false };
}

/** A stale plan needs a refreshed preview before it can be used again. */
export function requiresRefreshedPreview(result: StaleHandoverResult): boolean {
  return result.stale;
}

export type CheckResult<T> = { ok: true; value: T } | { ok: false; error: string };

export type DepartureCheck = {
  id: "membership" | "dependencies";
  status: "complete" | "open";
  detail: string;
};

/**
 * Verifies a departure from fresh reads. A failed read never counts as
 * complete: the check stays open.
 */
export function verifyDepartureCompletion(input: {
  departingAddress: string;
  membership: CheckResult<HandoverMembership>;
  /** Addresses of items still depending on the departing owner. */
  dependencies: CheckResult<string[]>;
}): DepartureCheck[] {
  const checks: DepartureCheck[] = [];
  if (!input.membership.ok) {
    checks.push({ id: "membership", status: "open", detail: `Read failed: ${input.membership.error}` });
  } else if (input.departingAddress in input.membership.value) {
    checks.push({ id: "membership", status: "open", detail: "Departing owner is still a member." });
  } else {
    checks.push({ id: "membership", status: "complete", detail: "Departing owner is no longer a member." });
  }
  if (!input.dependencies.ok) {
    checks.push({ id: "dependencies", status: "open", detail: `Read failed: ${input.dependencies.error}` });
  } else if (input.dependencies.value.length > 0) {
    checks.push({
      id: "dependencies",
      status: "open",
      detail: `${input.dependencies.value.length} dependency(ies) remain.`,
    });
  } else {
    checks.push({ id: "dependencies", status: "complete", detail: "No remaining dependencies." });
  }
  return checks;
}

export type SanitizedHandoverChecklist = {
  network: string;
  contractId: string;
  tasks: Array<{ id: string; title: string; status: HandoverPlanTaskStatus; proposalId?: number }>;
};

/** Exports task status and public proposal references only. */
export function exportSanitizedHandoverChecklist(plan: HandoverPlan): SanitizedHandoverChecklist {
  return {
    network: plan.network,
    contractId: plan.contractId,
    tasks: plan.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      ...(t.proposalId !== undefined ? { proposalId: t.proposalId } : {}),
    })),
  };
}

export type DepartureChecklist = {
  treasuryId: string;
  outgoingAddress: string;
  targetDate: string;
};

function departureChecklistKey(treasuryId: string, walletAddress: string): string {
  return `accord.departure.${treasuryId}.${walletAddress}`;
}

/** #1239 — capture outgoing address, treasury and target date locally (never submitted). */
export function saveDepartureChecklist(walletAddress: string, checklist: DepartureChecklist): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(
    departureChecklistKey(checklist.treasuryId, walletAddress),
    JSON.stringify(checklist),
  );
}

/** #1239 — reload the checklist for this treasury + wallet, so switching wallets reloads the right one. */
export function loadDepartureChecklist(
  treasuryId: string,
  walletAddress: string,
): DepartureChecklist | null {
  if (typeof localStorage === "undefined") return null;
  const raw = localStorage.getItem(departureChecklistKey(treasuryId, walletAddress));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DepartureChecklist;
  } catch {
    return null;
  }
}

/**
 * #1241 — active incoming and outgoing delegations touching the departing
 * address, with expiry dates. Already-expired or inactive delegations are
 * excluded.
 */
export function getDelegationDependencies(
  delegations: Delegation[],
  departingAddress: string,
  now: number = Math.floor(Date.now() / 1000),
): { incoming: Delegation[]; outgoing: Delegation[] } {
  const live = delegations.filter((d) => d.active && d.expiryTs > now);
  return {
    incoming: live.filter((d) => d.delegate === departingAddress),
    outgoing: live.filter((d) => d.delegator === departingAddress),
  };
}

/**
 * #1242 — remaining holders per role once the departing owner leaves, and
 * the roles that would lose their last holder (flagged even when quorum
 * stays reachable).
 */
export function previewRoleGaps(
  owners: Owner[],
  departingAddress: string,
): { remaining: Partial<Record<Role, number>>; gaps: Role[] } {
  const remaining: Partial<Record<Role, number>> = {};
  const before = new Set<Role>();
  for (const owner of owners) {
    const leaving = (owner.fullAddress || owner.address) === departingAddress;
    for (const role of owner.roles) {
      before.add(role);
      remaining[role] = (remaining[role] ?? 0) + (leaving ? 0 : 1);
    }
  }
  const gaps = [...before].filter((role) => remaining[role] === 0);
  return { remaining, gaps };
}
