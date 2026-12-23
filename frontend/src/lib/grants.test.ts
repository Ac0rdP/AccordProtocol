import { describe, expect, it } from "vitest";
import {
  exportGrantProgressReport,
  getGrantBalances,
  previewGrantAmendment,
  reconcileGrantPayouts,
  syntheticGrantFixtures,
} from "./grants";

describe("grant management", () => {
  it("exports #1155 progress without private evidence and includes unpaid awards", () => {
    const report = exportGrantProgressReport(syntheticGrantFixtures, "treasury-alpha");
    const grant = report.find((row) => row.issue === 1155);
    const unpaid = report.find((row) => row.issue === 1154);

    expect(grant).toMatchObject({
      issue: 1155,
      paymentIds: ["pay-1155-1", "pay-1155-2"],
      milestones: [
        { id: "m1", deadline: "2026-01-15", reviewOutcome: "accepted" },
        { id: "m2", deadline: "2026-03-01", reviewOutcome: "pending" },
      ],
    });
    expect(grant).not.toHaveProperty("evidence");
    expect(unpaid?.paymentIds).toEqual([]);
    expect(report).not.toEqual(expect.arrayContaining([expect.objectContaining({ issue: 9999 })]));
  });

  it("previews an amendment and protects paid installments", () => {
    const award = syntheticGrantFixtures.find((item) => item.issue === 1150)!;
    const preview = previewGrantAmendment(award, { issue: 1150, deadline: "2026-05-01", amount: 750 }, "treasury-alpha");
    expect(preview).toMatchObject({ proposedDeadline: "2026-05-01", proposedAmount: 750, committedPayments: 200, valid: true });
    expect(preview.protectedPaidInstallments).toEqual(["m1"]);

    const rejected = previewGrantAmendment(award, { issue: 1150, amount: 199 }, "treasury-alpha");
    expect(rejected.valid).toBe(false);
    expect(rejected.errors).toContain("Revised award cannot be below committed payments");
  });

  it("keeps paid, pending and remaining balances additive", () => {
    const balance = getGrantBalances(syntheticGrantFixtures[0], "treasury-alpha");
    expect(balance).toEqual({ paid: 300, pending: 250, remaining: 450, total: 1000 });
    expect(balance.paid + balance.pending + balance.remaining).toBe(balance.total);
  });

  it("records only verified payouts, ignores replays and surfaces mismatches", () => {
    const award = syntheticGrantFixtures.find((item) => item.issue === 1154)!;
    const result = reconcileGrantPayouts(award, [
      { eventId: "evt-good", issue: 1154, paymentId: "pay-1154-1", recipient: "GRECIPIENT1154", token: "USDC", amount: 400 },
      { eventId: "evt-replay", issue: 1154, paymentId: "pay-old", recipient: "GRECIPIENT1154", token: "USDC", amount: 400 },
      { eventId: "evt-bad", issue: 1154, paymentId: "pay-bad", recipient: "GATTACKER", token: "EURC", amount: 401 },
    ], "treasury-alpha", new Set(["evt-replay"]));
    expect(result.recordedPaymentIds).toEqual(["pay-1154-1"]);
    expect(result.replayedEventIds).toEqual(["evt-replay"]);
    expect(result.mismatches[0]).toMatchObject({ eventId: "evt-bad", reasons: expect.arrayContaining(["recipient does not match", "token does not match"]) });
  });
});
