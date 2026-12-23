import { describe, expect, it } from "vitest";
import {
  REVIEW_MANIFEST_PATH,
  ReviewBundleError,
  canonicalJson,
  diffSnapshots,
  exportReviewFolder,
  isSafeReviewPath,
  parseProposalSnapshot,
  sha256Hex,
  snapshotFromProposal,
  validateReviewFolder,
  verifySnapshotAgainstLive,
} from "../review.js";
import type { ProposalSnapshot, ReviewFolderFile } from "../review.js";
import type { Proposal } from "../types.js";

// Synthetic fixtures: made-up addresses, no live treasury needed.
const CONTRACT = "CD4YAMHZETIO3GTHP4JB3SF2LQFQMZ6MW5FUNCTMXYGOVN6AAXDBQKJS";
const PASSPHRASE = "Test SDF Network ; September 2015";
const OWNER_A = "GD5JDFYKNL23W2CQOXW6V57JMGDUQMK2M27B2L67MQK7Y65J42B67I7J";
const OWNER_B = "GB3K5Z7P66V336K3M5O4J2B67I7JGD5JDFYKNL23W2CQOXW6V57JMGDU";
const TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function proposal(id: number, overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: BigInt(id),
    proposer: OWNER_A,
    description: `Grant payout ${id}`,
    deadline: 1_900_000_000n,
    approvals: 1,
    approval_weight: 1,
    status: "Pending",
    kind: { Transfer: [{ to: OWNER_B, token: TOKEN, amount: 123_456_789_012_345_678_901n }] },
    ready_at: 0n,
    quorum_weight: 2,
    category: "Grant",
    attachment_hash: null,
    ...overrides,
  };
}

function snap(id: number, overrides: Partial<Proposal> = {}, ledger = 1000, approvers = [OWNER_A]): ProposalSnapshot {
  return snapshotFromProposal(proposal(id, overrides), {
    contractId: CONTRACT,
    networkPassphrase: PASSPHRASE,
    ledger,
    capturedAt: "2026-01-01T00:00:00.000Z",
    approvers,
  });
}

describe("snapshots", () => {
  it("keeps raw amounts exact and round-trips through the parser", () => {
    const s = snap(7);
    const json = canonicalJson(s);
    expect(json).toContain('"123456789012345678901"');
    expect(parseProposalSnapshot(json)).toEqual(JSON.parse(json));
  });

  it("canonical JSON does not depend on key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it("refuses unknown formats, bad types and oversized input", () => {
    const good = JSON.parse(canonicalJson(snap(1)));
    expect(() => parseProposalSnapshot(JSON.stringify({ ...good, format: "other" }))).toThrow(ReviewBundleError);
    expect(() => parseProposalSnapshot(JSON.stringify({ ...good, ledger: -1 }))).toThrow(/ledger/);
    expect(() =>
      parseProposalSnapshot(JSON.stringify({ ...good, proposal: { ...good.proposal, id: "1; rm -rf" } })),
    ).toThrow(/proposal.id/);
    expect(() => parseProposalSnapshot("not json")).toThrow(/not UTF-8 JSON/);
    expect(() => parseProposalSnapshot("x".repeat(300 * 1024))).toThrow(/too large/);
  });

  it("matches a known SHA-256 vector", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("exportReviewFolder (#1256)", () => {
  it("writes one file per proposal and a manifest of ids and digests", async () => {
    const out = await exportReviewFolder([snap(10), snap(2)], { createdAt: "2026-01-02T00:00:00.000Z" });
    expect(out.complete).toBe(true);
    expect(out.files.map((f) => f.path)).toEqual([
      "proposals/proposal-2.json",
      "proposals/proposal-10.json",
      REVIEW_MANIFEST_PATH,
    ]);
    expect(out.manifest.entries.map((e) => e.proposalId)).toEqual(["2", "10"]);
    for (const entry of out.manifest.entries) {
      const file = out.files.find((f) => f.path === entry.path)!;
      expect(entry.sha256).toBe(await sha256Hex(file.contents));
      expect(entry.ledger).toBe(1000);
    }
  });

  it("rejects duplicate proposal ids", async () => {
    await expect(exportReviewFolder([snap(3), snap(4), snap(3, {}, 2000)])).rejects.toThrow(
      /duplicate proposal ids in export: 3/,
    );
  });

  it("reports an incomplete export instead of hiding missing proposals", async () => {
    const out = await exportReviewFolder([snap(1)], { requestedIds: [1, 5n, "9", 5] });
    expect(out.complete).toBe(false);
    expect(out.missing).toEqual(["5", "9"]);
    const manifest = JSON.parse(out.files.at(-1)!.contents as string);
    expect(manifest.complete).toBe(false);
    expect(manifest.missing).toEqual(["5", "9"]);
  });

  it("is deterministic for the same input", async () => {
    const a = await exportReviewFolder([snap(1), snap(2)], { createdAt: "2026-01-02T00:00:00.000Z" });
    const b = await exportReviewFolder([snap(2), snap(1)], { createdAt: "2026-01-02T00:00:00.000Z" });
    expect(a.files).toEqual(b.files);
  });
});

describe("validateReviewFolder (#1257)", () => {
  async function folder(): Promise<ReviewFolderFile[]> {
    return (await exportReviewFolder([snap(1), snap(2), snap(3)])).files;
  }

  it("accepts an untouched folder", async () => {
    const report = await validateReviewFolder(await folder());
    expect(report.ok).toBe(true);
    expect(report.verified).toHaveLength(3);
  });

  it("lists missing, modified and unlisted files", async () => {
    const files = (await folder())
      .filter((f) => f.path !== "proposals/proposal-2.json")
      .map((f) =>
        f.path === "proposals/proposal-3.json"
          ? { ...f, contents: (f.contents as string).replace("Grant payout 3", "Grant payout 30") }
          : f,
      );
    files.push({ path: "proposals/notes.txt", contents: "extra" });
    const report = await validateReviewFolder(files);
    expect(report.ok).toBe(false);
    expect(report.missing).toEqual(["proposals/proposal-2.json"]);
    expect(report.modified).toEqual(["proposals/proposal-3.json"]);
    expect(report.unlisted).toEqual(["proposals/notes.txt"]);
    expect(report.verified).toEqual(["proposals/proposal-1.json"]);
  });

  it("rejects manifest paths outside the folder without reading them", async () => {
    const files = await folder();
    const manifestFile = files.find((f) => f.path === REVIEW_MANIFEST_PATH)!;
    const manifest = JSON.parse(manifestFile.contents as string);
    manifest.entries.push(
      { proposalId: "8", path: "../secrets.json", sha256: "00", ledger: 1 },
      { proposalId: "9", path: "/etc/passwd", sha256: "00", ledger: 1 },
      { proposalId: "10", path: "proposals\\..\\x.json", sha256: "00", ledger: 1 },
    );
    manifestFile.contents = JSON.stringify(manifest);
    const report = await validateReviewFolder(files);
    expect(report.ok).toBe(false);
    expect(report.rejectedPaths).toEqual(["../secrets.json", "/etc/passwd", "proposals\\..\\x.json"]);
    expect(report.missing).toEqual([]);
  });

  it("rejects folder files with escaping paths and flags duplicate entries", async () => {
    const files = await folder();
    files.push({ path: "../outside.json", contents: "{}" });
    const manifestFile = files.find((f) => f.path === REVIEW_MANIFEST_PATH)!;
    const manifest = JSON.parse(manifestFile.contents as string);
    manifest.entries.push({ ...manifest.entries[0] });
    manifestFile.contents = JSON.stringify(manifest);
    const report = await validateReviewFolder(files);
    expect(report.rejectedPaths).toEqual(["../outside.json"]);
    expect(report.duplicateEntries).toEqual(["proposals/proposal-1.json"]);
    expect(report.ok).toBe(false);
  });

  it("reports a missing or foreign manifest and an incomplete export", async () => {
    expect((await validateReviewFolder([])).manifestError).toMatch(/missing/);
    expect(
      (await validateReviewFolder([{ path: REVIEW_MANIFEST_PATH, contents: '{"format":"x"}' }])).manifestError,
    ).toMatch(/not an Accord review manifest/);
    const partial = await exportReviewFolder([snap(1)], { requestedIds: [1, 2] });
    const report = await validateReviewFolder(partial.files);
    expect(report.ok).toBe(true);
    expect(report.exportIncomplete).toEqual(["2"]);
  });

  it("path guard", () => {
    for (const bad of ["", "/a", "a/../b", "./a", "a//b", "C:/x", "a\\b", "a\u0000b"]) {
      expect(isSafeReviewPath(bad)).toBe(false);
    }
    expect(isSafeReviewPath("proposals/proposal-1.json")).toBe(true);
  });
});

describe("verifySnapshotAgainstLive (#1255)", () => {
  it("matches when nothing changed", async () => {
    const result = await verifySnapshotAgainstLive(snap(1), async () => snap(1, {}, 1500));
    expect(result).toMatchObject({ state: "match", snapshotLedger: 1000, liveLedger: 1500, differences: [] });
  });

  it("reports an unavailable RPC separately from a mismatch", async () => {
    const result = await verifySnapshotAgainstLive(snap(1), async () => {
      throw new Error("connect ECONNREFUSED");
    });
    expect(result.state).toBe("rpc-unavailable");
    expect(result.error).toMatch(/ECONNREFUSED/);
    expect(result.differences).toEqual([]);
  });

  it("flags changed terms as a mismatch", async () => {
    const live = snap(1, {
      kind: { Transfer: [{ to: OWNER_B, token: TOKEN, amount: 999n }] },
    });
    const result = await verifySnapshotAgainstLive(snap(1), async () => live);
    expect(result.state).toBe("terms-mismatch");
    expect(result.differences.map((d) => d.field)).toEqual(["kind"]);
  });

  it("flags moved approvals as stale, with withdrawn approvers", async () => {
    const live = snap(1, { approvals: 0, approval_weight: 0 }, 1200, []);
    const result = await verifySnapshotAgainstLive(snap(1), async () => live);
    expect(result.state).toBe("stale-approvals");
    expect(result.withdrawnApprovers).toEqual([OWNER_A]);
    expect(result.differences.every((d) => d.kind === "progress")).toBe(true);
  });

  it("refuses to compare across contracts", async () => {
    const other = { ...snap(1), contractId: "COTHER" };
    expect((await verifySnapshotAgainstLive(snap(1), async () => other)).state).toBe("wrong-contract");
  });

  it("diffSnapshots splits terms from progress", () => {
    const diffs = diffSnapshots(snap(1), snap(1, { description: "changed", status: "Ready" }));
    expect(diffs).toEqual([
      { field: "description", kind: "terms", before: "Grant payout 1", after: "changed" },
      { field: "status", kind: "progress", before: "Pending", after: "Ready" },
    ]);
  });
});
