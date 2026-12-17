/**
 * Portable offline proposal review bundle parser and synthetic fixtures (#1258).
 *
 * Review bundles are treated strictly as untrusted historical data. Parsing and
 * inspecting a bundle performs pure validation only and never invokes a wallet,
 * signer, or RPC endpoint.
 */

export const REVIEW_BUNDLE_SCHEMA_VERSION = 1 as const;

export type ReviewBundleType = "transfer" | "governance";

export interface ReviewBundleTransferAction {
  kind: "transfer";
  token: string;
  recipient: string;
  /** Token amount in base units as a decimal string. */
  amount: string;
}

export interface ReviewBundleGovernanceAction {
  kind: "governance";
  changeType: "update_threshold" | "add_owner" | "remove_owner";
  previousThreshold?: number;
  newThreshold?: number;
  targetOwner?: string;
}

export type ReviewBundleAction =
  | ReviewBundleTransferAction
  | ReviewBundleGovernanceAction;

export interface PortableReviewBundle {
  schemaVersion: 1;
  bundleType: ReviewBundleType;
  treasuryId: string;
  exportedAt: string;
  proposal: {
    id: number;
    proposer: string;
    description: string;
    threshold: number;
    deadline: string;
    action: ReviewBundleAction;
  };
  approvals: Array<{
    owner: string;
    weight: number;
    approvedAt: string;
  }>;
}

export type ReviewBundleParseResult =
  | { ok: true; bundle: PortableReviewBundle }
  | { ok: false; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses and validates a JSON string or unknown object as a portable review
 * bundle without touching any wallet or network APIs.
 */
export function parseReviewBundle(input: unknown): ReviewBundleParseResult {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, errors: ["Bundle is not valid JSON."] };
    }
  }

  if (!isRecord(raw)) {
    return { ok: false, errors: ["Bundle root must be a JSON object."] };
  }

  const errors: string[] = [];

  if (raw.schemaVersion !== REVIEW_BUNDLE_SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion: expected ${REVIEW_BUNDLE_SCHEMA_VERSION}.`);
  }

  if (raw.bundleType !== "transfer" && raw.bundleType !== "governance") {
    errors.push("bundleType must be 'transfer' or 'governance'.");
  }

  if (typeof raw.treasuryId !== "string" || raw.treasuryId.trim().length === 0) {
    errors.push("treasuryId must be a non-empty string.");
  }

  if (typeof raw.exportedAt !== "string" || Number.isNaN(Date.parse(raw.exportedAt))) {
    errors.push("exportedAt must be a valid ISO-8601 timestamp.");
  }

  if (!isRecord(raw.proposal)) {
    errors.push("proposal object is required.");
  } else {
    const p = raw.proposal;
    if (typeof p.id !== "number" || !Number.isInteger(p.id) || p.id < 1) {
      errors.push("proposal.id must be a positive integer.");
    }
    if (typeof p.proposer !== "string" || p.proposer.trim().length === 0) {
      errors.push("proposal.proposer must be a non-empty string.");
    }
    if (typeof p.description !== "string" || p.description.trim().length === 0) {
      errors.push("proposal.description must be a non-empty string.");
    }
    if (typeof p.threshold !== "number" || !Number.isInteger(p.threshold) || p.threshold < 1) {
      errors.push("proposal.threshold must be an integer >= 1.");
    }
    if (typeof p.deadline !== "string" || !/^\d+$/.test(p.deadline)) {
      errors.push("proposal.deadline must be a Unix timestamp decimal string.");
    }

    if (!isRecord(p.action)) {
      errors.push("proposal.action object is required.");
    } else if (p.action.kind === "transfer") {
      if (raw.bundleType !== "transfer") {
        errors.push("proposal.action.kind 'transfer' does not match bundleType.");
      }
      if (typeof p.action.token !== "string" || !p.action.token) {
        errors.push("transfer action requires token.");
      }
      if (typeof p.action.recipient !== "string" || !p.action.recipient) {
        errors.push("transfer action requires recipient.");
      }
      if (typeof p.action.amount !== "string" || !/^\d+$/.test(p.action.amount) || BigInt(p.action.amount) <= 0n) {
        errors.push("transfer action requires a positive integer amount string.");
      }
    } else if (p.action.kind === "governance") {
      if (raw.bundleType !== "governance") {
        errors.push("proposal.action.kind 'governance' does not match bundleType.");
      }
      const validChanges = ["update_threshold", "add_owner", "remove_owner"];
      if (typeof p.action.changeType !== "string" || !validChanges.includes(p.action.changeType)) {
        errors.push("governance action requires a valid changeType.");
      }
      if (
        p.action.changeType === "update_threshold" &&
        (typeof p.action.newThreshold !== "number" || !Number.isInteger(p.action.newThreshold) || p.action.newThreshold < 1)
      ) {
        errors.push("update_threshold governance action requires newThreshold >= 1.");
      }
    } else {
      errors.push("proposal.action.kind must be 'transfer' or 'governance'.");
    }
  }

  if (!Array.isArray(raw.approvals)) {
    errors.push("approvals must be an array.");
  } else {
    for (let i = 0; i < raw.approvals.length; i += 1) {
      const a = raw.approvals[i];
      if (
        !isRecord(a) ||
        typeof a.owner !== "string" ||
        !a.owner ||
        typeof a.weight !== "number" ||
        !Number.isInteger(a.weight) ||
        a.weight < 1 ||
        typeof a.approvedAt !== "string"
      ) {
        errors.push(`approvals[${i}] is malformed.`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, bundle: raw as unknown as PortableReviewBundle };
}

/**
 * Deterministic synthetic fixtures for offline proposal review (#1258):
 * one transfer bundle, one governance-change bundle, and malformed examples.
 */
export const REVIEW_BUNDLE_FIXTURES = {
  transfer: {
    schemaVersion: 1,
    bundleType: "transfer",
    treasuryId: "CFIXTURETREASURY0000000000000000000000000000000000000001",
    exportedAt: "2026-12-01T12:00:00.000Z",
    proposal: {
      id: 101,
      proposer: "GFIXTUREOWNER0000000000000000000000000000000000000000001",
      description: "Q4 security audit retainer payment",
      threshold: 2,
      deadline: "1796212800",
      action: {
        kind: "transfer",
        token: "CFIXTUREUSDC00000000000000000000000000000000000000000001",
        recipient: "GFIXTUREVENDOR000000000000000000000000000000000000000009",
        amount: "150000000000",
      },
    },
    approvals: [
      {
        owner: "GFIXTUREOWNER0000000000000000000000000000000000000000001",
        weight: 1,
        approvedAt: "2026-12-01T11:30:00.000Z",
      },
    ],
  } satisfies PortableReviewBundle,

  governance: {
    schemaVersion: 1,
    bundleType: "governance",
    treasuryId: "CFIXTURETREASURY0000000000000000000000000000000000000001",
    exportedAt: "2026-12-02T09:00:00.000Z",
    proposal: {
      id: 102,
      proposer: "GFIXTUREOWNER0000000000000000000000000000000000000000002",
      description: "Raise treasury quorum threshold from 2 to 3",
      threshold: 2,
      deadline: "1796299200",
      action: {
        kind: "governance",
        changeType: "update_threshold",
        previousThreshold: 2,
        newThreshold: 3,
      },
    },
    approvals: [
      {
        owner: "GFIXTUREOWNER0000000000000000000000000000000000000000002",
        weight: 1,
        approvedAt: "2026-12-02T08:45:00.000Z",
      },
      {
        owner: "GFIXTUREOWNER0000000000000000000000000000000000000000003",
        weight: 1,
        approvedAt: "2026-12-02T08:55:00.000Z",
      },
    ],
  } satisfies PortableReviewBundle,

  malformed: {
    invalidJson: "{ not valid json",
    unsupportedVersion: {
      schemaVersion: 99,
      bundleType: "transfer",
      treasuryId: "CFIXTURETREASURY0000000000000000000000000000000000000001",
      exportedAt: "2026-12-01T12:00:00.000Z",
      proposal: null,
      approvals: [],
    },
    mismatchedAction: {
      schemaVersion: 1,
      bundleType: "transfer",
      treasuryId: "CFIXTURETREASURY0000000000000000000000000000000000000001",
      exportedAt: "2026-12-01T12:00:00.000Z",
      proposal: {
        id: 103,
        proposer: "GFIXTUREOWNER0000000000000000000000000000000000000000001",
        description: "Mismatched bundle",
        threshold: 2,
        deadline: "1796212800",
        action: { kind: "governance", changeType: "update_threshold", newThreshold: 3 },
      },
      approvals: [],
    },
  },
} as const;
