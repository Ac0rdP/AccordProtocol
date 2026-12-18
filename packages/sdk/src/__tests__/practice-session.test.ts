import { describe, expect, it, vi } from "vitest";
import {
  createDeadlineClockExercise,
  createMemoryStorage,
  createPracticeSession,
  createRecurringLedgerExercise,
  createRevocationExercise,
  createTwoOfThreeExercise,
  createWeightedApprovalExercise,
  createWrongNetworkExercise,
  FICTIONAL_PRACTICE_OWNERS,
  PRACTICE_BANNER,
  PRACTICE_STORAGE_PREFIX,
} from "../practice.js";

describe("Isolated practice treasury session (#1259)", () => {
  it("uses isolated prefixed storage, exposes a visible practice banner, and never calls live RPC or signing", () => {
    const backing = createMemoryStorage();
    backing.setItem("live:treasury", "real-state");

    const fetchSpy = vi.fn(() => {
      throw new Error("live RPC must never be called");
    });
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const session = createPracticeSession({
        sessionId: "onboarding-1",
        owners: [...FICTIONAL_PRACTICE_OWNERS],
        threshold: 2,
        backingStorage: backing,
      });

      expect(session.isPractice).toBe(true);
      expect(session.banner.visible).toBe(true);
      expect(session.banner.title).toBe(PRACTICE_BANNER.title);
      expect(session.storage.namespace).toBe(`${PRACTICE_STORAGE_PREFIX}onboarding-1:`);
      expect(session.telemetry).toEqual({
        liveRpcCalls: 0,
        signingCalls: 0,
        submissionCalls: 0,
      });
      expect(() => session.assertNoLiveNetworkOrSigning()).not.toThrow();

      // Resetting practice storage never disturbs live storage keys
      session.reset();
      expect(backing.getItem("live:treasury")).toBe("real-state");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Two-of-three approval exercise (#1260)", () => {
  it("advances only after two distinct approvals and explains why repeat clicks do not count", async () => {
    const exercise = await createTwoOfThreeExercise();
    const [alice, bob] = exercise.session.owners;

    expect(exercise.session.owners).toHaveLength(3);

    // First approval from Alice -> still Pending (1/2)
    const step1 = await exercise.approveAs(alice.address);
    expect(step1.advanced).toBe(false);
    expect(step1.repeatedClick).toBe(false);
    expect(step1.distinctApprovals).toBe(1);
    expect(step1.status).toBe("Pending");

    // Edge case: repeat click from Alice does NOT count and explains why
    const repeat = await exercise.approveAs(alice.address);
    expect(repeat.advanced).toBe(false);
    expect(repeat.repeatedClick).toBe(true);
    expect(repeat.distinctApprovals).toBe(1);
    expect(repeat.status).toBe("Pending");
    expect(repeat.explanation).toMatch(/already approved/i);
    expect(repeat.explanation).toMatch(/repeat clicks.*do not count/i);

    // Second distinct approval from Bob -> advances to Ready (2/2)
    const step2 = await exercise.approveAs(bob.address);
    expect(step2.advanced).toBe(true);
    expect(step2.repeatedClick).toBe(false);
    expect(step2.distinctApprovals).toBe(2);
    expect(step2.status).toBe("Ready");
    exercise.session.assertNoLiveNetworkOrSigning();
  });
});

describe("Weighted approval exercise (#1261)", () => {
  it("shows running weight when two low-weight approvals fall short and explains the winning combination", async () => {
    const exercise = await createWeightedApprovalExercise();
    const [alice, bob, carol] = exercise.session.owners;

    // Alice (1) + Bob (1) = 2 < 3 -> falls short
    const step1 = await exercise.approveAs(alice.address);
    expect(step1.quorumReached).toBe(false);
    expect(step1.currentWeight).toBe(1);
    expect(step1.remainingWeight).toBe(2);

    const step2 = await exercise.approveAs(bob.address);
    expect(step2.quorumReached).toBe(false);
    expect(step2.currentWeight).toBe(2);
    expect(step2.requiredWeight).toBe(3);
    expect(step2.remainingWeight).toBe(1);
    expect(step2.status).toBe("Pending");
    expect(step2.explanation).toMatch(/2\/3/);
    expect(step2.explanation).toMatch(/fall short/i);
    expect(step2.winningCombinations.length).toBeGreaterThan(0);

    // Carol (weight 2) brings total weight to 4/3 -> quorum reached with winning explanation
    const step3 = await exercise.approveAs(carol.address);
    expect(step3.quorumReached).toBe(true);
    expect(step3.currentWeight).toBe(4);
    expect(step3.remainingWeight).toBe(0);
    expect(step3.status).toBe("Ready");
    expect(step3.explanation).toMatch(/Winning combination/i);
    exercise.session.assertNoLiveNetworkOrSigning();
  });
});

describe("Revocation exercise (#1262)", () => {
  it("returns a Ready proposal to Pending after revocation and only executes once quorum is restored", async () => {
    const exercise = await createRevocationExercise();
    const [alice, bob, carol] = exercise.session.owners;

    // Two approvals take the proposal to Ready (2/2).
    await exercise.approveAs(alice.address);
    const ready = await exercise.approveAs(bob.address);
    expect(ready.status).toBe("Ready");
    expect(ready.quorumRestored).toBe(true);

    // Bob revokes -> back to Pending, quorum gone.
    const revoked = await exercise.revokeAs(bob.address);
    expect(revoked.status).toBe("Pending");
    expect(revoked.approvalWeight).toBe(1);
    expect(revoked.quorumRestored).toBe(false);
    expect(revoked.explanation).toMatch(/returns to Pending/i);

    // Executing without restored quorum is blocked.
    const blocked = await exercise.executeAs(carol.address);
    expect(blocked.executed).toBe(false);
    expect(blocked.status).toBe("Pending");

    // Restore quorum, then execution succeeds.
    await exercise.approveAs(carol.address);
    const executed = await exercise.executeAs(carol.address);
    expect(executed.executed).toBe(true);
    expect(executed.status).toBe("Executed");
    exercise.session.assertNoLiveNetworkOrSigning();
  });

  it("edge case: revoking an approval that was never made is rejected", async () => {
    const exercise = await createRevocationExercise();
    const [, , carol] = exercise.session.owners;
    await expect(exercise.revokeAs(carol.address)).rejects.toThrow();
  });
});

describe("Deadline clock exercise (#1263)", () => {
  it("advances to one second before, at, and after expiry, matching the contract boundary", async () => {
    const exercise = await createDeadlineClockExercise();

    const before = await exercise.oneSecondBeforeExpiry();
    expect(before.now).toBe(exercise.deadline - 1n);
    expect(before.expired).toBe(false);
    expect(before.status).toBe("Ready");

    // Boundary: exactly at the deadline the proposal has NOT expired yet.
    const at = await exercise.atExpiry();
    expect(at.now).toBe(exercise.deadline);
    expect(at.expired).toBe(false);

    const after = await exercise.afterExpiry();
    expect(after.now).toBe(exercise.deadline + 1n);
    expect(after.expired).toBe(true);
    expect(after.status).toBe("Expired");
    exercise.session.assertNoLiveNetworkOrSigning();
  });

  it("edge case: reset returns the clock and proposal to the starting state", async () => {
    const exercise = await createDeadlineClockExercise();
    await exercise.afterExpiry();

    await exercise.reset();

    expect(exercise.session.contract.now).toBeLessThanOrEqual(exercise.deadline);
    const fresh = await exercise.oneSecondBeforeExpiry();
    expect(fresh.expired).toBe(false);
    expect(fresh.status).toBe("Ready");
  });
});

describe("Wrong-network review exercise (#1264)", () => {
  it("offers identical-looking proposals on different networks and requires both treasury and network", async () => {
    const exercise = await createWrongNetworkExercise();
    const [mainnet, testnet] = exercise.proposals;

    // Identical-looking: same description, amount and proposal id.
    expect(exercise.proposals).toHaveLength(2);
    expect(mainnet.description).toBe(testnet.description);
    expect(mainnet.amount).toBe(testnet.amount);
    expect(mainnet.proposalId).toBe(testnet.proposalId);
    // Different treasury and network.
    expect(mainnet.network).not.toBe(testnet.network);
    expect(mainnet.treasury).not.toBe(testnet.treasury);

    const ok = exercise.identify(0, "mainnet", mainnet.treasury);
    expect(ok.correct).toBe(true);
    expect(ok.canContinue).toBe(true);

    // Edge case: correct network but the other treasury's id is rejected.
    const swapped = exercise.identify(0, "mainnet", testnet.treasury);
    expect(swapped.correct).toBe(false);
    expect(swapped.canContinue).toBe(false);

    const wrongNetwork = exercise.identify(0, "testnet", mainnet.treasury);
    expect(wrongNetwork.correct).toBe(false);
    expect(wrongNetwork.canContinue).toBe(false);
  });
});

describe("Recurring payment ledger exercise (#1265)", () => {
  it("advances through due, paused and resumed installments and matches the schedule rules", async () => {
    const exercise = await createRecurringLedgerExercise();
    const result = await exercise.run();

    expect(result.installments.map((i) => i.state)).toEqual(["due", "paused", "resumed"]);

    // Due then resumed are settled; the paused installment is not.
    expect(result.installments[0].paid).toBe(true);
    expect(result.installments[1].paid).toBe(false);
    expect(result.installments[2].paid).toBe(true);

    // Every payout equals the schedule's fixed per-period amount.
    expect(result.installments.every((i) => i.amount === result.scheduleAmount)).toBe(true);

    // Mock payouts match the schedule rule (2 settled x amount).
    expect(result.expectedTotal).toBe(result.scheduleAmount * 2n);
    expect(result.paidTotal).toBe(result.scheduleAmount * 2n);
    expect(result.ruleMatches).toBe(true);
    exercise.session.assertNoLiveNetworkOrSigning();
  });

  it("edge case: a paused installment is excluded from the paid total", async () => {
    const exercise = await createRecurringLedgerExercise();
    const result = await exercise.run();

    const settledCount = result.installments.filter((i) => i.paid).length;
    expect(settledCount).toBe(2);
    // One installment was skipped, so the payout is below the full 3-period cap.
    expect(result.paidTotal).toBeLessThan(result.scheduleAmount * 3n);
  });
});
