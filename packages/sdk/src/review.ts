/**
 * Offline proposal review (#1254–#1257).
 *
 * A *snapshot* records a proposal's terms and approval state at one ledger. A
 * *review folder* holds several snapshots plus a `manifest.json` listing each
 * file's SHA-256 digest, so a reviewer can check a folder offline before
 * reading it.
 *
 * Everything here treats its input as untrusted historical data: it parses,
 * hashes and compares, and never signs, submits or calls a wallet. The only
 * network access is the caller-supplied `loadLive` in
 * `verifySnapshotAgainstLive`, which is a read.
 *
 * Dependency-free (WebCrypto for SHA-256), so it tree-shakes away from
 * `AccordClient` and `@stellar/stellar-sdk`.
 */

import type { Proposal } from "./types.js";

export const SNAPSHOT_FORMAT = "accord.proposal-snapshot" as const;
export const SNAPSHOT_VERSION = 1 as const;
export const REVIEW_MANIFEST_FORMAT = "accord.review-folder" as const;
export const REVIEW_MANIFEST_VERSION = 1 as const;
export const REVIEW_MANIFEST_PATH = "manifest.json";
/** Snapshots larger than this are refused before parsing. */
export const MAX_SNAPSHOT_BYTES = 256 * 1024;

export class ReviewBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewBundleError";
  }
}

/** JSON-safe copy of a proposal: integers as decimal strings, nothing truncated. */
export interface SnapshotProposal {
  id: string;
  proposer: string;
  description: string;
  status: string;
  category: string;
  deadline: string;
  ready_at: string;
  approvals: number;
  approval_weight: number;
  quorum_weight: number;
  attachment_hash: string | null;
  /** The proposal kind with every bigint turned into a decimal string. */
  kind: unknown;
}

export interface ProposalSnapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  contractId: string;
  networkPassphrase: string;
  /** Ledger sequence the proposal was read at. */
  ledger: number;
  /** ISO-8601 capture time, informational only. */
  capturedAt: string;
  proposal: SnapshotProposal;
  /** Owners whose approval was recorded at `ledger`, if known. */
  approvers: string[];
}

// ─── canonical JSON and digests ──────────────────────────────────────────────

function toJsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = toJsonSafe(v);
    return out;
  }
  return value;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: keys sorted recursively, two-space indent, trailing newline. */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeysDeep(toJsonSafe(value)), null, 2)}\n`;
}

function toBytes(contents: string | Uint8Array): Uint8Array {
  return typeof contents === "string" ? new TextEncoder().encode(contents) : contents;
}

/** Lowercase hex SHA-256 of the exact bytes (strings are UTF-8 encoded). */
export async function sha256Hex(contents: string | Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new ReviewBundleError("SHA-256 needs WebCrypto (crypto.subtle), which is unavailable here.");
  const bytes = toBytes(contents);
  const digest = await subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ─── snapshots ───────────────────────────────────────────────────────────────

export interface SnapshotContext {
  contractId: string;
  networkPassphrase: string;
  ledger: number;
  capturedAt?: Date | string;
  approvers?: string[];
}

export function snapshotFromProposal(proposal: Proposal, ctx: SnapshotContext): ProposalSnapshot {
  if (!Number.isSafeInteger(ctx.ledger) || ctx.ledger <= 0) {
    throw new ReviewBundleError("ledger must be a positive integer");
  }
  const capturedAt =
    ctx.capturedAt instanceof Date ? ctx.capturedAt.toISOString() : (ctx.capturedAt ?? new Date().toISOString());
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    contractId: ctx.contractId,
    networkPassphrase: ctx.networkPassphrase,
    ledger: ctx.ledger,
    capturedAt,
    proposal: {
      id: proposal.id.toString(),
      proposer: proposal.proposer,
      description: proposal.description,
      status: proposal.status,
      category: proposal.category,
      deadline: proposal.deadline.toString(),
      ready_at: proposal.ready_at.toString(),
      approvals: proposal.approvals,
      approval_weight: proposal.approval_weight,
      quorum_weight: proposal.quorum_weight,
      attachment_hash: proposal.attachment_hash,
      kind: toJsonSafe(proposal.kind),
    },
    approvers: [...(ctx.approvers ?? [])].sort(),
  };
}

const UINT_RE = /^\d{1,39}$/;

function expect(cond: unknown, message: string): asserts cond {
  if (!cond) throw new ReviewBundleError(`invalid snapshot: ${message}`);
}

/**
 * Parses an untrusted snapshot file. Unknown formats, wrong types and
 * oversized input are refused; nothing in the file is executed or followed.
 */
export function parseProposalSnapshot(contents: string | Uint8Array): ProposalSnapshot {
  const bytes = toBytes(contents);
  if (bytes.length > MAX_SNAPSHOT_BYTES) throw new ReviewBundleError("invalid snapshot: file too large");
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ReviewBundleError("invalid snapshot: not UTF-8 JSON");
  }
  const s = raw as Record<string, unknown>;
  expect(s && typeof s === "object" && !Array.isArray(s), "not an object");
  expect(s.format === SNAPSHOT_FORMAT, "unknown format");
  expect(s.version === SNAPSHOT_VERSION, "unsupported version");
  expect(typeof s.contractId === "string", "contractId");
  expect(typeof s.networkPassphrase === "string", "networkPassphrase");
  expect(Number.isSafeInteger(s.ledger) && (s.ledger as number) > 0, "ledger");
  expect(typeof s.capturedAt === "string", "capturedAt");
  expect(Array.isArray(s.approvers) && s.approvers.every((a) => typeof a === "string"), "approvers");
  const p = s.proposal as Record<string, unknown>;
  expect(p && typeof p === "object" && !Array.isArray(p), "proposal");
  for (const key of ["id", "deadline", "ready_at"] as const) {
    expect(typeof p[key] === "string" && UINT_RE.test(p[key] as string), `proposal.${key}`);
  }
  for (const key of ["proposer", "description", "status", "category"] as const) {
    expect(typeof p[key] === "string", `proposal.${key}`);
  }
  for (const key of ["approvals", "approval_weight", "quorum_weight"] as const) {
    expect(Number.isSafeInteger(p[key]) && (p[key] as number) >= 0, `proposal.${key}`);
  }
  expect(p.attachment_hash === null || typeof p.attachment_hash === "string", "proposal.attachment_hash");
  expect("kind" in p, "proposal.kind");
  return raw as ProposalSnapshot;
}

// ─── review folder export (#1256) ────────────────────────────────────────────

export interface ReviewManifestEntry {
  proposalId: string;
  path: string;
  sha256: string;
  ledger: number;
}

export interface ReviewManifest {
  format: typeof REVIEW_MANIFEST_FORMAT;
  version: typeof REVIEW_MANIFEST_VERSION;
  createdAt: string;
  /** False when a requested proposal could not be exported. */
  complete: boolean;
  /** Requested proposal ids that are not in the folder. */
  missing: string[];
  entries: ReviewManifestEntry[];
}

export interface ReviewFolderFile {
  /** Path relative to the review folder, `/`-separated. */
  path: string;
  contents: string | Uint8Array;
}

export interface ReviewFolderExport {
  files: ReviewFolderFile[];
  manifest: ReviewManifest;
  complete: boolean;
  missing: string[];
}

export function snapshotFileName(proposalId: string): string {
  if (!UINT_RE.test(proposalId)) throw new ReviewBundleError(`invalid proposal id ${JSON.stringify(proposalId)}`);
  return `proposals/proposal-${proposalId}.json`;
}

/**
 * Builds a review folder from snapshots. Duplicate proposal ids are refused.
 * When `requestedIds` is given, ids without a snapshot are reported in
 * `missing` and the manifest is marked incomplete rather than failing.
 */
export async function exportReviewFolder(
  snapshots: ProposalSnapshot[],
  opts: { requestedIds?: Array<string | number | bigint>; createdAt?: Date | string } = {},
): Promise<ReviewFolderExport> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const snap of snapshots) {
    const id = snap.proposal.id;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size > 0) {
    throw new ReviewBundleError(`duplicate proposal ids in export: ${[...duplicates].sort().join(", ")}`);
  }

  const sorted = [...snapshots].sort((a, b) => compareIds(a.proposal.id, b.proposal.id));
  const files: ReviewFolderFile[] = [];
  const entries: ReviewManifestEntry[] = [];
  for (const snap of sorted) {
    const path = snapshotFileName(snap.proposal.id);
    const contents = canonicalJson(snap);
    files.push({ path, contents });
    entries.push({ proposalId: snap.proposal.id, path, sha256: await sha256Hex(contents), ledger: snap.ledger });
  }

  const requested = [...new Set((opts.requestedIds ?? []).map((id) => id.toString()))];
  const missing = requested.filter((id) => !seen.has(id)).sort(compareIds);
  const createdAt =
    opts.createdAt instanceof Date ? opts.createdAt.toISOString() : (opts.createdAt ?? new Date().toISOString());
  const manifest: ReviewManifest = {
    format: REVIEW_MANIFEST_FORMAT,
    version: REVIEW_MANIFEST_VERSION,
    createdAt,
    complete: missing.length === 0,
    missing,
    entries,
  };
  files.push({ path: REVIEW_MANIFEST_PATH, contents: canonicalJson(manifest) });
  return { files, manifest, complete: manifest.complete, missing };
}

function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

// ─── review folder validation (#1257) ────────────────────────────────────────

/**
 * True for a plain relative path that stays inside the folder: no absolute
 * paths, drive letters, backslashes, `.`/`..` segments, empty segments or
 * control characters.
 */
export function isSafeReviewPath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0 || path.length > 512) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(path)) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  return path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

export interface ReviewFolderReport {
  /** True only when every listed file is present and unmodified, nothing extra is present, and no path was rejected. */
  ok: boolean;
  /** Manifest problems that stop the check (missing, unparseable, wrong format). */
  manifestError: string | null;
  /** Whether the exporter marked the folder incomplete, with the ids it could not export. */
  exportIncomplete: string[];
  verified: string[];
  missing: string[];
  modified: string[];
  unlisted: string[];
  /** Paths outside the folder, from the manifest or the folder itself. Never read. */
  rejectedPaths: string[];
  /** Manifest entries listed more than once (by path or proposal id). */
  duplicateEntries: string[];
}

function emptyReport(): ReviewFolderReport {
  return {
    ok: false,
    manifestError: null,
    exportIncomplete: [],
    verified: [],
    missing: [],
    modified: [],
    unlisted: [],
    rejectedPaths: [],
    duplicateEntries: [],
  };
}

/**
 * Checks a review folder offline against its manifest. `files` are the
 * folder's files with paths relative to the folder (as a directory picker's
 * `webkitRelativePath` minus the top folder name).
 */
export async function validateReviewFolder(files: ReviewFolderFile[]): Promise<ReviewFolderReport> {
  const report = emptyReport();
  const byPath = new Map<string, ReviewFolderFile>();
  for (const file of files) {
    if (!isSafeReviewPath(file.path)) {
      report.rejectedPaths.push(file.path);
      continue;
    }
    byPath.set(file.path, file);
  }

  const manifestFile = byPath.get(REVIEW_MANIFEST_PATH);
  if (!manifestFile) {
    report.manifestError = `${REVIEW_MANIFEST_PATH} is missing`;
    return finish(report);
  }
  let manifest: ReviewManifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(toBytes(manifestFile.contents)));
  } catch {
    report.manifestError = `${REVIEW_MANIFEST_PATH} is not valid JSON`;
    return finish(report);
  }
  if (
    !manifest ||
    manifest.format !== REVIEW_MANIFEST_FORMAT ||
    manifest.version !== REVIEW_MANIFEST_VERSION ||
    !Array.isArray(manifest.entries)
  ) {
    report.manifestError = `${REVIEW_MANIFEST_PATH} is not an Accord review manifest`;
    return finish(report);
  }
  if (manifest.complete === false || (Array.isArray(manifest.missing) && manifest.missing.length > 0)) {
    report.exportIncomplete = (Array.isArray(manifest.missing) ? manifest.missing : []).map(String);
  }

  const listed = new Set<string>([REVIEW_MANIFEST_PATH]);
  const ids = new Set<string>();
  for (const entry of manifest.entries) {
    const path = entry?.path;
    if (typeof path !== "string" || !isSafeReviewPath(path) || path === REVIEW_MANIFEST_PATH) {
      report.rejectedPaths.push(String(path));
      continue;
    }
    const id = String(entry.proposalId);
    if (listed.has(path) || ids.has(id)) {
      report.duplicateEntries.push(path);
      continue;
    }
    listed.add(path);
    ids.add(id);
    const file = byPath.get(path);
    if (!file) {
      report.missing.push(path);
      continue;
    }
    const digest = await sha256Hex(file.contents);
    if (typeof entry.sha256 !== "string" || digest !== entry.sha256.toLowerCase()) {
      report.modified.push(path);
    } else {
      report.verified.push(path);
    }
  }
  for (const path of byPath.keys()) {
    if (!listed.has(path)) report.unlisted.push(path);
  }
  return finish(report);
}

function finish(report: ReviewFolderReport): ReviewFolderReport {
  for (const key of ["verified", "missing", "modified", "unlisted", "rejectedPaths", "duplicateEntries"] as const) {
    report[key].sort();
  }
  report.ok =
    report.manifestError === null &&
    report.missing.length === 0 &&
    report.modified.length === 0 &&
    report.unlisted.length === 0 &&
    report.rejectedPaths.length === 0 &&
    report.duplicateEntries.length === 0;
  return report;
}

// ─── snapshot diff and live verification (#1253, #1255) ─────────────────────

/** Fields that define what a proposal does. A change here is a term mismatch. */
const TERM_FIELDS = ["proposer", "description", "category", "deadline", "kind", "attachment_hash"] as const;
/** Fields that move as owners act. A change here makes recorded approvals stale. */
const PROGRESS_FIELDS = ["status", "ready_at", "approvals", "approval_weight", "quorum_weight"] as const;

export interface SnapshotDifference {
  field: string;
  kind: "terms" | "progress";
  before: string;
  after: string;
}

/** Field-level differences between two snapshots of the same proposal. */
export function diffSnapshots(before: ProposalSnapshot, after: ProposalSnapshot): SnapshotDifference[] {
  const diffs: SnapshotDifference[] = [];
  const show = (v: unknown) => (typeof v === "string" ? v : canonicalJson(v).trimEnd());
  for (const field of TERM_FIELDS) {
    const a = show(before.proposal[field]);
    const b = show(after.proposal[field]);
    if (a !== b) diffs.push({ field, kind: "terms", before: a, after: b });
  }
  for (const field of PROGRESS_FIELDS) {
    const a = show(before.proposal[field]);
    const b = show(after.proposal[field]);
    if (a !== b) diffs.push({ field, kind: "progress", before: a, after: b });
  }
  const a = [...before.approvers].sort().join(",");
  const b = [...after.approvers].sort().join(",");
  if (a !== b) diffs.push({ field: "approvers", kind: "progress", before: a, after: b });
  return diffs;
}

export type LiveVerificationState =
  /** Live terms and approvals equal the snapshot. */
  | "match"
  /** What the proposal does differs from the snapshot. */
  | "terms-mismatch"
  /** Terms match, but approvals or status moved since the snapshot. */
  | "stale-approvals"
  /** The live read failed; nothing is known about the current state. */
  | "rpc-unavailable"
  /** The snapshot belongs to another contract or network. */
  | "wrong-contract";

export interface LiveVerification {
  state: LiveVerificationState;
  snapshotLedger: number;
  liveLedger: number | null;
  differences: SnapshotDifference[];
  /** Approvers in the snapshot that the live state no longer records. */
  withdrawnApprovers: string[];
  error: string | null;
}

/**
 * Compares an imported snapshot with the proposal's current on-chain state.
 * `loadLive` only reads (for example `client.captureProposalSnapshot`); this
 * function never signs or submits anything. A failed read is reported as
 * `rpc-unavailable`, never as a mismatch.
 */
export async function verifySnapshotAgainstLive(
  snapshot: ProposalSnapshot,
  loadLive: (proposalId: string) => Promise<ProposalSnapshot>,
): Promise<LiveVerification> {
  const base = { snapshotLedger: snapshot.ledger, withdrawnApprovers: [] as string[] };
  let live: ProposalSnapshot;
  try {
    live = await loadLive(snapshot.proposal.id);
  } catch (err) {
    return {
      ...base,
      state: "rpc-unavailable",
      liveLedger: null,
      differences: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (live.contractId !== snapshot.contractId || live.networkPassphrase !== snapshot.networkPassphrase) {
    return { ...base, state: "wrong-contract", liveLedger: live.ledger, differences: [], error: null };
  }
  const differences = diffSnapshots(snapshot, live);
  const liveApprovers = new Set(live.approvers);
  const withdrawnApprovers = snapshot.approvers.filter((a) => !liveApprovers.has(a)).sort();
  const state: LiveVerificationState = differences.some((d) => d.kind === "terms")
    ? "terms-mismatch"
    : differences.length > 0
      ? "stale-approvals"
      : "match";
  return { ...base, state, liveLedger: live.ledger, differences, withdrawnApprovers, error: null };
}
