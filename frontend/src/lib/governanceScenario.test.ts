import { describe, expect, it } from "vitest";
import {
  GOVERNANCE_PRESETS,
  applyGovernancePreset,
  captureGovernanceSnapshot,
  createGovernanceScenario,
  exportGovernanceComparisonBrief,
  formatGovernanceComparisonBrief,
  indispensableSigners,
  recommendFeasibleThresholds,
  type ScenarioMember,
} from "./governanceHealth";

const SNAPSHOT_TIME = "2026-12-17T12:00:00.000Z";

const weighted: ScenarioMember[] = [
  { address: "alice", weight: 5, roles: ["Owner", "Approver"] },
  { address: "bob", weight: 3, roles: ["Approver"] },
  { address: "cara", weight: 2, roles: ["Owner"] },
];

function scenarioFrom(
  members: ScenarioMember[],
  threshold = 6,
  capturedAt = SNAPSHOT_TIME,
) {
  return createGovernanceScenario(captureGovernanceSnapshot(members, threshold, capturedAt));
}

describe("governance scenario presets (#1226)", () => {
  it("sets every owner to an equal weight and keeps the source snapshot", () => {
    const scenario = scenarioFrom(weighted);
    const next = applyGovernancePreset(scenario, GOVERNANCE_PRESETS.equalWeights);

    expect(next.members.map((member) => member.weight)).toEqual([1, 1, 1]);
    expect(next.source.members.map((member) => member.weight)).toEqual([5, 3, 2]);
    expect(next.source.capturedAt).toBe(SNAPSHOT_TIME);
    expect(next.source.threshold).toBe(6);
    expect(scenario.members.map((member) => member.weight)).toEqual([5, 3, 2]);
  });

  it("marks only the heaviest owner absent and still keeps them on the snapshot", () => {
    const scenario = scenarioFrom(weighted);
    const next = applyGovernancePreset(scenario, GOVERNANCE_PRESETS.singleOwnerAbsence);

    expect(next.absent).toEqual(["alice"]);
    expect(next.members.map((member) => member.address)).toEqual(["alice", "bob", "cara"]);
    expect(next.source.members).toHaveLength(3);
    expect(next.source.members[0].weight).toBe(5);
  });

  it("breaks an equal-weight tie toward the earlier owner and skips heavier viewers", () => {
    const scenario = scenarioFrom(
      [
        { address: "watcher", weight: 9, roles: ["Viewer"] },
        { address: "first", weight: 5, roles: ["Owner"] },
        { address: "second", weight: 5, roles: ["Approver"] },
      ],
      5,
    );
    const next = applyGovernancePreset(scenario, GOVERNANCE_PRESETS.singleOwnerAbsence);

    expect(next.absent).toEqual(["first"]);
    expect(next.members).toHaveLength(3);
    expect(next.source.members.map((member) => member.weight)).toEqual([9, 5, 5]);
  });

  it("does not mutate the source when the only owner is marked absent", () => {
    const only = [{ address: "solo", weight: 4, roles: ["Owner"] }];
    const scenario = scenarioFrom(only, 4);
    const next = applyGovernancePreset(scenario, GOVERNANCE_PRESETS.singleOwnerAbsence);

    expect(next.absent).toEqual(["solo"]);
    expect(scenario.absent).toEqual([]);
    expect(scenario.source.members[0].weight).toBe(4);
    expect(next.source.members[0]).toEqual(scenario.source.members[0]);
  });
});

describe("feasible threshold ranges (#1227)", () => {
  it("returns the inclusive range that needs two signers and survives one absence", () => {
    const scenario = scenarioFrom(
      [
        { address: "a", weight: 4, roles: ["Owner"] },
        { address: "b", weight: 4, roles: ["Owner"] },
        { address: "c", weight: 4, roles: ["Owner"] },
      ],
      4,
    );

    const recommendation = recommendFeasibleThresholds(scenario, 2, 1);

    expect(recommendation.conflict).toBeNull();
    expect(recommendation.min).toBe(5);
    expect(recommendation.max).toBe(8);
    expect(recommendation.thresholds).toEqual([5, 6, 7, 8]);
  });

  it("explains when the signer floor is above the weight left after absences", () => {
    const scenario = scenarioFrom(weighted, 6);
    const recommendation = recommendFeasibleThresholds(scenario, 2, 1);

    expect(recommendation.thresholds).toEqual([]);
    expect(recommendation.min).toBeNull();
    expect(recommendation.conflict).toMatch(/at least 6/);
    expect(recommendation.conflict).toMatch(/at most 5/);
    expect(recommendation.conflict).toMatch(/No threshold satisfies both/);
  });

  it("keeps a threshold that the remaining weight meets exactly", () => {
    const scenario = scenarioFrom(
      [
        { address: "a", weight: 4, roles: ["Owner"] },
        { address: "b", weight: 4, roles: ["Approver"] },
        { address: "c", weight: 2, roles: ["Owner"] },
      ],
      5,
    );

    const recommendation = recommendFeasibleThresholds(scenario, 2, 1);

    expect(recommendation.conflict).toBeNull();
    expect(recommendation.max).toBe(6);
    expect(recommendation.thresholds).toContain(6);
  });

  it("ignores viewer-only seats when the signer count cannot be met", () => {
    const scenario = scenarioFrom([
      { address: "signer", weight: 2, roles: ["Approver"] },
      { address: "watcher", weight: 9, roles: ["Viewer"] },
    ]);

    const recommendation = recommendFeasibleThresholds(scenario, 2, 0);

    expect(recommendation.thresholds).toEqual([]);
    expect(recommendation.conflict).toMatch(/exceeds the 1 eligible/);
  });
});

describe("governance comparison brief (#1228)", () => {
  it("includes the diff, indispensable signers, and snapshot time", () => {
    const scenario = applyGovernancePreset(scenarioFrom(weighted, 6), GOVERNANCE_PRESETS.equalWeights);
    const brief = exportGovernanceComparisonBrief(scenario, {
      availability: {
        alice: [{ day: 1, start: 9, end: 17 }],
        note: "private-vacation-window",
      },
    });

    expect(brief.hypothetical).toBe(true);
    expect(brief.disclaimer).toMatch(/Hypothetical/);
    expect(brief.snapshotTime).toBe(SNAPSHOT_TIME);
    expect(brief.changes.threshold).toEqual({ before: 6, after: 6 });
    expect(brief.changes.added).toEqual([]);
    expect(brief.changes.removed).toEqual([]);
    expect(brief.changes.changed.map((change) => change.address)).toEqual(["alice", "bob", "cara"]);
    expect(brief.changes.changed[0]).toMatchObject({
      beforeRoles: ["Owner", "Approver"],
      afterRoles: ["Owner", "Approver"],
    });
    expect(brief.indispensableSigners).toEqual(["alice", "bob", "cara"]);
    expect(formatGovernanceComparisonBrief(brief)).toContain(
      "alice: weight 5 → 1, roles Owner, Approver → Owner, Approver",
    );
    expect(JSON.stringify(brief)).not.toContain("private-vacation-window");
    expect(JSON.stringify(brief)).not.toContain("availability");
    expect(formatGovernanceComparisonBrief(brief)).toContain(`Snapshot time: ${SNAPSHOT_TIME}`);
  });

  it("keeps an unchanged scenario free of invented removals and labels a missing time unknown", () => {
    const scenario = scenarioFrom(
      [
        { address: "a", weight: 5, roles: ["Owner"] },
        { address: "b", weight: 5, roles: ["Owner"] },
      ],
      5,
      "   ",
    );
    const brief = exportGovernanceComparisonBrief(scenario);

    expect(brief.snapshotTime).toBeNull();
    expect(brief.changes.added).toEqual([]);
    expect(brief.changes.removed).toEqual([]);
    expect(brief.changes.changed).toEqual([]);
    expect(brief.indispensableSigners).toEqual([]);
    expect(indispensableSigners(scenario)).toEqual([]);
    expect(formatGovernanceComparisonBrief(brief)).toContain("Snapshot time: unknown");
    expect(formatGovernanceComparisonBrief(brief)).toContain("Hypothetical");
  });

  it("lists added owners separately from removed owners", () => {
    const scenario = scenarioFrom(weighted, 6);
    scenario.threshold = 4;
    scenario.members = [
      scenario.members[0],
      { address: "dana", weight: 1, roles: ["Approver"] },
    ];
    const brief = exportGovernanceComparisonBrief(scenario);
    const text = formatGovernanceComparisonBrief(brief);

    expect(brief.changes.threshold).toEqual({ before: 6, after: 4 });
    expect(brief.changes.added).toEqual(["dana"]);
    expect(brief.changes.removed).toEqual(["bob", "cara"]);
    expect(text).toContain("Added owners: dana");
    expect(text).toContain("Removed owners: bob, cara");
    expect(text).toContain("Threshold: 6 → 4");
  });
});

import {
  analyzeSignerRemovals,
  minimumSignerCoalition,
  resetGovernanceScenario,
} from "./governanceHealth";

describe("scenario reset (#1219)", () => {
  it("restores the snapshot roles, weights and threshold and clears absences", () => {
    const scenario = scenarioFrom(weighted, 6);
    const edited = applyGovernancePreset(scenario, GOVERNANCE_PRESETS.equalWeights);
    edited.threshold = 1;
    edited.members.pop();
    edited.absent = ["alice"];
    const reset = resetGovernanceScenario(edited);
    expect(reset.members).toEqual(weighted);
    expect(reset.threshold).toBe(6);
    expect(reset.absent).toEqual([]);
    reset.members[0].weight = 99;
    expect(reset.source.members[0].weight).toBe(5);
  });
});

describe("indispensable signers (#1221)", () => {
  it("treats remaining weight equal to the threshold as reachable", () => {
    const results = analyzeSignerRemovals(scenarioFrom(weighted, 5));
    expect(results.map((r) => [r.address, r.remainingWeight, r.quorumReachable])).toEqual([
      ["alice", 5, true],
      ["bob", 7, true],
      ["cara", 8, true],
    ]);
    expect(indispensableSigners(scenarioFrom(weighted, 6))).toEqual(["alice"]);
  });

  it("ignores viewers and absent owners", () => {
    const scenario = scenarioFrom(
      [...weighted, { address: "v", weight: 50, roles: ["Viewer"] }],
      5,
    );
    scenario.absent = ["cara"];
    // Without cara, removing bob leaves exactly 5 = threshold, so only alice is indispensable.
    expect(indispensableSigners(scenario)).toEqual(["alice"]);
  });
});

describe("minimum signer coalitions (#1220)", () => {
  function exhaustiveMin(weights: number[], threshold: number): number | null {
    let best: number | null = null;
    for (let mask = 0; mask < 1 << weights.length; mask += 1) {
      let sum = 0;
      let count = 0;
      weights.forEach((w, i) => {
        if (mask & (1 << i)) {
          sum += w;
          count += 1;
        }
      });
      if (sum >= threshold && (best === null || count < best)) best = count;
    }
    return best;
  }

  it("finds the fewest signers and one example set", () => {
    const result = minimumSignerCoalition(scenarioFrom(weighted, 6));
    expect(result).toEqual({ size: 2, example: ["alice", "bob"], weight: 8 });
  });

  it("matches exhaustive search on small weighted fixtures", () => {
    const fixtures = [[1, 1, 1, 1], [5, 3, 2], [7, 1, 1, 1, 1], [4, 4, 3, 2, 2], [9, 2]];
    for (const weights of fixtures) {
      const total = weights.reduce((a, b) => a + b, 0);
      for (let threshold = 1; threshold <= total + 1; threshold += 1) {
        const members = weights.map((weight, i) => ({ address: `m${i}`, weight, roles: ["Owner"] }));
        expect(minimumSignerCoalition(scenarioFrom(members, threshold)).size).toBe(
          exhaustiveMin(weights, threshold),
        );
      }
    }
  });

  it("handles unreachable and zero thresholds", () => {
    expect(minimumSignerCoalition(scenarioFrom(weighted, 11))).toEqual({ size: null, example: [], weight: 0 });
    expect(minimumSignerCoalition(scenarioFrom(weighted, 0)).size).toBe(0);
  });
});
