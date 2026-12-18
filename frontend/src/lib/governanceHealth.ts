import { omitPrivateAvailability } from "./ownerAvailability";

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
