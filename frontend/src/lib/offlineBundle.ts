/**
 * Pure parser for proposal review bundles (#1252). The bundle is untrusted
 * historical data: this module only validates JSON shape. It performs no
 * network calls and has no access to a wallet.
 */
export const OFFLINE_BUNDLE_VERSION = 1;
/** Bundles larger than this are refused before parsing. */
export const MAX_OFFLINE_BUNDLE_BYTES = 256 * 1024;

export interface OfflineBundle {
  version: number;
  network: string;
  treasury: string;
  ledger: string;
  capturedAt?: string;
  proposal: Record<string, string | number | null>;
  approvals: Array<{ approver: string; weight: string }>;
}

export function parseOfflineBundle(raw: string): OfflineBundle {
  if (raw.length > MAX_OFFLINE_BUNDLE_BYTES) throw new Error("Bundle is too large to open.");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Bundle is not valid JSON.");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("Bundle must be a JSON object.");
  }
  const b = data as Partial<OfflineBundle>;
  if (b.version !== OFFLINE_BUNDLE_VERSION) throw new Error(`Unsupported bundle version: ${String(b.version)}.`);
  if (
    typeof b.network !== "string" ||
    typeof b.treasury !== "string" ||
    typeof b.ledger !== "string" ||
    typeof b.proposal !== "object" ||
    b.proposal === null ||
    Array.isArray(b.proposal) ||
    !Array.isArray(b.approvals)
  ) {
    throw new Error("Bundle is missing required fields.");
  }
  if (b.capturedAt !== undefined && (typeof b.capturedAt !== "string" || Number.isNaN(Date.parse(b.capturedAt)))) {
    throw new Error("Bundle capturedAt is not a valid timestamp.");
  }
  for (const a of b.approvals) {
    if (!a || typeof a.approver !== "string" || typeof a.weight !== "string") {
      throw new Error("Bundle has a malformed approval.");
    }
  }
  return b as OfflineBundle;
}
