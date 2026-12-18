/**
 * Contributor-authored practice exercises (issue #1268).
 *
 * An exercise scripts a sequence of practice-session actions and then
 * checks an expected outcome. `validateExercise` is the CI-facing check: it
 * catches a missing owner, an action referencing an address that isn't one
 * of the exercise's own owners, and an expected outcome that the scripted
 * actions can never actually reach — before the exercise is ever shown to a
 * contributor.
 */

import {
  approveInPractice,
  createPracticeSessionState,
  executeInPractice,
  proposeInPractice,
  type PracticeOwner,
  type PracticeSessionState,
} from "./practiceSession";

export interface PracticeExerciseStep {
  action: "propose" | "approve" | "execute";
  address: string;
  /** Required for "propose"; ignored otherwise. */
  description?: string;
  /** Required for "approve"/"execute"; ignored for "propose". */
  proposalId?: number;
}

export interface PracticeExercise {
  id: string;
  title: string;
  owners: readonly PracticeOwner[];
  threshold: number;
  steps: PracticeExerciseStep[];
  /** Must hold after every step in `steps` has run, in order. */
  expectedOutcome: (state: PracticeSessionState) => boolean;
  expectedOutcomeDescription: string;
}

export type ExerciseValidationIssue =
  | { code: "MISSING_OWNERS" }
  | { code: "INVALID_THRESHOLD" }
  | { code: "INVALID_REFERENCE"; step: number; address: string }
  | { code: "STEP_FAILED"; step: number; message: string }
  | { code: "UNREACHABLE_OUTCOME" };

export interface ExerciseValidationResult {
  ok: boolean;
  issues: ExerciseValidationIssue[];
}

/**
 * Runs an exercise's own scripted steps against a fresh practice session and
 * reports every structural problem found — a missing owner, a step that
 * references an address outside the exercise's own owner list, a step that
 * fails when run, or an expected outcome that the steps never actually
 * reach. Never throws: every failure mode is reported in `issues`.
 */
export function validateExercise(exercise: PracticeExercise): ExerciseValidationResult {
  const issues: ExerciseValidationIssue[] = [];

  if (!exercise.owners || exercise.owners.length === 0) {
    issues.push({ code: "MISSING_OWNERS" });
    return { ok: false, issues };
  }

  const totalWeight = exercise.owners.reduce((sum, o) => sum + o.weight, 0);
  if (!Number.isInteger(exercise.threshold) || exercise.threshold < 1 || exercise.threshold > totalWeight) {
    issues.push({ code: "INVALID_THRESHOLD" });
    return { ok: false, issues };
  }

  const ownerAddresses = new Set(exercise.owners.map((o) => o.address));
  let state: PracticeSessionState;
  try {
    state = createPracticeSessionState(exercise.owners, exercise.threshold);
  } catch {
    issues.push({ code: "INVALID_THRESHOLD" });
    return { ok: false, issues };
  }

  exercise.steps.forEach((step, index) => {
    if (!ownerAddresses.has(step.address)) {
      issues.push({ code: "INVALID_REFERENCE", step: index, address: step.address });
    }
  });
  if (issues.length > 0) return { ok: false, issues };

  for (let index = 0; index < exercise.steps.length; index++) {
    const step = exercise.steps[index];
    try {
      if (step.action === "propose") {
        proposeInPractice(state, step.address, step.description ?? "Practice proposal");
      } else if (step.action === "approve") {
        approveInPractice(state, step.address, step.proposalId ?? 1);
      } else {
        executeInPractice(state, step.address, step.proposalId ?? 1);
      }
    } catch (error) {
      issues.push({
        step: index,
        code: "STEP_FAILED",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  if (!exercise.expectedOutcome(state)) {
    issues.push({ code: "UNREACHABLE_OUTCOME" });
    return { ok: false, issues };
  }

  return { ok: true, issues: [] };
}

const OWNER_A: PracticeOwner = { address: "GPRACTICEOWNERA00000000000000000000000000000000000001", weight: 2 };
const OWNER_B: PracticeOwner = { address: "GPRACTICEOWNERB00000000000000000000000000000000000002", weight: 1 };
const OWNER_C: PracticeOwner = { address: "GPRACTICEOWNERC00000000000000000000000000000000000003", weight: 1 };

/**
 * Real, contributor-facing exercises. Every one of these must pass
 * `validateExercise` — enforced by this module's own test suite, which is
 * the "CI check" the issue asks for.
 */
export const PRACTICE_EXERCISES: PracticeExercise[] = [
  {
    id: "propose-and-self-approve",
    title: "Propose a transfer and approve your own proposal",
    owners: [OWNER_A, OWNER_B, OWNER_C],
    threshold: 2,
    steps: [
      { action: "propose", address: OWNER_A.address, description: "Pay the contractor invoice" },
      { action: "approve", address: OWNER_A.address, proposalId: 1 },
    ],
    expectedOutcome: (state) => state.proposals[0]?.status === "Ready",
    expectedOutcomeDescription:
      "The proposal reaches Ready as soon as the proposer's own weight (2) meets the threshold (2).",
  },
  {
    id: "combined-role-propose-approve-execute",
    title: "Propose, approve, and execute as the same owner",
    owners: [OWNER_A, OWNER_B, OWNER_C],
    threshold: 2,
    steps: [
      { action: "propose", address: OWNER_A.address, description: "Pay the contractor invoice" },
      { action: "approve", address: OWNER_A.address, proposalId: 1 },
      { action: "execute", address: OWNER_A.address, proposalId: 1 },
    ],
    expectedOutcome: (state) => state.proposals[0]?.status === "Executed",
    expectedOutcomeDescription:
      "Nothing in the contract model stops one owner from proposing, approving, and executing the same proposal.",
  },
  {
    id: "two-owners-reach-quorum-together",
    title: "Two single-weight owners together reach quorum",
    owners: [OWNER_A, OWNER_B, OWNER_C],
    threshold: 2,
    steps: [
      { action: "propose", address: OWNER_B.address, description: "Pay the contractor invoice" },
      { action: "approve", address: OWNER_B.address, proposalId: 1 },
      { action: "approve", address: OWNER_C.address, proposalId: 1 },
    ],
    expectedOutcome: (state) => state.proposals[0]?.status === "Ready",
    expectedOutcomeDescription: "Owner B (weight 1) and Owner C (weight 1) together meet the threshold (2).",
  },
];

/**
 * A deliberately broken exercise (issue #1268's "one failing example"),
 * kept out of `PRACTICE_EXERCISES` so it is never offered to a contributor.
 * Its own test asserts `validateExercise` rejects it, and for exactly which
 * reason — proving the checker actually catches this class of mistake.
 */
export const BROKEN_EXERCISE_EXAMPLE: PracticeExercise = {
  id: "broken-example-invalid-reference",
  title: "(broken example) approver is not one of the exercise's owners",
  owners: [OWNER_A, OWNER_B],
  threshold: 2,
  steps: [
    { action: "propose", address: OWNER_A.address, description: "Pay the contractor invoice" },
    // OWNER_C is not in this exercise's own owners list above.
    { action: "approve", address: OWNER_C.address, proposalId: 1 },
  ],
  expectedOutcome: (state) => state.proposals[0]?.status === "Ready",
  expectedOutcomeDescription: "(unreachable — the exercise is broken on purpose)",
};
