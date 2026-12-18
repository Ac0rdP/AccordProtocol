import { beforeEach, describe, expect, it } from "vitest";
import {
  PRACTICE_OWNERS,
  PRACTICE_THRESHOLD,
  approveInPractice,
  createPracticeSessionState,
  describePracticeProposalActions,
  executeInPractice,
  getPracticeRecap,
  proposeInPractice,
  recordPracticeExerciseResult,
  resetPracticeSession,
} from "./practiceSession";

const [OWNER_A, OWNER_B, OWNER_C] = PRACTICE_OWNERS;

describe("practice session isolation (#1259)", () => {
  beforeEach(() => localStorage.clear());

  it("never touches a real-wallet storage key when resetting practice progress", () => {
    localStorage.setItem("accord_address_book", JSON.stringify([{ id: "x", name: "Real", address: "GREAL" }]));
    recordPracticeExerciseResult("some-exercise", true);

    resetPracticeSession();

    expect(localStorage.getItem("accord_practice_session")).toBeNull();
    expect(localStorage.getItem("accord_address_book")).not.toBeNull();
  });

  it("creates a session from deterministic fictional owners, never a real address", () => {
    const state = createPracticeSessionState();
    expect(state.owners).toEqual(PRACTICE_OWNERS);
    expect(state.owners.every((o) => o.address.startsWith("GPRACTICEOWNER"))).toBe(true);
  });

  it("rejects an out-of-range threshold", () => {
    expect(() => createPracticeSessionState(PRACTICE_OWNERS, 0)).toThrow();
    expect(() => createPracticeSessionState(PRACTICE_OWNERS, 100)).toThrow();
  });
});

describe("practice proposal lifecycle", () => {
  it("reaches Ready once accumulated approval weight meets the threshold", () => {
    const state = createPracticeSessionState();
    const proposal = proposeInPractice(state, OWNER_B.address, "Pay invoice");
    expect(proposal.status).toBe("Pending");

    approveInPractice(state, OWNER_B.address, proposal.id);
    expect(state.proposals[0].status).toBe("Pending"); // weight 1 < threshold 2

    approveInPractice(state, OWNER_C.address, proposal.id);
    expect(state.proposals[0].status).toBe("Ready"); // 1 + 1 >= 2
  });

  it("lets the same owner propose, approve, and execute (combined role)", () => {
    const state = createPracticeSessionState();
    const proposal = proposeInPractice(state, OWNER_A.address, "Pay invoice");
    approveInPractice(state, OWNER_A.address, proposal.id); // weight 2 >= threshold 2
    executeInPractice(state, OWNER_A.address, proposal.id);
    expect(state.proposals[0].status).toBe("Executed");
  });

  it("rejects an action from an address that is not one of the session's owners", () => {
    const state = createPracticeSessionState();
    expect(() => proposeInPractice(state, "GNOTANOWNER", "x")).toThrow();
  });
});

describe("role-specific action availability (#1266)", () => {
  it("disables approve once an owner has already approved, and explains why", () => {
    const state = createPracticeSessionState();
    const proposal = proposeInPractice(state, OWNER_A.address, "Pay invoice");
    approveInPractice(state, OWNER_B.address, proposal.id);

    const actions = describePracticeProposalActions(state, OWNER_B.address, proposal.id);
    expect(actions.approve.available).toBe(false);
    expect(actions.approve.reason).toMatch(/already approved/i);
    expect(actions.revoke.available).toBe(true);
  });

  it("disables execute until quorum is met, with the current/required weight in the reason", () => {
    const state = createPracticeSessionState();
    const proposal = proposeInPractice(state, OWNER_B.address, "Pay invoice");
    approveInPractice(state, OWNER_B.address, proposal.id);

    const actions = describePracticeProposalActions(state, OWNER_B.address, proposal.id);
    expect(actions.execute.available).toBe(false);
    expect(actions.execute.reason).toContain(`1/${PRACTICE_THRESHOLD}`);
  });

  it("enables every action for a combined-role owner once quorum is already met", () => {
    const state = createPracticeSessionState();
    const proposal = proposeInPractice(state, OWNER_A.address, "Pay invoice");
    approveInPractice(state, OWNER_A.address, proposal.id); // weight 2 meets threshold alone

    const actions = describePracticeProposalActions(state, OWNER_A.address, proposal.id);
    expect(actions.propose.available).toBe(true);
    expect(actions.revoke.available).toBe(true); // OWNER_A approved, so revoke is available
    expect(actions.execute.available).toBe(true);
  });

  it("disables every action for an address that is not an owner, with a consistent reason", () => {
    const state = createPracticeSessionState();
    const proposal = proposeInPractice(state, OWNER_A.address, "Pay invoice");

    const actions = describePracticeProposalActions(state, "GNOTANOWNER", proposal.id);
    expect(actions.propose.available).toBe(false);
    expect(actions.approve.available).toBe(false);
    expect(actions.execute.available).toBe(false);
    expect(actions.propose.reason).toMatch(/not an owner/i);
  });

  it("reports approve/revoke/execute as unavailable for a proposal id that does not exist yet", () => {
    const state = createPracticeSessionState();
    const actions = describePracticeProposalActions(state, OWNER_A.address, 999);
    expect(actions.propose.available).toBe(true);
    expect(actions.approve.available).toBe(false);
    expect(actions.execute.available).toBe(false);
  });
});

describe("practice session recap (#1267)", () => {
  beforeEach(() => localStorage.clear());

  it("lists completed exercises and missed checks", () => {
    recordPracticeExerciseResult("exercise-1", true);
    recordPracticeExerciseResult("exercise-2", false, "Did not reach Ready.");

    const recap = getPracticeRecap();
    expect(recap.completedExerciseIds).toEqual(["exercise-1"]);
    expect(recap.missedChecks).toEqual([{ exerciseId: "exercise-2", reason: "Did not reach Ready." }]);
  });

  it("moves an exercise from missed to completed on a later successful attempt", () => {
    recordPracticeExerciseResult("exercise-1", false, "Did not reach Ready.");
    recordPracticeExerciseResult("exercise-1", true);

    const recap = getPracticeRecap();
    expect(recap.completedExerciseIds).toEqual(["exercise-1"]);
    expect(recap.missedChecks).toEqual([]);
  });

  it("resets progress without clearing real wallet preferences", () => {
    localStorage.setItem("accord-active-contract", "CREALCONTRACT");
    recordPracticeExerciseResult("exercise-1", true);

    resetPracticeSession();

    expect(getPracticeRecap()).toEqual({ completedExerciseIds: [], missedChecks: [] });
    expect(localStorage.getItem("accord-active-contract")).toBe("CREALCONTRACT");
  });
});
