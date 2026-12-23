/**
 * Isolated practice treasury session (issue #1259 and friends).
 *
 * Lets a new owner practice the propose/approve/execute workflow against
 * deterministic fictional accounts, with its own storage separate from any
 * real wallet preference. This module never imports a Stellar RPC/signing
 * client of any kind — it only ever mutates the small in-memory/local-storage
 * model below, so a live network call or a real signature request is
 * structurally impossible from here, not just avoided by convention.
 */

export const PRACTICE_BANNER_TEXT =
  "Practice mode — deterministic fictional accounts only. No real funds, signatures, or network calls.";

/** Storage key for practice-session progress. Deliberately distinct from
 * any key a real wallet preference (address book, active contract id, role
 * assignments, ...) is stored under, so resetting practice mode can never
 * touch them. */
export const PRACTICE_STORAGE_KEY = "accord_practice_session";

export interface PracticeOwner {
  address: string;
  weight: number;
}

/** Deterministic fictional owners — never a real wallet address. */
export const PRACTICE_OWNERS: readonly PracticeOwner[] = [
  { address: "GPRACTICEOWNERA00000000000000000000000000000000000001", weight: 2 },
  { address: "GPRACTICEOWNERB00000000000000000000000000000000000002", weight: 1 },
  { address: "GPRACTICEOWNERC00000000000000000000000000000000000003", weight: 1 },
];

export const PRACTICE_THRESHOLD = 2;

export type PracticeProposalStatus = "Pending" | "Ready" | "Executed";

export interface PracticeProposal {
  id: number;
  proposer: string;
  description: string;
  approvals: Record<string, number>;
  approvalWeight: number;
  status: PracticeProposalStatus;
}

export interface PracticeSessionState {
  owners: readonly PracticeOwner[];
  threshold: number;
  nextProposalId: number;
  proposals: PracticeProposal[];
  completedExerciseIds: string[];
  missedChecks: Array<{ exerciseId: string; reason: string }>;
}

function totalWeight(owners: readonly PracticeOwner[]): number {
  return owners.reduce((sum, o) => sum + o.weight, 0);
}

export function createPracticeSessionState(
  owners: readonly PracticeOwner[] = PRACTICE_OWNERS,
  threshold: number = PRACTICE_THRESHOLD,
): PracticeSessionState {
  if (owners.length === 0) {
    throw new Error("A practice session needs at least one owner.");
  }
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > totalWeight(owners)) {
    throw new Error("threshold must be an integer between 1 and the total owner weight.");
  }
  return {
    owners,
    threshold,
    nextProposalId: 1,
    proposals: [],
    completedExerciseIds: [],
    missedChecks: [],
  };
}

function ownerWeight(state: PracticeSessionState, address: string): number | null {
  const owner = state.owners.find((o) => o.address === address);
  return owner ? owner.weight : null;
}

function findProposal(state: PracticeSessionState, id: number): PracticeProposal {
  const proposal = state.proposals.find((p) => p.id === id);
  if (!proposal) throw new Error(`Practice proposal ${id} not found.`);
  return proposal;
}

/** Proposes a transfer. Any owner may propose — mirrors the real contract,
 * where there is no separate "proposer" access level. */
export function proposeInPractice(
  state: PracticeSessionState,
  proposer: string,
  description: string,
): PracticeProposal {
  if (ownerWeight(state, proposer) === null) {
    throw new Error(`${proposer} is not an owner of this practice session.`);
  }
  const proposal: PracticeProposal = {
    id: state.nextProposalId++,
    proposer,
    description,
    approvals: {},
    approvalWeight: 0,
    status: "Pending",
  };
  state.proposals.push(proposal);
  return proposal;
}

export function approveInPractice(state: PracticeSessionState, approver: string, proposalId: number): void {
  const weight = ownerWeight(state, approver);
  if (weight === null) throw new Error(`${approver} is not an owner of this practice session.`);
  const proposal = findProposal(state, proposalId);
  if (proposal.status === "Executed") throw new Error("Cannot approve an already-executed proposal.");
  if (proposal.approvals[approver] !== undefined) throw new Error(`${approver} already approved this proposal.`);

  proposal.approvals[approver] = weight;
  proposal.approvalWeight += weight;
  if (proposal.approvalWeight >= state.threshold) {
    proposal.status = "Ready";
  }
}

export function executeInPractice(state: PracticeSessionState, executor: string, proposalId: number): void {
  if (ownerWeight(state, executor) === null) {
    throw new Error(`${executor} is not an owner of this practice session.`);
  }
  const proposal = findProposal(state, proposalId);
  if (proposal.status !== "Ready") {
    throw new Error(`Proposal ${proposalId} is not ready for execution (status: ${proposal.status}).`);
  }
  proposal.status = "Executed";
}

// ── Role-specific action availability (issue #1266) ─────────────────────

export interface PracticeActionAvailability {
  available: boolean;
  /** Present whenever `available` is false — explains why to show in the UI. */
  reason?: string;
}

export interface PracticeProposalActions {
  propose: PracticeActionAvailability;
  approve: PracticeActionAvailability;
  revoke: PracticeActionAvailability;
  execute: PracticeActionAvailability;
}

/**
 * Describes, for one address and one proposal, which of the four lifecycle
 * actions are currently available — and why not, for the ones that aren't.
 * Every owner can act in every one of these capacities (there is no
 * separate "approver-only" or "executor-only" owner), so switching roles
 * means switching which capacity the *same* address is using right now,
 * not switching accounts.
 */
export function describePracticeProposalActions(
  state: PracticeSessionState,
  address: string,
  proposalId: number,
): PracticeProposalActions {
  const isOwner = ownerWeight(state, address) !== null;
  if (!isOwner) {
    const notOwner = { available: false, reason: `${address} is not an owner of this practice session.` };
    return { propose: notOwner, approve: notOwner, revoke: notOwner, execute: notOwner };
  }

  const proposal = state.proposals.find((p) => p.id === proposalId) ?? null;

  const propose: PracticeActionAvailability = { available: true };

  if (!proposal) {
    const noProposal = { available: false, reason: `Proposal ${proposalId} does not exist yet.` };
    return { propose, approve: noProposal, revoke: noProposal, execute: noProposal };
  }

  const hasApproved = proposal.approvals[address] !== undefined;

  const approve: PracticeActionAvailability =
    proposal.status === "Executed"
      ? { available: false, reason: "This proposal has already been executed." }
      : hasApproved
        ? { available: false, reason: `${address} has already approved this proposal.` }
        : { available: true };

  const revoke: PracticeActionAvailability =
    proposal.status === "Executed"
      ? { available: false, reason: "This proposal has already been executed." }
      : !hasApproved
        ? { available: false, reason: `${address} has not approved this proposal yet, so there is nothing to revoke.` }
        : { available: true };

  const execute: PracticeActionAvailability =
    proposal.status === "Executed"
      ? { available: false, reason: "This proposal has already been executed." }
      : proposal.status === "Pending"
        ? {
            available: false,
            reason: `Not enough approval weight yet (${proposal.approvalWeight}/${state.threshold}).`,
          }
        : { available: true };

  return { propose, approve, revoke, execute };
}

// ── Session isolation and recap (issues #1259, #1267) ───────────────────

interface PersistedPracticeProgress {
  completedExerciseIds: string[];
  missedChecks: Array<{ exerciseId: string; reason: string }>;
}

function readPersistedProgress(): PersistedPracticeProgress {
  try {
    const raw = window.localStorage.getItem(PRACTICE_STORAGE_KEY);
    if (!raw) return { completedExerciseIds: [], missedChecks: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedPracticeProgress>;
    return {
      completedExerciseIds: Array.isArray(parsed.completedExerciseIds) ? parsed.completedExerciseIds : [],
      missedChecks: Array.isArray(parsed.missedChecks) ? parsed.missedChecks : [],
    };
  } catch {
    return { completedExerciseIds: [], missedChecks: [] };
  }
}

function persistProgress(progress: PersistedPracticeProgress): void {
  try {
    window.localStorage.setItem(PRACTICE_STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // localStorage might be unavailable or throw in restricted environments.
  }
}

/** Records the outcome of one exercise attempt against persisted practice progress. */
export function recordPracticeExerciseResult(exerciseId: string, passed: boolean, reason?: string): void {
  const progress = readPersistedProgress();
  if (passed) {
    if (!progress.completedExerciseIds.includes(exerciseId)) {
      progress.completedExerciseIds.push(exerciseId);
    }
    progress.missedChecks = progress.missedChecks.filter((m) => m.exerciseId !== exerciseId);
  } else {
    progress.missedChecks = progress.missedChecks.filter((m) => m.exerciseId !== exerciseId);
    progress.missedChecks.push({ exerciseId, reason: reason ?? "Check did not pass." });
  }
  persistProgress(progress);
}

export interface PracticeRecap {
  completedExerciseIds: string[];
  missedChecks: Array<{ exerciseId: string; reason: string }>;
}

/** Lists completed exercises and missed checks recorded so far, locally. */
export function getPracticeRecap(): PracticeRecap {
  const progress = readPersistedProgress();
  return { completedExerciseIds: [...progress.completedExerciseIds], missedChecks: [...progress.missedChecks] };
}

/** Resets only practice-session progress. Never touches any other storage key. */
export function resetPracticeSession(): void {
  try {
    window.localStorage.removeItem(PRACTICE_STORAGE_KEY);
  } catch {
    // localStorage might be unavailable or throw in restricted environments.
  }
}
