import { describe, expect, it } from "vitest";
import {
  AccordClient,
  assertConsistentLedger,
  diffProposalReviewBundles,
  parseProposalReviewBundle,
  proposalReviewBundleDigest,
  serializeProposalReviewBundle,
} from "../client.js";
import { runCli } from "../cli.js";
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

describe("review bundle consistency, checksum and diff (#1249 #1251 #1253)", () => {
  const input = {
    network: "testnet",
    treasury: "CTREASURY",
    ledger: 100,
    proposal,
    approvals: [
      { approver: "GA", weight: 1 },
      { approver: "GB", weight: 2 },
    ],
    capturedAt: "2026-01-01T00:00:00.000Z",
  };
  const make = (over: Partial<typeof input> = {}, p: Partial<Proposal> = {}) =>
    serializeProposalReviewBundle({ ...input, ...over, proposal: { ...proposal, ...p } as Proposal });

  it("refuses reads from different ledgers and accepts matching ones", () => {
    expect(assertConsistentLedger([7, 7])).toBe(7);
    expect(() => assertConsistentLedger([7, 8])).toThrow(/disagree about the source ledger/);
  });

  it("export fails explicitly when the ledger moves between reads", async () => {
    const client = Object.create(AccordClient.prototype) as AccordClient & Record<string, unknown>;
    let seq = 100;
    Object.assign(client, {
      contractId: "CTREASURY",
      networkPassphrase: "testnet",
      server: { getLatestLedger: async () => ({ sequence: seq++ }) },
      getProposal: async () => proposal,
      getApprovers: async () => ["GA"],
      getOwnerWeight: async () => 1,
    });
    await expect(client.exportProposalReviewBundle(1)).rejects.toThrow(/disagree about the source ledger/);

    client.server = { getLatestLedger: async () => ({ sequence: 100 }) };
    const parsed = parseProposalReviewBundle(await client.exportProposalReviewBundle(1));
    expect(parsed.ledger).toBe("100");
    expect(parsed.approvals).toEqual([{ approver: "GA", weight: "1" }]);
    expect(parsed.capturedAt).toBeDefined();
  });

  it("digest ignores key and approval order but catches a one-unit payment change", async () => {
    const base = make();
    const reordered = JSON.stringify(
      Object.fromEntries(Object.entries(JSON.parse(base)).reverse().map(([k, v]) => [k, k === "approvals" ? [...(v as unknown[])].reverse() : v]))
    );
    const digest = await proposalReviewBundleDigest(base);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await proposalReviewBundleDigest(reordered)).toBe(digest);

    const oneUnit = make({}, { kind: { Transfer: [{ amount: 1_000_001n }] } } as unknown as Partial<Proposal>);
    const other = make({}, { kind: { Transfer: [{ amount: 1_000_000n }] } } as unknown as Partial<Proposal>);
    expect(await proposalReviewBundleDigest(oneUnit)).not.toBe(await proposalReviewBundleDigest(other));
  });

  it("diffs terms, status and approvals; ignores approval order; rejects other proposals", () => {
    const before = make();
    const after = serializeProposalReviewBundle({
      ...input,
      approvals: [
        { approver: "GC", weight: 1 },
        { approver: "GA", weight: 3 },
      ],
      proposal: { ...proposal, description: "Pay vendor v2", status: "Approved" } as unknown as Proposal,
    });
    const d = diffProposalReviewBundles(before, after);
    expect(d.terms.map((t) => t.field)).toEqual(["description"]);
    expect(d.status).toEqual({ before: "Pending", after: "Approved" });
    expect(d.approvals.added).toEqual([{ approver: "GC", weight: "1" }]);
    expect(d.approvals.removed).toEqual([{ approver: "GB", weight: "2" }]);
    expect(d.approvals.weightChanged).toEqual([{ approver: "GA", before: "1", after: "3" }]);

    const reorderedApprovals = serializeProposalReviewBundle({ ...input, approvals: [...input.approvals].reverse(), proposal });
    expect(diffProposalReviewBundles(before, reorderedApprovals).identical).toBe(true);

    expect(() => diffProposalReviewBundles(before, make({ treasury: "COTHER" }))).toThrow(/different proposals/);
    expect(() => diffProposalReviewBundles(before, make({}, { id: 2n }))).toThrow(/different proposals/);
  });

  it("checksum CLI command prints the digest of a bundle file", async () => {
    const { writeFileSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const file = `${mkdtempSync(`${tmpdir()}/accord-`)}/bundle.json`;
    writeFileSync(file, make());
    const result = await runCli(["review-checksum", file, "--json"]);
    expect(result.success).toBe(true);
    expect((result.data as { digest: string }).digest).toBe(await proposalReviewBundleDigest(make()));
    expect((await runCli(["review-checksum"])).success).toBe(false);
  });
});
