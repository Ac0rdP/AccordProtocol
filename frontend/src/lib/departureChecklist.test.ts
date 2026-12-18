import { beforeEach, describe, expect, it } from "vitest";
import { loadDepartureChecklist, saveDepartureChecklist } from "./workflows";

describe("departure checklist (#1239)", () => {
  beforeEach(() => localStorage.clear());

  const a = { treasuryId: "t1", outgoingAddress: "GOUT1", targetDate: "2026-12-31" };
  const b = { treasuryId: "t1", outgoingAddress: "GOUT2", targetDate: "2027-01-15" };

  it("captures outgoing address, treasury and target date", () => {
    saveDepartureChecklist("GWALLET1", a);
    expect(loadDepartureChecklist("t1", "GWALLET1")).toEqual(a);
  });

  it("reloads the correct checklist after switching wallets twice", () => {
    saveDepartureChecklist("GWALLET1", a);
    saveDepartureChecklist("GWALLET2", b);
    loadDepartureChecklist("t1", "GWALLET2");
    loadDepartureChecklist("t1", "GWALLET1");
    expect(loadDepartureChecklist("t1", "GWALLET2")).toEqual(b);
    expect(loadDepartureChecklist("t1", "GWALLET1")).toEqual(a);
  });

  it("returns null for a treasury with no saved checklist", () => {
    expect(loadDepartureChecklist("other", "GWALLET1")).toBeNull();
  });
});
