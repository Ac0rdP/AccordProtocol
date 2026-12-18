import {
  DEFAULT_WINDOWS,
  hasCustomAvailability,
  omitPrivateAvailability,
  type AvailabilityMap,
  type AvailabilityWindow,
} from "./ownerAvailability";

export type GovernanceRating = "Healthy" | "Moderate Risk" | "High Risk" | "Critical Risk";

export interface GovernanceHealthAnalysis {
  /** Numerical score from 0 to 100 */
  score: number;
  /** High-level rating */
  rating: GovernanceRating;
  /** Summary sentence in plain language */
  explanation: string;
  /** Specific flagged risk messages */
  flaggedRisks: string[];
  /** Share of total voting power held by the single largest owner (0-100) */
  dominantSharePct: number;
  /** Dominant owner's address */
  dominantAddress: string | null;
  /** Ratio of quorum threshold to total weight (0-100) */
  quorumRatioPct: number;
}

export interface GovernanceHealthInput {
  weights: Record<string, number>;
  totalWeight: number;
  threshold?: number;
  totalOwners?: number;
  warningThresholdPct?: number;
}

/**
 * Computes a governance-health score (0-100) and plain-language explanation
 * based on single-owner concentration, quorum feasibility, and signer redundancy.
 */
export function calculateGovernanceHealth({
  weights,
  totalWeight,
  threshold,
  totalOwners: providedTotalOwners,
  warningThresholdPct = 33.33,
}: GovernanceHealthInput): GovernanceHealthAnalysis {
  const entries = Object.entries(weights);
  const totalOwners = providedTotalOwners ?? entries.length;

  if (totalOwners === 0 || totalWeight <= 0) {
    return {
      score: 0,
      rating: "Critical Risk",
      explanation: "No active multisig owners or weights configured.",
      flaggedRisks: ["Multisig has no owners or total voting weight is zero."],
      dominantSharePct: 0,
      dominantAddress: null,
      quorumRatioPct: 0,
    };
  }

  // Find dominant owner
  const dominantEntry = entries.reduce(
    (best, cur) => (cur[1] > best[1] ? cur : best),
    entries[0] ?? ["", 0],
  );
  const dominantAddress = dominantEntry?.[0] || null;
  const dominantWeight = dominantEntry?.[1] || 0;
  const dominantSharePct = totalWeight > 0 ? (dominantWeight / totalWeight) * 100 : 0;

  const quorum = threshold ?? Math.ceil(totalWeight * 0.5);
  const quorumRatioPct = totalWeight > 0 ? (quorum / totalWeight) * 100 : 0;

  const flaggedRisks: string[] = [];

  // Concentration scoring (max 40 pts)
  let concentrationPts = 40;
  if (dominantSharePct > 50) {
    concentrationPts = 5;
    flaggedRisks.push(
      `Dominant owner controls ${dominantSharePct.toFixed(1)}% of voting power (>50%), holding absolute majority control.`,
    );
  } else if (dominantSharePct > warningThresholdPct) {
    concentrationPts = 20;
    flaggedRisks.push(
      `Largest owner holds ${dominantSharePct.toFixed(1)}% of voting power, exceeding the recommended ${warningThresholdPct.toFixed(0)}% safety threshold.`,
    );
  } else if (dominantSharePct > 25) {
    concentrationPts = 32;
  }

  // Quorum safety scoring (max 40 pts)
  let quorumPts = 40;
  if (quorum > totalWeight) {
    quorumPts = 0;
    flaggedRisks.push(
      `Quorum threshold (${quorum}) exceeds total voting weight (${totalWeight}), making proposals impossible to pass.`,
    );
  } else if (quorum <= 0) {
    quorumPts = 5;
    flaggedRisks.push("Quorum threshold is 0, allowing unauthorized execution.");
  } else if (quorumRatioPct > 80) {
    quorumPts = 18;
    flaggedRisks.push(
      `High quorum requirement (${quorumRatioPct.toFixed(0)}% of total weight) risks governance gridlock if key signers become unavailable.`,
    );
  } else if (quorumRatioPct < 40) {
    quorumPts = 22;
    flaggedRisks.push(
      `Low quorum requirement (${quorumRatioPct.toFixed(0)}% of total weight) may allow low-consensus execution.`,
    );
  }

  // Check if single dominant owner can unilaterally satisfy quorum
  if (dominantWeight >= quorum && totalOwners > 1) {
    concentrationPts = Math.min(concentrationPts, 10);
    flaggedRisks.push("A single owner holds enough voting power to pass proposals unilaterally.");
  }

  // Signer redundancy & decentralization scoring (max 20 pts)
  let redundancyPts = 20;
  if (totalOwners <= 1) {
    redundancyPts = 0;
    flaggedRisks.push("Only 1 owner configured; no multisig redundancy.");
  } else if (totalOwners === 2) {
    redundancyPts = 10;
    if (quorum === 2) {
      flaggedRisks.push("2-of-2 multisig requires unanimous sign-off with no fault tolerance.");
    }
  } else if (totalOwners >= 3 && totalOwners < 5) {
    redundancyPts = 16;
  }

  const rawScore = concentrationPts + quorumPts + redundancyPts;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  let rating: GovernanceRating = "Healthy";
  if (score < 40) {
    rating = "Critical Risk";
  } else if (score < 65) {
    rating = "High Risk";
  } else if (score < 80) {
    rating = "Moderate Risk";
  }

  // Plain-language explanation
  let explanation =
    "Governance is well-balanced with distributed voting power and an achievable quorum.";
  if (rating === "Moderate Risk") {
    explanation = "Governance has moderate concentration or quorum friction. Minor rebalancing is recommended.";
  } else if (rating === "High Risk") {
    explanation = "Governance faces significant centralization or liveness risks that could compromise security.";
  } else if (rating === "Critical Risk") {
    explanation = "Critical governance vulnerabilities detected: proposals may be blocked or controlled unilaterally.";
  }

  return {
    score,
    rating,
    explanation,
    flaggedRisks,
    dominantSharePct: parseFloat(dominantSharePct.toFixed(1)),
    dominantAddress,
    quorumRatioPct: parseFloat(quorumRatioPct.toFixed(1)),
  };
}

/**
 * Read-only governance scenario (#1219) used by presets, threshold
 * recommendations, and the hypothetical comparison brief.
 * Simulations never submit a transaction or request a signature.
 */
export type ScenarioMember = {
  address: string;
  weight: number;
  roles: string[];
};

export type GovernanceSnapshot = {
  /** ISO-8601 time the live treasury state was copied. */
  capturedAt: string;
  threshold: number;
  members: ScenarioMember[];
};

export type GovernanceScenario = {
  /** Untouched copy of the treasury state this scenario started from. */
  source: GovernanceSnapshot;
  threshold: number;
  members: ScenarioMember[];
  /** Members treated as absent. They stay on `members` and on `source`. */
  absent: string[];
};

export const GOVERNANCE_PRESETS = {
  equalWeights: "equal-weights",
  singleOwnerAbsence: "single-owner-absence",
} as const;

export type GovernancePresetId = (typeof GOVERNANCE_PRESETS)[keyof typeof GOVERNANCE_PRESETS];

export type ThresholdRecommendation = {
  minSignerCount: number;
  absenceTolerance: number;
  /** Inclusive thresholds that satisfy both constraints. Empty when they conflict. */
  thresholds: number[];
  min: number | null;
  max: number | null;
  /** Plain-language explanation when the two constraints cannot be met together. */
  conflict: string | null;
};

export type MemberChange = {
  address: string;
  beforeWeight: number;
  afterWeight: number;
  beforeRoles: string[];
  afterRoles: string[];
  absent: boolean;
};

export type GovernanceComparison = {
  threshold: { before: number; after: number };
  added: string[];
  removed: string[];
  changed: MemberChange[];
};

export type GovernanceComparisonBrief = {
  hypothetical: true;
  disclaimer: string;
  /** Null when the source snapshot has no captured time. Distinct from a real timestamp. */
  snapshotTime: string | null;
  changes: GovernanceComparison;
  indispensableSigners: string[];
};

const HYPOTHETICAL_DISCLAIMER =
  "Hypothetical governance comparison. This is not an on-chain proposal and does not request a signature.";

function cloneMembers(members: ScenarioMember[]): ScenarioMember[] {
  return members.map((member) => ({
    address: member.address,
    weight: member.weight,
    roles: [...member.roles],
  }));
}

function cloneSnapshot(snapshot: GovernanceSnapshot): GovernanceSnapshot {
  return {
    capturedAt: snapshot.capturedAt,
    threshold: snapshot.threshold,
    members: cloneMembers(snapshot.members),
  };
}

/** Owners who can cast approval weight. Viewer-only and executor-only seats cannot. */
export function isEligibleSigner(member: ScenarioMember): boolean {
  if (member.weight <= 0) return false;
  if (member.roles.length === 0) return true;
  return member.roles.some((role) => role === "Owner" || role === "Approver");
}

export function captureGovernanceSnapshot(
  members: ScenarioMember[],
  threshold: number,
  capturedAt: string,
): GovernanceSnapshot {
  return {
    capturedAt,
    threshold,
    members: cloneMembers(members),
  };
}

export function createGovernanceScenario(snapshot: GovernanceSnapshot): GovernanceScenario {
  const source = cloneSnapshot(snapshot);
  return {
    source,
    threshold: source.threshold,
    members: cloneMembers(source.members),
    absent: [],
  };
}

function heaviestIndex(
  members: ScenarioMember[],
  absent: ReadonlySet<string>,
  eligibleOnly: boolean,
): number {
  let best = -1;
  let bestWeight = -1;
  members.forEach((member, index) => {
    if (absent.has(member.address)) return;
    if (eligibleOnly && !isEligibleSigner(member)) return;
    if (member.weight > bestWeight) {
      best = index;
      bestWeight = member.weight;
    }
  });
  return best;
}

/**
 * Applies a named example to a copy of the scenario.
 * The source snapshot on both the input and the result stays unchanged.
 */
export function applyGovernancePreset(
  scenario: GovernanceScenario,
  preset: GovernancePresetId,
): GovernanceScenario {
  const next: GovernanceScenario = {
    source: cloneSnapshot(scenario.source),
    threshold: scenario.threshold,
    members: cloneMembers(scenario.members),
    absent: [...scenario.absent],
  };

  if (preset === GOVERNANCE_PRESETS.equalWeights) {
    for (const member of next.members) member.weight = 1;
    return next;
  }

  const absent = new Set(next.absent);
  const eligible = heaviestIndex(next.members, absent, true);
  const index = eligible >= 0 ? eligible : heaviestIndex(next.members, absent, false);
  if (index >= 0) next.absent.push(next.members[index].address);
  return next;
}

function eligibleMembers(scenario: GovernanceScenario): ScenarioMember[] {
  const absent = new Set(scenario.absent);
  return scenario.members.filter(
    (member) => !absent.has(member.address) && isEligibleSigner(member),
  );
}

function byWeightDesc(members: ScenarioMember[]): ScenarioMember[] {
  return members
    .map((member, index) => ({ member, index }))
    .sort((a, b) => b.member.weight - a.member.weight || a.index - b.index)
    .map((entry) => entry.member);
}

/**
 * Thresholds on the current scenario that need at least `minSignerCount`
 * signers and still leave quorum reachable after `absenceTolerance` of the
 * heaviest eligible owners are away.
 */
export function recommendFeasibleThresholds(
  scenario: GovernanceScenario,
  minSignerCount: number,
  absenceTolerance: number,
): ThresholdRecommendation {
  const empty = (conflict: string): ThresholdRecommendation => ({
    minSignerCount,
    absenceTolerance,
    thresholds: [],
    min: null,
    max: null,
    conflict,
  });

  if (
    !Number.isInteger(minSignerCount) ||
    !Number.isInteger(absenceTolerance) ||
    minSignerCount < 1 ||
    absenceTolerance < 0
  ) {
    return empty(
      "Minimum signer count and absence tolerance must be whole numbers, with at least one signer and a non-negative absence tolerance.",
    );
  }

  const ranked = byWeightDesc(eligibleMembers(scenario));
  const total = ranked.reduce((sum, member) => sum + member.weight, 0);

  if (minSignerCount > ranked.length) {
    return empty(
      `Minimum signer count of ${minSignerCount} exceeds the ${ranked.length} eligible owners, so no threshold can require that many signers.`,
    );
  }

  if (absenceTolerance >= ranked.length) {
    return empty(
      `Tolerating ${absenceTolerance} absences removes every eligible owner, so no positive threshold remains reachable.`,
    );
  }

  const signerFloor = ranked
    .slice(0, minSignerCount - 1)
    .reduce((sum, member) => sum + member.weight, 0);
  const lower = signerFloor + 1;
  const absenceWeight = ranked
    .slice(0, absenceTolerance)
    .reduce((sum, member) => sum + member.weight, 0);
  const upper = total - absenceWeight;

  if (lower > upper || upper < 1) {
    return empty(
      `Minimum signer count of ${minSignerCount} needs a threshold of at least ${lower}, but tolerating ${absenceTolerance} absence${absenceTolerance === 1 ? "" : "s"} leaves at most ${upper} weight. No threshold satisfies both.`,
    );
  }

  const thresholds: number[] = [];
  for (let threshold = lower; threshold <= upper; threshold += 1) thresholds.push(threshold);
  return {
    minSignerCount,
    absenceTolerance,
    thresholds,
    min: lower,
    max: upper,
    conflict: null,
  };
}

/** Signers whose absence alone drops the remaining eligible weight below threshold. */
export function indispensableSigners(scenario: GovernanceScenario): string[] {
  return analyzeSignerRemovals(scenario)
    .filter((result) => !result.quorumReachable)
    .map((result) => result.address);
}

/**
 * Restores the scenario to its captured snapshot. Purely local: it never
 * touches a wallet or requests a signature (#1219).
 */
export function resetGovernanceScenario(scenario: GovernanceScenario): GovernanceScenario {
  return createGovernanceScenario(scenario.source);
}

export type SignerRemovalResult = {
  address: string;
  weight: number;
  remainingWeight: number;
  /** True when the remaining eligible weight is still at or above the threshold. */
  quorumReachable: boolean;
};

/**
 * Removes each eligible signer on its own and reports whether the rest can
 * still reach quorum. Remaining weight equal to the threshold counts as reachable (#1221).
 */
export function analyzeSignerRemovals(scenario: GovernanceScenario): SignerRemovalResult[] {
  const signers = eligibleMembers(scenario);
  const total = signers.reduce((sum, member) => sum + member.weight, 0);
  return signers.map((member) => {
    const remainingWeight = total - member.weight;
    return {
      address: member.address,
      weight: member.weight,
      remainingWeight,
      quorumReachable: remainingWeight >= scenario.threshold,
    };
  });
}

export type SignerCoalition = {
  /** Fewest eligible signers whose combined weight meets the threshold. Null when unreachable. */
  size: number | null;
  /** One example set, heaviest first. Empty when none is needed or reachable. */
  example: string[];
  weight: number;
};

/**
 * Fewest eligible signers meeting quorum. Taking the heaviest signers first is
 * optimal for the count, so no subset search is needed (#1220).
 */
export function minimumSignerCoalition(scenario: GovernanceScenario): SignerCoalition {
  if (scenario.threshold <= 0) return { size: 0, example: [], weight: 0 };
  const example: string[] = [];
  let weight = 0;
  for (const member of byWeightDesc(eligibleMembers(scenario))) {
    example.push(member.address);
    weight += member.weight;
    if (weight >= scenario.threshold) return { size: example.length, example, weight };
  }
  return { size: null, example: [], weight: 0 };
}

function rolesKey(roles: string[]): string {
  return [...roles].sort().join("\0");
}

/** Before/after weights, roles, and threshold. Added and removed owners are separate. */
export function compareGovernanceSettings(scenario: GovernanceScenario): GovernanceComparison {
  const before = new Map(scenario.source.members.map((member) => [member.address, member]));
  const after = new Map(scenario.members.map((member) => [member.address, member]));
  const absent = new Set(scenario.absent);

  const added = scenario.members
    .filter((member) => !before.has(member.address))
    .map((member) => member.address);
  const removed = scenario.source.members
    .filter((member) => !after.has(member.address))
    .map((member) => member.address);

  const changed: MemberChange[] = [];
  for (const member of scenario.members) {
    const prior = before.get(member.address);
    if (!prior) continue;
    const nowAbsent = absent.has(member.address);
    if (
      prior.weight !== member.weight ||
      rolesKey(prior.roles) !== rolesKey(member.roles) ||
      nowAbsent
    ) {
      changed.push({
        address: member.address,
        beforeWeight: prior.weight,
        afterWeight: member.weight,
        beforeRoles: [...prior.roles],
        afterRoles: [...member.roles],
        absent: nowAbsent,
      });
    }
  }

  return {
    threshold: { before: scenario.source.threshold, after: scenario.threshold },
    added,
    removed,
    changed,
  };
}

/**
 * Hypothetical brief for the scenario. Private availability schedules passed
 * in `extras` are dropped and never appear on the result (#1228).
 */
export function exportGovernanceComparisonBrief(
  scenario: GovernanceScenario,
  extras?: { availability?: unknown },
): GovernanceComparisonBrief {
  const capturedAt = scenario.source.capturedAt.trim();
  const draft = {
    hypothetical: true as const,
    disclaimer: HYPOTHETICAL_DISCLAIMER,
    snapshotTime: capturedAt.length > 0 ? scenario.source.capturedAt : null,
    changes: compareGovernanceSettings(scenario),
    indispensableSigners: indispensableSigners(scenario),
    availability: extras?.availability,
  };
  return omitPrivateAvailability(draft) as GovernanceComparisonBrief;
}

export function formatGovernanceComparisonBrief(brief: GovernanceComparisonBrief): string {
  const added = brief.changes.added.length > 0 ? brief.changes.added.join(", ") : "none";
  const removed = brief.changes.removed.length > 0 ? brief.changes.removed.join(", ") : "none";
  const changed =
    brief.changes.changed.length > 0
      ? brief.changes.changed
          .map((change) => {
            const beforeRoles = change.beforeRoles.length > 0 ? change.beforeRoles.join(", ") : "none";
            const afterRoles = change.afterRoles.length > 0 ? change.afterRoles.join(", ") : "none";
            const absence = change.absent ? ", absent" : "";
            return `${change.address}: weight ${change.beforeWeight} → ${change.afterWeight}, roles ${beforeRoles} → ${afterRoles}${absence}`;
          })
          .join("; ")
      : "none";
  const indispensable =
    brief.indispensableSigners.length > 0 ? brief.indispensableSigners.join(", ") : "none";
  return [
    brief.disclaimer,
    `Snapshot time: ${brief.snapshotTime ?? "unknown"}`,
    `Threshold: ${brief.changes.threshold.before} → ${brief.changes.threshold.after}`,
    `Added owners: ${added}`,
    `Removed owners: ${removed}`,
    `Changes: ${changed}`,
    `Indispensable signers: ${indispensable}`,
  ].join("\n");
}

export type SettingsRowStatus = "added" | "removed" | "changed" | "unchanged";

export type GovernanceSettingsRow = {
  address: string;
  status: SettingsRowStatus;
  /** Null when the owner is not on the current treasury (newly added). */
  beforeWeight: number | null;
  /** Null when the owner is not on the proposed settings (removed). */
  afterWeight: number | null;
  beforeRoles: string[] | null;
  afterRoles: string[] | null;
};

export type GovernanceSettingsTable = {
  threshold: { before: number; after: number };
  totalWeight: { before: number; after: number };
  rows: GovernanceSettingsRow[];
};

/**
 * Side-by-side view of current and proposed settings (#1222). Every owner on
 * either side gets one row: current owners in snapshot order, then newly
 * added owners. A removed owner has no "after" values and an added owner has
 * no "before" values, so the two are never confused with a weight of zero.
 */
export function governanceSettingsTable(scenario: GovernanceScenario): GovernanceSettingsTable {
  const after = new Map(scenario.members.map((member) => [member.address, member]));
  const before = new Set(scenario.source.members.map((member) => member.address));
  const rows: GovernanceSettingsRow[] = [];

  for (const prior of scenario.source.members) {
    const next = after.get(prior.address);
    if (!next) {
      rows.push({
        address: prior.address,
        status: "removed",
        beforeWeight: prior.weight,
        afterWeight: null,
        beforeRoles: [...prior.roles],
        afterRoles: null,
      });
      continue;
    }
    const same = prior.weight === next.weight && rolesKey(prior.roles) === rolesKey(next.roles);
    rows.push({
      address: prior.address,
      status: same ? "unchanged" : "changed",
      beforeWeight: prior.weight,
      afterWeight: next.weight,
      beforeRoles: [...prior.roles],
      afterRoles: [...next.roles],
    });
  }

  for (const member of scenario.members) {
    if (before.has(member.address)) continue;
    rows.push({
      address: member.address,
      status: "added",
      beforeWeight: null,
      afterWeight: member.weight,
      beforeRoles: null,
      afterRoles: [...member.roles],
    });
  }

  const sum = (members: ScenarioMember[]) =>
    members.reduce((total, member) => total + member.weight, 0);
  return {
    threshold: { before: scenario.source.threshold, after: scenario.threshold },
    totalWeight: { before: sum(scenario.source.members), after: sum(scenario.members) },
    rows,
  };
}

/**
 * Owners who can execute an approved proposal. Mirrors `canExecute`: the
 * Owner role grants every action, and a seat with no recorded roles is a
 * legacy owner. Execution does not depend on voting weight.
 */
export function isEligibleExecutor(member: ScenarioMember): boolean {
  if (member.roles.length === 0) return true;
  return member.roles.some((role) => role === "Owner" || role === "Executor");
}

/**
 * A planned absence. Hours are UTC. When `end` is at or before `start` the
 * absence runs overnight and ends at `end` on the following day, so
 * `{ day: 5, start: 22, end: 6 }` is Friday 22:00 to Saturday 06:00.
 */
export type OwnerAbsence = {
  address: string;
  /** 0 = Sunday … 6 = Saturday (UTC). */
  day: number;
  start: number;
  end: number;
};

/**
 * How to treat owners with no saved availability. "default" uses the same
 * weekday 09:00–17:00 assumption as the availability calendar.
 */
export type UnscheduledPolicy = "default" | "always" | "never";

export type CoverageOptions = {
  absences?: OwnerAbsence[];
  unscheduled?: UnscheduledPolicy;
};

export type WeekPoint = { day: number; hour: number };

export type CoverageInterval = {
  /** First affected hour of the week, 0 = Sunday 00:00 UTC. */
  startHour: number;
  durationHours: number;
  start: WeekPoint;
  /** Exclusive end. Earlier than `start` when the interval wraps past Saturday. */
  end: WeekPoint;
  /** Lowest eligible signer weight available at any hour of the interval. */
  minAvailableWeight: number;
  threshold: number;
};

export type AbsenceSimulation = {
  threshold: number;
  intervals: CoverageInterval[];
  /** Owners with no saved schedule, evaluated with the `unscheduled` policy. */
  unscheduled: string[];
};

export type ExecutorCoverage = {
  threshold: number;
  /** Hours when approvals can reach quorum but no executor is reachable. */
  gaps: CoverageInterval[];
  /** Owners counted both as a signer and as an executor. */
  dualRoleOwners: string[];
  unscheduled: string[];
};

const HOURS_PER_WEEK = 7 * 24;

function weekPoint(hourOfWeek: number): WeekPoint {
  const h = ((hourOfWeek % HOURS_PER_WEEK) + HOURS_PER_WEEK) % HOURS_PER_WEEK;
  return { day: Math.floor(h / 24), hour: h % 24 };
}

function windowHours(windows: AvailabilityWindow[]): Set<number> {
  const hours = new Set<number>();
  for (const w of windows) {
    for (let hour = w.start; hour < w.end; hour += 1) hours.add(w.day * 24 + hour);
  }
  return hours;
}

function absenceHours(absence: OwnerAbsence): number[] {
  const begin = absence.day * 24 + absence.start;
  const length = absence.end > absence.start ? absence.end - absence.start : 24 - absence.start + absence.end;
  return Array.from({ length }, (_, i) => (begin + i) % HOURS_PER_WEEK);
}

type HourlyPresence = {
  /** For each hour of the week, the members who are reachable. */
  present: ScenarioMember[][];
  unscheduled: string[];
};

/**
 * Who is reachable at each hour of a UTC week. Members marked absent on the
 * scenario are away for the whole week; explicit absences are removed from
 * the member's availability windows.
 */
function hourlyPresence(
  scenario: GovernanceScenario,
  availability: AvailabilityMap,
  options: CoverageOptions,
): HourlyPresence {
  const policy = options.unscheduled ?? "default";
  const absentAllWeek = new Set(scenario.absent);
  const unscheduled: string[] = [];
  const reachable = new Map<string, Set<number>>();

  for (const member of scenario.members) {
    let hours: Set<number>;
    if (hasCustomAvailability(availability, member.address)) {
      hours = windowHours(availability[member.address]);
    } else {
      unscheduled.push(member.address);
      if (policy === "always") hours = new Set(Array.from({ length: HOURS_PER_WEEK }, (_, h) => h));
      else if (policy === "never") hours = new Set();
      else hours = windowHours(DEFAULT_WINDOWS);
    }
    if (absentAllWeek.has(member.address)) hours.clear();
    reachable.set(member.address, hours);
  }

  for (const absence of options.absences ?? []) {
    const hours = reachable.get(absence.address);
    if (!hours) continue;
    for (const hour of absenceHours(absence)) hours.delete(hour);
  }

  const present = Array.from({ length: HOURS_PER_WEEK }, (_, hour) =>
    scenario.members.filter((member) => reachable.get(member.address)?.has(hour)),
  );
  return { present, unscheduled };
}

function signerWeight(members: ScenarioMember[]): number {
  return members.reduce((sum, member) => sum + (isEligibleSigner(member) ? member.weight : 0), 0);
}

/**
 * Groups flagged hours into contiguous intervals. Runs that cross midnight
 * stay one interval, and a run touching both Saturday 23:00 and Sunday 00:00
 * wraps into a single interval unless the whole week is flagged.
 */
function flaggedIntervals(
  flagged: boolean[],
  weights: number[],
  threshold: number,
): CoverageInterval[] {
  const runs: { start: number; length: number }[] = [];
  for (let hour = 0; hour < HOURS_PER_WEEK; hour += 1) {
    if (!flagged[hour]) continue;
    const last = runs[runs.length - 1];
    if (last && last.start + last.length === hour) last.length += 1;
    else runs.push({ start: hour, length: 1 });
  }
  if (runs.length > 1) {
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (first.start === 0 && last.start + last.length === HOURS_PER_WEEK) {
      last.length += first.length;
      runs.shift();
    }
  }
  return runs.map((run) => {
    let min = Infinity;
    for (let i = 0; i < run.length; i += 1) {
      min = Math.min(min, weights[(run.start + i) % HOURS_PER_WEEK]);
    }
    return {
      startHour: run.start,
      durationHours: run.length,
      start: weekPoint(run.start),
      end: weekPoint(run.start + run.length),
      minAvailableWeight: min,
      threshold,
    };
  });
}

/**
 * Intervals in a UTC week when the reachable eligible signers on the
 * scenario (#1219) hold less weight than its threshold (#1223). Read-only:
 * nothing is signed or submitted.
 */
export function simulateOverlappingAbsences(
  scenario: GovernanceScenario,
  availability: AvailabilityMap,
  options: CoverageOptions = {},
): AbsenceSimulation {
  const { present, unscheduled } = hourlyPresence(scenario, availability, options);
  const weights = present.map(signerWeight);
  const flagged = weights.map((weight) => weight < scenario.threshold);
  return {
    threshold: scenario.threshold,
    intervals: flaggedIntervals(flagged, weights, scenario.threshold),
    unscheduled,
  };
}

/**
 * Intervals when quorum is reachable but nobody who can execute is (#1224).
 * A dual-role owner contributes their weight once and also counts as an
 * executor, so an hour they cover alone is not a gap.
 */
export function checkExecutorCoverage(
  scenario: GovernanceScenario,
  availability: AvailabilityMap,
  options: CoverageOptions = {},
): ExecutorCoverage {
  const { present, unscheduled } = hourlyPresence(scenario, availability, options);
  const weights = present.map(signerWeight);
  const flagged = present.map(
    (members, hour) =>
      weights[hour] >= scenario.threshold && !members.some((member) => isEligibleExecutor(member)),
  );
  return {
    threshold: scenario.threshold,
    gaps: flaggedIntervals(flagged, weights, scenario.threshold),
    dualRoleOwners: scenario.members
      .filter((member) => isEligibleSigner(member) && isEligibleExecutor(member))
      .map((member) => member.address),
    unscheduled,
  };
}

/** A past proposal's approvals. `approvers` is null when the record is missing. */
export type HistoricalApproval = {
  proposalId: number;
  approvers: string[] | null;
  /** False when the indexer knows some approvals were not captured. */
  complete?: boolean;
};

export type ReplayOutcome = "passes" | "fails" | "unknown";

export type ReplayResult = {
  proposalId: number;
  /** Outcome under the current treasury settings. */
  current: ReplayOutcome;
  /** Outcome under the proposed scenario settings. */
  proposed: ReplayOutcome;
  currentWeight: number | null;
  proposedWeight: number | null;
  /** Null when either outcome is unknown. */
  changed: boolean | null;
};

export type ApprovalReplay = {
  results: ReplayResult[];
  changed: number[];
  unknown: number[];
};

function approvalWeight(approvers: string[], members: ScenarioMember[]): number {
  const byAddress = new Map(members.map((member) => [member.address, member]));
  let weight = 0;
  for (const address of new Set(approvers)) {
    const member = byAddress.get(address);
    if (member && isEligibleSigner(member)) weight += member.weight;
  }
  return weight;
}

/**
 * Re-evaluates recorded approver sets under the current settings and the
 * proposed scenario (#1225). Approvers are weighed with today's roles and
 * weights; an approver who is not an eligible signer contributes nothing.
 * Incomplete histories are reported as unknown rather than as failures.
 */
export function replayHistoricalApprovals(
  scenario: GovernanceScenario,
  history: HistoricalApproval[],
): ApprovalReplay {
  const results = history.map((record): ReplayResult => {
    if (record.approvers === null || record.complete === false) {
      return {
        proposalId: record.proposalId,
        current: "unknown",
        proposed: "unknown",
        currentWeight: null,
        proposedWeight: null,
        changed: null,
      };
    }
    const currentWeight = approvalWeight(record.approvers, scenario.source.members);
    const proposedWeight = approvalWeight(record.approvers, scenario.members);
    const current: ReplayOutcome = currentWeight >= scenario.source.threshold ? "passes" : "fails";
    const proposed: ReplayOutcome = proposedWeight >= scenario.threshold ? "passes" : "fails";
    return {
      proposalId: record.proposalId,
      current,
      proposed,
      currentWeight,
      proposedWeight,
      changed: current !== proposed,
    };
  });
  return {
    results,
    changed: results.filter((result) => result.changed === true).map((result) => result.proposalId),
    unknown: results.filter((result) => result.changed === null).map((result) => result.proposalId),
  };
}
