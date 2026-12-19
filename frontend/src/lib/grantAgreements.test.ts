import { describe, expect, test } from "vitest";
import {
  addGrantAgreement,
  addGrantMilestone,
  createGrantRegister,
  listGrantAgreements,
  recordGrantMilestonePayment,
  recordGrantReviewDecision,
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
