import { describe, expect, it } from "vitest";
import {
  parseProposalReviewBundle,
  serializeProposalReviewBundle,
} from "../client.js";
import type { Proposal } from "../types.js";

// Synthetic fixture: no live treasury access required.
const proposal = {
  id: 9007199254740993n,
  proposer: "GAPROPOSER",
  description: "Pay vendor",
  deadline: 18446744073709551615n,
  approvals: 1,
  approval_weight: 2,
  status: "Pending",
  kind: "Transfer",
  ready_at: 0n,
  quorum_weight: 3,
  category: "General",
  attachment_hash: null,
} as unknown as Proposal;

describe("proposal review bundle", () => {
  it("round-trips and preserves large integers as strings", () => {
    const raw = serializeProposalReviewBundle({
      network: "testnet",
      treasury: "CTREASURY",
      ledger: 12345678901234567890n,
      proposal,
      approvals: [{ approver: "GA", weight: 2n }],
    });
    const parsed = parseProposalReviewBundle(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.ledger).toBe("12345678901234567890");
    expect(parsed.proposal.id).toBe("9007199254740993");
    expect(parsed.proposal.deadline).toBe("18446744073709551615");
    expect(parsed.approvals).toEqual([{ approver: "GA", weight: "2" }]);
  });

  it("edge case: rejects unsupported versions and bad JSON", () => {
    expect(() => parseProposalReviewBundle(JSON.stringify({ version: 2 }))).toThrow(/Unsupported/);
    expect(() => parseProposalReviewBundle("{nope")).toThrow(/not valid JSON/);
  });
});
