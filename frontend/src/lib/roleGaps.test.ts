import { describe, expect, it } from "vitest";
import { previewRoleGaps } from "./workflows";
import type { Owner } from "../types/accord";

const owner = (addr: string, roles: Owner["roles"]): Owner => ({
  address: addr,
  fullAddress: addr,
  label: addr,
  roles,
});

describe("previewRoleGaps (#1242)", () => {
  const owners = [
    owner("GOUT", ["Approver", "Executor"]),
    owner("GB", ["Approver"]),
    owner("GC", ["Proposer"]),
  ];

  it("computes remaining holders per role", () => {
    expect(previewRoleGaps(owners, "GOUT").remaining).toEqual({
      Approver: 1,
      Executor: 0,
      Proposer: 1,
    });
  });

  it("highlights roles losing their last holder", () => {
    expect(previewRoleGaps(owners, "GOUT").gaps).toEqual(["Executor"]);
  });

  it("reports no gaps when the address holds no unique role", () => {
    expect(previewRoleGaps(owners, "GC").gaps).toEqual(["Proposer"]);
    expect(previewRoleGaps(owners, "GNOBODY").gaps).toEqual([]);
  });
});
