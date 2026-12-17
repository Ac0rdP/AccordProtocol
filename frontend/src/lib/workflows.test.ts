import { describe, expect, it } from "vitest";
import { isValidWebhookUrl, validateWebhookDraft } from "./workflows";

describe("workflow webhook helpers", () => {
  it("accepts public HTTPS Zapier and generic webhook URLs and rejects private/HTTP URLs", () => {
    expect(isValidWebhookUrl("https://hooks.zapier.com/hooks/catch/1234/abcd/")).toBe(true);
    expect(isValidWebhookUrl("http://hooks.zapier.com/hooks/catch/1234/abcd/")).toBe(false);
    expect(isValidWebhookUrl("https://127.0.0.1/hook")).toBe(false);
    expect(isValidWebhookUrl("https://localhost:8080/hook")).toBe(false);
    expect(isValidWebhookUrl("https://192.168.1.10/hook")).toBe(false);
  });

  it("validates webhook drafts for name, url, and trigger events", () => {
    const errors = validateWebhookDraft({
      name: "  ",
      targetType: "zapier",
      url: "http://bad.example.com",
      events: [],
    });
    expect(Object.keys(errors)).toEqual(["name", "url", "events"]);
  });
});

import {
  detectStaleHandoverPlan,
  exportSanitizedHandoverChecklist,
  requiresRefreshedPreview,
  verifyDepartureCompletion,
  type HandoverPlan,
} from "./workflows";

// Synthetic fixtures: no live treasury access required.
const plan: HandoverPlan = {
  network: "testnet",
  contractId: "CTREASURY1",
  sourceMembership: { GA: 2, GB: 1 },
  tasks: [
    { id: "t1", title: "Rotate signer", status: "done", proposalId: 7, privateNote: "secret", contactAlias: "bob-phone" },
    { id: "t2", title: "Update docs", status: "open" },
  ],
};

describe("stale handover plans", () => {
  it("is fresh when membership and weights match", () => {
    const r = detectStaleHandoverPlan(plan, { contractId: "CTREASURY1", membership: { GA: 2, GB: 1 } });
    expect(r.stale).toBe(false);
    expect(requiresRefreshedPreview(r)).toBe(false);
  });

  it("is stale when a weight changes, and reports the diff", () => {
    const r = detectStaleHandoverPlan(plan, { contractId: "CTREASURY1", membership: { GA: 3, GB: 1 } });
    expect(requiresRefreshedPreview(r)).toBe(true);
    expect(r).toMatchObject({ reason: "membership-changed", diff: { weightChanged: [{ address: "GA", from: 2, to: 3 }] } });
  });

  it("is stale when members are added/removed", () => {
    const r = detectStaleHandoverPlan(plan, { contractId: "CTREASURY1", membership: { GA: 2, GC: 1 } });
    expect(r).toMatchObject({ stale: true, diff: { added: ["GC"], removed: ["GB"] } });
  });

  it("edge case: a different treasury is always stale", () => {
    expect(detectStaleHandoverPlan(plan, { contractId: "COTHER", membership: plan.sourceMembership })).toEqual({
      stale: true,
      reason: "treasury-mismatch",
    });
  });
});

describe("departure completion", () => {
  it("completes when owner is gone and no dependencies remain", () => {
    const checks = verifyDepartureCompletion({
      departingAddress: "GB",
      membership: { ok: true, value: { GA: 2 } },
      dependencies: { ok: true, value: [] },
    });
    expect(checks.every((c) => c.status === "complete")).toBe(true);
  });

  it("edge case: failed reads keep checks open", () => {
    const checks = verifyDepartureCompletion({
      departingAddress: "GB",
      membership: { ok: false, error: "rpc down" },
      dependencies: { ok: false, error: "timeout" },
    });
    expect(checks.map((c) => c.status)).toEqual(["open", "open"]);
  });
});

describe("sanitized handover export", () => {
  it("keeps status and proposal refs, drops private notes and aliases", () => {
    const out = exportSanitizedHandoverChecklist(plan);
    expect(out.tasks[0]).toEqual({ id: "t1", title: "Rotate signer", status: "done", proposalId: 7 });
    const json = JSON.stringify(out);
    expect(json).not.toContain("secret");
    expect(json).not.toContain("bob-phone");
    expect(out.tasks[1]).not.toHaveProperty("proposalId");
  });
});
