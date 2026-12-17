import { describe, expect, it } from "vitest";
import { simulateHandoverPlan } from "./workflows";

describe("simulateHandoverPlan (#1245)", () => {
  const owners = [
    { address: "GA", weight: 1 },
    { address: "GB", weight: 1 },
    { address: "GDEPARTING", weight: 1 },
  ];

  it("accepts a plan that adds a successor before removing the departing owner", () => {
    const result = simulateHandoverPlan(owners, 2, [
      { type: "add_owner", address: "GSUCCESSOR", weight: 1 },
      { type: "grant_role", address: "GSUCCESSOR", role: "Approver" },
      { type: "remove_owner", address: "GDEPARTING" },
    ]);
    expect(result.valid).toBe(true);
  });

  it("rejects a plan that removes the departing owner before the threshold is reachable", () => {
    const result = simulateHandoverPlan(owners, 3, [
      { type: "remove_owner", address: "GDEPARTING" },
      { type: "add_owner", address: "GSUCCESSOR", weight: 1 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/unreachable/i);
  });

  it("never mutates the caller's owners array", () => {
    const snapshot = JSON.stringify(owners);
    simulateHandoverPlan(owners, 2, [{ type: "remove_owner", address: "GDEPARTING" }]);
    expect(JSON.stringify(owners)).toBe(snapshot);
  });

  it("never submits anything — it only returns a validation result", () => {
    const result = simulateHandoverPlan(owners, 2, [
      { type: "remove_owner", address: "GDEPARTING" },
    ]);
    expect(Object.keys(result).sort()).toEqual(["valid"]);
  });
});
