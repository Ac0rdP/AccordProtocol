import { describe, expect, it } from "vitest";
import { summarizeBottlenecks, type StageObservation } from "./approvalBottlenecks";

const scope = { network: "testnet", treasury: "T1" };
const obs = (stage: string, waitSecs: number | null, treasury = "T1"): StageObservation => ({
  network: "testnet",
  treasury,
  stage,
  waitSecs,
});

describe("summarizeBottlenecks (#1238)", () => {
  it("summarizes each stage separately and scopes by treasury", () => {
    const rows = summarizeBottlenecks(
      [obs("approval", 10), obs("approval", 30), obs("execution", 5), obs("approval", 999, "T2")],
      scope,
      ["approval", "execution"],
    );
    expect(rows).toEqual([
      { stage: "approval", samples: 2, medianSecs: 20, maxSecs: 30 },
      { stage: "execution", samples: 1, medianSecs: 5, maxSecs: 5 },
    ]);
  });

  it("keeps unavailable stages as null instead of zero", () => {
    const rows = summarizeBottlenecks([obs("approval", null), obs("approval", 0)], scope, [
      "approval",
      "timelock",
    ]);
    expect(rows[0]).toMatchObject({ samples: 1, medianSecs: 0 });
    expect(rows[1]).toEqual({ stage: "timelock", samples: 0, medianSecs: null, maxSecs: null });
  });
});
