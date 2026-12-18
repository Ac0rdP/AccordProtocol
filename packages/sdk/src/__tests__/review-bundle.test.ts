import { describe, expect, it, vi } from "vitest";
import { parseReviewBundle, REVIEW_BUNDLE_FIXTURES } from "../review-bundle.js";

describe("Portable review bundle fixtures (#1258)", () => {
  it("parses valid transfer and governance review bundle fixtures without invoking wallet or RPC", () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("RPC must never be called when parsing review bundles");
    });
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const transferResult = parseReviewBundle(JSON.stringify(REVIEW_BUNDLE_FIXTURES.transfer));
      expect(transferResult.ok).toBe(true);
      if (transferResult.ok) {
        expect(transferResult.bundle.bundleType).toBe("transfer");
        expect(transferResult.bundle.proposal.action.kind).toBe("transfer");
        expect(transferResult.bundle.proposal.id).toBe(101);
      }

      const govResult = parseReviewBundle(REVIEW_BUNDLE_FIXTURES.governance);
      expect(govResult.ok).toBe(true);
      if (govResult.ok) {
        expect(govResult.bundle.bundleType).toBe("governance");
        expect(govResult.bundle.proposal.action.kind).toBe("governance");
        expect(govResult.bundle.approvals).toHaveLength(2);
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects malformed bundle fixtures with descriptive errors", () => {
    const badJson = parseReviewBundle(REVIEW_BUNDLE_FIXTURES.malformed.invalidJson);
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.errors[0]).toMatch(/valid JSON/i);
    }

    const badVersion = parseReviewBundle(REVIEW_BUNDLE_FIXTURES.malformed.unsupportedVersion);
    expect(badVersion.ok).toBe(false);
    if (!badVersion.ok) {
      expect(badVersion.errors.some((e) => /schemaVersion/i.test(e))).toBe(true);
      expect(badVersion.errors.some((e) => /proposal object/i.test(e))).toBe(true);
    }

    const mismatched = parseReviewBundle(REVIEW_BUNDLE_FIXTURES.malformed.mismatchedAction);
    expect(mismatched.ok).toBe(false);
    if (!mismatched.ok) {
      expect(mismatched.errors.some((e) => /does not match bundleType/i.test(e))).toBe(true);
    }
  });
});
