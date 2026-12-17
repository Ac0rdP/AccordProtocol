import { describe, expect, it } from "vitest";
import { getOpenProposalsForDepartingOwner } from "./workflows";
import type { Proposal } from "../types/accord";

function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 1,
    kind: "transfer",
    to: "GRECIPIENT",
    amount: "100",
    token: "XLM",
    description: "Test proposal",
    approvals: 1,
    threshold: 2,
    status: "pending",
    deadline: "Jan 15, 2026",
    deadlineTs: 1768435200,
    createdAt: "2026-01-01T00:00:00Z",
    proposer: "GPROPOSER",
    userHasApproved: false,
    approverAddresses: [],
    ...overrides,
  };
}

describe("getOpenProposalsForDepartingOwner (#1240)", () => {
  const departing = "GDEPARTING";

  it("includes a proposal where the owner is the proposer", () => {
    const proposals = [makeProposal({ id: 1, proposer: departing })];
    const result = getOpenProposalsForDepartingOwner(proposals, departing);
    expect(result).toEqual([{ proposal: proposals[0], involvement: "proposer" }]);
  });

  it("includes a proposal where the owner is an approver", () => {
    const proposals = [makeProposal({ id: 2, approverAddresses: [departing] })];
    const result = getOpenProposalsForDepartingOwner(proposals, departing);
    expect(result).toEqual([{ proposal: proposals[0], involvement: "approver" }]);
  });

  it("shows a proposal once, as 'both', when the owner is proposer and approver", () => {
    const proposals = [
      makeProposal({ id: 3, proposer: departing, approverAddresses: [departing] }),
    ];
    const result = getOpenProposalsForDepartingOwner(proposals, departing);
    expect(result).toHaveLength(1);
    expect(result[0].involvement).toBe("both");
  });

  it("excludes proposals that are not pending", () => {
    const proposals = [makeProposal({ id: 4, proposer: departing, status: "executed" })];
    expect(getOpenProposalsForDepartingOwner(proposals, departing)).toEqual([]);
  });
});
