import { describe, expect, it } from "vitest";
import { getDelegationDependencies } from "./workflows";
import type { Delegation } from "../types/accord";

const NOW = 1_800_000_000;
const d = (o: Partial<Delegation>): Delegation => ({
  delegator: "GA",
  delegate: "GB",
  weight: 1,
  expiry: "",
  expiryTs: NOW + 1000,
  active: true,
  ...o,
});

describe("getDelegationDependencies (#1241)", () => {
  it("lists active incoming and outgoing delegations", () => {
    const incoming = d({ delegator: "GA", delegate: "GOUT" });
    const outgoing = d({ delegator: "GOUT", delegate: "GB" });
    const result = getDelegationDependencies([incoming, outgoing, d({})], "GOUT", NOW);
    expect(result.incoming).toEqual([incoming]);
    expect(result.outgoing).toEqual([outgoing]);
  });

  it("excludes expired and inactive delegations", () => {
    const expired = d({ delegate: "GOUT", expiryTs: NOW - 1 });
    const inactive = d({ delegator: "GOUT", active: false });
    expect(getDelegationDependencies([expired, inactive], "GOUT", NOW)).toEqual({
      incoming: [],
      outgoing: [],
    });
  });
});
