import { describe, expect, test } from "vitest";
import {
  addGrantAgreement,
  addGrantMilestone,
  createGrantRegister,
  createSyntheticGrantRegister,
  linkGrantMilestonePendingPayment,
  listGrantAgreements,
  listGrantMilestoneRevisions,
  listOverdueGrantMilestones,
  prepareGrantMilestonePayoutDraft,
  recordGrantMilestonePayment,
  recordGrantMilestoneRevision,
  recordGrantRevisionReviewDecision,
  recordGrantReviewDecision,
  renderUntrustedGrantReference,
  summarizeGrant,
  type GrantAgreement,
} from "./grantAgreements";

const treasury = "GTREASURY";

function makeGrant(overrides: Partial<GrantAgreement> = {}): GrantAgreement {
  return {
    id: "grant-1",
    treasury,
    beneficiary: "GBENEFICIARY",
    token: "USDC",
    awardLimit: "1000.0000001",
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    milestones: [],
    ...overrides,
  };
}

describe("grant agreement register", () => {
  test("stores grant details per treasury and rejects duplicate IDs in the same treasury", () => {
    let register = createGrantRegister();
    register = addGrantAgreement(register, treasury, makeGrant());
    expect(listGrantAgreements(register, treasury)).toHaveLength(1);
    expect(listGrantAgreements(register, treasury)[0]).toMatchObject({
      id: "grant-1",
      beneficiary: "GBENEFICIARY",
      token: "USDC",
      awardLimit: "1000.0000001",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    expect(() => addGrantAgreement(register, treasury, makeGrant())).toThrow(
      "already exists",
    );

    const otherTreasury = "GOTHER";
    const otherRegister = addGrantAgreement(register, otherTreasury, {
      ...makeGrant(),
      treasury: otherTreasury,
    });
    expect(listGrantAgreements(otherRegister, otherTreasury)).toHaveLength(1);
    expect(listGrantAgreements(otherRegister, treasury)).toHaveLength(1);
  });

  test("keeps grant records scoped to the active treasury", () => {
    expect(() =>
      addGrantAgreement(createGrantRegister(), "GOTHER", makeGrant()),
    ).toThrow("scoped to the active treasury");
    const register = addGrantAgreement(createGrantRegister(), treasury, makeGrant());
    expect(() =>
      addGrantMilestone(register, "GOTHER", "grant-1", {
        id: "m1",
        dueDate: "2026-03-01",
        amount: "10",
      }),
    ).toThrow("not found for the active treasury");
  });

  test("rejects reversed grant dates and milestones outside the grant period", () => {
    expect(() =>
      addGrantAgreement(
        createGrantRegister(),
        treasury,
        makeGrant({ startDate: "2026-06-01", endDate: "2026-05-01" }),
      ),
    ).toThrow("before its start date");
    expect(() =>
      addGrantAgreement(
        createGrantRegister(),
        treasury,
        makeGrant({
          milestones: [
            { id: "m1", dueDate: "2025-12-31", amount: "10", status: "planned" },
          ],
        }),
      ),
    ).toThrow("within the grant period");
  });

  test("adds dated milestones and rejects allocations above the award with exact remainder", () => {
    let register = addGrantAgreement(createGrantRegister(), treasury, makeGrant());
    register = addGrantMilestone(register, treasury, "grant-1", {
      id: "m1",
      dueDate: "2026-03-01",
      amount: "500",
    });
    register = addGrantMilestone(register, treasury, "grant-1", {
      id: "m2",
      dueDate: "2026-06-01",
      amount: "0.0000001",
    });
    expect(summarizeGrant(register, treasury, "grant-1")).toEqual({
      awardLimit: "1000.0000001",
      allocated: "500.0000001",
      unallocated: "500",
      planned: "500.0000001",
      accepted: "0",
      paid: "0",
    });

    expect(() =>
      addGrantMilestone(register, treasury, "grant-1", {
        id: "m3",
        dueDate: "2026-09-01",
        amount: "500.0000001",
      }),
    ).toThrow(/exceed[s]? the grant award limit/);
    expect(() =>
      addGrantMilestone(register, treasury, "grant-1", {
        id: "m1",
        dueDate: "2026-09-01",
        amount: "1",
      }),
    ).toThrow("unique");

    const exactlyAllocated = addGrantMilestone(register, treasury, "grant-1", {
      id: "m3",
      dueDate: "2026-09-01",
      amount: "499.9999999",
    });
    expect(summarizeGrant(exactlyAllocated, treasury, "grant-1").unallocated).toBe("0.0000001");
  });

  test("a review decision cannot authorize a transfer and accepted work is distinct from paid work", () => {
    let register = addGrantAgreement(createGrantRegister(), treasury, makeGrant());
    register = addGrantMilestone(register, treasury, "grant-1", {
      id: "m1",
      dueDate: "2026-03-01",
      amount: "125.5",
    });

    const reviewed = recordGrantReviewDecision(
      register,
      treasury,
      "grant-1",
      "m1",
      "accept",
    );
    expect(reviewed.authorizesTransfer).toBe(false);
    expect(reviewed.milestone.status).toBe("accepted");
    expect(summarizeGrant(reviewed.register, treasury, "grant-1")).toMatchObject({
      accepted: "125.5",
      paid: "0",
    });
    expect(() =>
      recordGrantMilestonePayment(reviewed.register, treasury, "grant-1", "m1", " "),
    ).toThrow("executed transfer ID");
    expect(() =>
      recordGrantMilestonePayment(
        register,
        treasury,
        "grant-1",
        "m1",
        "transfer-1",
      ),
    ).toThrow("accepted milestones");

    const paid = recordGrantMilestonePayment(
      reviewed.register,
      treasury,
      "grant-1",
      "m1",
      "transfer-1",
    );
    expect(summarizeGrant(paid, treasury, "grant-1")).toMatchObject({
      accepted: "0",
      paid: "125.5",
    });
    expect(() =>
      recordGrantReviewDecision(paid, treasury, "grant-1", "m1", "reject"),
    ).toThrow("final");
  });
});

function singleMilestoneRegister(): ReturnType<typeof createGrantRegister> {
  return addGrantAgreement(
    createGrantRegister(),
    treasury,
    makeGrant({
      milestones: [{ id: "m1", dueDate: "2026-03-01", amount: "100", status: "planned" }],
    }),
  );
}

describe("overdue deliverables (#1151)", () => {
  test("flags only incomplete milestones past their due date, including the due date itself", () => {
    const register = addGrantAgreement(
      createGrantRegister(),
      treasury,
      makeGrant({
        milestones: [
          { id: "late", dueDate: "2026-03-01", amount: "10", status: "planned" },
          { id: "today", dueDate: "2026-06-15", amount: "20", status: "planned" },
          { id: "future", dueDate: "2026-06-16", amount: "30", status: "planned" },
          { id: "accepted", dueDate: "2026-02-01", amount: "40", status: "accepted" },
          { id: "paid", dueDate: "2026-01-15", amount: "50", status: "paid" },
        ],
      }),
    );

    const overdue = listOverdueGrantMilestones(register, treasury, "2026-06-15");
    expect(overdue.map((item) => item.milestoneId)).toEqual(["late", "today"]);
    expect(overdue[0]).toMatchObject({
      grantId: "grant-1",
      treasury,
      milestoneId: "late",
      dueDate: "2026-03-01",
      amount: "10",
      beneficiary: "GBENEFICIARY",
      status: "overdue",
    });
    // The register is read-only: identifying overdue work does not change its status.
    expect(listGrantAgreements(register, treasury)[0].milestones[0].status).toBe("planned");
    expect(listOverdueGrantMilestones(register, "GOTHER", "2026-06-15")).toEqual([]);
    expect(() => listOverdueGrantMilestones(register, treasury, "not-a-date")).toThrow(
      "valid calendar date",
    );
  });

  test("synthetic fixtures cover overdue, completed and future work without live access", () => {
    const register = createSyntheticGrantRegister();
    expect(listGrantAgreements(register, "GSYNTHETICTREASURY")).toHaveLength(2);
    expect(
      listOverdueGrantMilestones(register, "GSYNTHETICTREASURY", "2026-06-15").map(
        (item) => item.milestoneId,
      ),
    ).toEqual(["late"]);
  });
});

describe("deliverable revisions (#1152)", () => {
  test("appends timestamped revisions, preserves prior versions and renders references as text", () => {
    let register = singleMilestoneRegister();
    register = recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
      id: "rev-1",
      reference: "<img src=x onerror=alert(1)>",
      recordedAt: "2026-03-02T09:00:00Z",
    });
    register = recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
      id: "rev-2",
      reference: "ipfs://final-report",
      recordedAt: "2026-03-04T09:00:00Z",
    });

    const revisions = listGrantMilestoneRevisions(register, treasury, "grant-1", "m1");
    expect(revisions).toEqual([
      {
        id: "rev-1",
        reference: "<img src=x onerror=alert(1)>",
        recordedAt: "2026-03-02T09:00:00Z",
      },
      { id: "rev-2", reference: "ipfs://final-report", recordedAt: "2026-03-04T09:00:00Z" },
    ]);

    const rendered = revisions.map((revision) => renderUntrustedGrantReference(revision.reference));
    expect(rendered[0]).toBe("&lt;img src=x onerror=alert(1)&gt;");
    expect(rendered[0]).not.toContain("<img");
    expect(rendered[1]).toBe("ipfs://final-report");
  });

  test("rejects duplicate revision IDs, invalid timestamps and changes to paid milestones", () => {
    let register = singleMilestoneRegister();
    register = recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
      id: "rev-1",
      reference: "draft-1",
      recordedAt: "2026-03-02T09:00:00Z",
    });
    expect(() =>
      recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
        id: "rev-1",
        reference: "draft-2",
        recordedAt: "2026-03-03T09:00:00Z",
      }),
    ).toThrow("already exists");
    expect(() =>
      recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
        id: "rev-2",
        reference: "draft-2",
        recordedAt: "2026-03-03",
      }),
    ).toThrow("ISO-8601");

    const reviewed = recordGrantReviewDecision(register, treasury, "grant-1", "m1", "accept");
    const paid = recordGrantMilestonePayment(
      reviewed.register,
      treasury,
      "grant-1",
      "m1",
      "transfer-1",
    );
    expect(() =>
      recordGrantMilestoneRevision(paid, treasury, "grant-1", "m1", {
        id: "rev-3",
        reference: "late-evidence",
        recordedAt: "2026-03-10T09:00:00Z",
      }),
    ).toThrow("final");
  });
});

describe("revision-scoped review decisions (#1153)", () => {
  test("records a decision against one revision and never authorizes a transfer", () => {
    let register = singleMilestoneRegister();
    register = recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
      id: "rev-1",
      reference: "ipfs://prototype",
      recordedAt: "2026-03-02T09:00:00Z",
    });

    const reviewed = recordGrantRevisionReviewDecision(
      register,
      treasury,
      "grant-1",
      "m1",
      "rev-1",
      "accept",
      "2026-03-03T10:00:00Z",
    );
    expect(reviewed.authorizesTransfer).toBe(false);
    expect(reviewed.milestone.status).toBe("accepted");
    expect(reviewed.milestone.review).toMatchObject({
      revisionId: "rev-1",
      decision: "accept",
      decidedAt: "2026-03-03T10:00:00Z",
    });
    expect(summarizeGrant(reviewed.register, treasury, "grant-1")).toMatchObject({
      accepted: "100",
      paid: "0",
    });
  });

  test("a replacement revision requires fresh review", () => {
    let register = singleMilestoneRegister();
    register = recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
      id: "rev-1",
      reference: "ipfs://prototype",
      recordedAt: "2026-03-02T09:00:00Z",
    });
    const accepted = recordGrantRevisionReviewDecision(
      register,
      treasury,
      "grant-1",
      "m1",
      "rev-1",
      "accept",
    );
    register = recordGrantMilestoneRevision(accepted.register, treasury, "grant-1", "m1", {
      id: "rev-2",
      reference: "ipfs://final",
      recordedAt: "2026-03-04T09:00:00Z",
    });

    const milestone = listGrantAgreements(register, treasury)[0].milestones[0];
    expect(milestone.status).toBe("planned");
    expect(milestone.review).toBeUndefined();
    expect(() =>
      recordGrantRevisionReviewDecision(register, treasury, "grant-1", "m1", "rev-1", "accept"),
    ).toThrow("fresh review");
    expect(() =>
      recordGrantRevisionReviewDecision(register, treasury, "grant-1", "m1", "missing", "accept"),
    ).toThrow("recorded revision");

    const changesRequested = recordGrantRevisionReviewDecision(
      register,
      treasury,
      "grant-1",
      "m1",
      "rev-2",
      "requestChanges",
      "2026-03-05T10:00:00Z",
    );
    expect(changesRequested.milestone.status).toBe("planned");
    expect(changesRequested.milestone.review).toMatchObject({
      revisionId: "rev-2",
      decision: "requestChanges",
    });
  });
});

describe("milestone payout drafts (#1154)", () => {
  function acceptedRegister(): ReturnType<typeof createGrantRegister> {
    let register = singleMilestoneRegister();
    register = recordGrantMilestoneRevision(register, treasury, "grant-1", "m1", {
      id: "rev-1",
      reference: "ipfs://prototype",
      recordedAt: "2026-03-02T09:00:00Z",
    });
    return recordGrantRevisionReviewDecision(
      register,
      treasury,
      "grant-1",
      "m1",
      "rev-1",
      "accept",
      "2026-03-03T10:00:00Z",
    ).register;
  }

  test("copies accepted terms into the proposal form and blocks a second draft", () => {
    const register = acceptedRegister();
    const first = prepareGrantMilestonePayoutDraft(
      register,
      treasury,
      "grant-1",
      "m1",
      "draft-1",
    );
    expect(first.authorizesTransfer).toBe(false);
    expect(first.draft).toMatchObject({
      id: "draft-1",
      grantId: "grant-1",
      milestoneId: "m1",
      treasury,
      to: "GBENEFICIARY",
      token: "USDC",
      amount: "100",
      acceptedRevisionId: "rev-1",
      authorizesTransfer: false,
    });
    expect(first.draft.description).toContain("grant-1");
    expect(() =>
      prepareGrantMilestonePayoutDraft(first.register, treasury, "grant-1", "m1", "draft-2"),
    ).toThrow("already exists");
  });

  test("blocks a draft with a linked pending payment or without accepted terms", () => {
    const register = acceptedRegister();
    const linked = linkGrantMilestonePendingPayment(
      register,
      treasury,
      "grant-1",
      "m1",
      "pay-1",
    );
    expect(() =>
      prepareGrantMilestonePayoutDraft(linked, treasury, "grant-1", "m1", "draft-1"),
    ).toThrow("pending payment");
    expect(() =>
      prepareGrantMilestonePayoutDraft(
        singleMilestoneRegister(),
        treasury,
        "grant-1",
        "m1",
        "draft-1",
      ),
    ).toThrow("accepted");
  });

  test("an executed transfer closes the draft and pending payment linkage", () => {
    const register = acceptedRegister();
    const drafted = prepareGrantMilestonePayoutDraft(register, treasury, "grant-1", "m1", "draft-1");
    const linked = linkGrantMilestonePendingPayment(
      drafted.register,
      treasury,
      "grant-1",
      "m1",
      "pay-1",
    );
    const paid = recordGrantMilestonePayment(linked, treasury, "grant-1", "m1", "transfer-1");
    const milestone = listGrantAgreements(paid, treasury)[0].milestones[0];
    expect(milestone.status).toBe("paid");
    expect(milestone.payoutDraftId).toBeUndefined();
    expect(milestone.pendingPaymentId).toBeUndefined();
  });
});
