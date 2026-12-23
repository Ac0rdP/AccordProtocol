import { describe, expect, it } from "vitest";
import {
  captureGovernanceSnapshot,
  checkExecutorCoverage,
  createGovernanceScenario,
  governanceSettingsTable,
  replayHistoricalApprovals,
  simulateOverlappingAbsences,
  type ScenarioMember,
} from "./governanceHealth";
import type { AvailabilityMap, AvailabilityWindow } from "./ownerAvailability";

// Synthetic fixtures only: no live treasury, wallet, or signature is involved.
const SNAPSHOT_TIME = "2026-12-18T00:00:00.000Z";

const weighted: ScenarioMember[] = [
  { address: "alice", weight: 5, roles: ["Owner", "Approver"] },
  { address: "bob", weight: 3, roles: ["Approver"] },
  { address: "cara", weight: 2, roles: ["Owner"] },
];

function scenarioFrom(members: ScenarioMember[], threshold: number) {
  return createGovernanceScenario(captureGovernanceSnapshot(members, threshold, SNAPSHOT_TIME));
}

function fullDays(days: number[]): AvailabilityWindow[] {
  return days.map((day) => ({ day, start: 0, end: 24 }));
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

describe("governance settings table (#1222)", () => {
  it("shows before and after weights, roles, and threshold with added and removed owners apart", () => {
    const scenario = scenarioFrom(weighted, 6);
    scenario.threshold = 4;
    scenario.members = [
      { address: "alice", weight: 6, roles: ["Owner"] },
      { address: "dana", weight: 1, roles: ["Approver"] },
    ];

    const table = governanceSettingsTable(scenario);

    expect(table.threshold).toEqual({ before: 6, after: 4 });
    expect(table.totalWeight).toEqual({ before: 10, after: 7 });
    expect(table.rows).toEqual([
      {
        address: "alice",
        status: "changed",
        beforeWeight: 5,
        afterWeight: 6,
        beforeRoles: ["Owner", "Approver"],
        afterRoles: ["Owner"],
      },
      {
        address: "bob",
        status: "removed",
        beforeWeight: 3,
        afterWeight: null,
        beforeRoles: ["Approver"],
        afterRoles: null,
      },
      {
        address: "cara",
        status: "removed",
        beforeWeight: 2,
        afterWeight: null,
        beforeRoles: ["Owner"],
        afterRoles: null,
      },
      {
        address: "dana",
        status: "added",
        beforeWeight: null,
        afterWeight: 1,
        beforeRoles: null,
        afterRoles: ["Approver"],
      },
    ]);
  });

  it("keeps a zero-weight newly added owner distinct from a removed owner and ignores role order", () => {
    const scenario = scenarioFrom(weighted, 6);
    scenario.members = [
      { address: "alice", weight: 5, roles: ["Approver", "Owner"] },
      ...scenario.members.slice(1),
      { address: "watcher", weight: 0, roles: ["Viewer"] },
    ];

    const table = governanceSettingsTable(scenario);

    expect(table.rows.map((row) => row.status)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
      "added",
    ]);
    expect(table.rows[3]).toMatchObject({ beforeWeight: null, afterWeight: 0 });
    expect(scenario.source.members).toHaveLength(3);
  });
});

describe("overlapping owner absences (#1223)", () => {
  const availability: AvailabilityMap = {
    alice: fullDays([1, 2, 3, 4, 5]),
    bob: fullDays(EVERY_DAY),
    // cara has no schedule and falls back to weekdays 09:00-17:00.
  };

  it("finds an overnight absence and a weekend gap that wraps past Saturday", () => {
    const scenario = scenarioFrom(weighted, 6);
    const simulation = simulateOverlappingAbsences(scenario, availability, {
      absences: [{ address: "alice", day: 1, start: 22, end: 6 }],
    });

    expect(simulation.unscheduled).toEqual(["cara"]);
    expect(simulation.intervals).toEqual([
      {
        startHour: 46,
        durationHours: 8,
        start: { day: 1, hour: 22 },
        end: { day: 2, hour: 6 },
        minAvailableWeight: 3,
        threshold: 6,
      },
      {
        startHour: 144,
        durationHours: 48,
        start: { day: 6, hour: 0 },
        end: { day: 1, hour: 0 },
        minAvailableWeight: 3,
        threshold: 6,
      },
    ]);
  });

  it("applies the unscheduled policy and keeps scenario absences away all week", () => {
    const scenario = scenarioFrom(weighted, 5);

    // cara always reachable: bob + cara = 5 covers the weekend.
    expect(
      simulateOverlappingAbsences(scenario, availability, { unscheduled: "always" }).intervals,
    ).toEqual([]);

    // cara never reachable and alice marked absent: bob alone never meets 5.
    scenario.absent = ["alice"];
    const never = simulateOverlappingAbsences(scenario, availability, { unscheduled: "never" });
    expect(never.intervals).toEqual([
      {
        startHour: 0,
        durationHours: 168,
        start: { day: 0, hour: 0 },
        end: { day: 0, hour: 0 },
        minAvailableWeight: 3,
        threshold: 5,
      },
    ]);
  });
});

describe("executor coverage (#1224)", () => {
  const members: ScenarioMember[] = [
    { address: "alice", weight: 5, roles: ["Approver"] },
    { address: "bob", weight: 5, roles: ["Approver", "Executor"] },
    { address: "eve", weight: 0, roles: ["Executor"] },
  ];
  const availability: AvailabilityMap = {
    alice: fullDays(EVERY_DAY),
    bob: [{ day: 1, start: 9, end: 17 }],
    eve: fullDays([2]),
  };

  it("flags windows where approvals can pass but nobody can execute", () => {
    const coverage = checkExecutorCoverage(scenarioFrom(members, 5), availability);

    expect(coverage.dualRoleOwners).toEqual(["bob"]);
    expect(coverage.unscheduled).toEqual([]);
    expect(coverage.gaps.map(({ start, end, durationHours }) => ({ start, end, durationHours }))).toEqual([
      { start: { day: 1, hour: 17 }, end: { day: 2, hour: 0 }, durationHours: 7 },
      { start: { day: 3, hour: 0 }, end: { day: 1, hour: 9 }, durationHours: 129 },
    ]);
  });

  it("lets a dual-role owner cover approval and execution alone", () => {
    const solo: ScenarioMember[] = [
      { address: "olga", weight: 5, roles: ["Owner"] },
      { address: "alice", weight: 5, roles: ["Approver"] },
    ];
    const coverage = checkExecutorCoverage(scenarioFrom(solo, 5), {
      olga: [{ day: 1, start: 9, end: 17 }],
      alice: [{ day: 1, start: 9, end: 18 }],
    });

    expect(coverage.dualRoleOwners).toEqual(["olga"]);
    // Only Monday 17:00 lacks an executor; outside alice's window quorum is unreachable, so no gap.
    expect(coverage.gaps).toHaveLength(1);
    expect(coverage.gaps[0]).toMatchObject({ startHour: 41, durationHours: 1 });
  });

  it("reports no gap when quorum is never reachable", () => {
    const coverage = checkExecutorCoverage(scenarioFrom(members, 11), availability);
    expect(coverage.gaps).toEqual([]);
  });
});

describe("historical approval replay (#1225)", () => {
  function proposed() {
    const scenario = scenarioFrom(weighted, 6);
    scenario.threshold = 7;
    scenario.members = [
      scenario.members[0],
      scenario.members[1],
      { address: "dana", weight: 4, roles: ["Approver"] },
    ];
    return scenario;
  }

  it("identifies outcomes that change under the proposed rules", () => {
    const replay = replayHistoricalApprovals(proposed(), [
      { proposalId: 1, approvers: ["alice", "bob"] },
      { proposalId: 2, approvers: ["alice", "cara"] },
      { proposalId: 3, approvers: ["bob", "dana"] },
      { proposalId: 4, approvers: ["alice", "alice", "ghost"] },
    ]);

    expect(replay.changed).toEqual([2, 3]);
    expect(replay.unknown).toEqual([]);
    expect(replay.results).toEqual([
      { proposalId: 1, current: "passes", proposed: "passes", currentWeight: 8, proposedWeight: 8, changed: false },
      { proposalId: 2, current: "passes", proposed: "fails", currentWeight: 7, proposedWeight: 5, changed: true },
      { proposalId: 3, current: "fails", proposed: "passes", currentWeight: 3, proposedWeight: 7, changed: true },
      { proposalId: 4, current: "fails", proposed: "fails", currentWeight: 5, proposedWeight: 5, changed: false },
    ]);
  });

  it("marks incomplete histories unknown instead of failed", () => {
    const replay = replayHistoricalApprovals(proposed(), [
      { proposalId: 5, approvers: null },
      { proposalId: 6, approvers: ["alice", "bob"], complete: false },
      { proposalId: 7, approvers: [] },
    ]);

    expect(replay.unknown).toEqual([5, 6]);
    expect(replay.changed).toEqual([]);
    expect(replay.results[0]).toMatchObject({ current: "unknown", proposed: "unknown", changed: null });
    expect(replay.results[2]).toMatchObject({ current: "fails", proposed: "fails", changed: false });
  });
});
