//! Approval turnaround metrics scoped by `(network, treasury)` (#1233, #1235, #1236, #1237).
//!
//! Unknown durations are always represented as `Option<u64>::None` so they stay
//! strictly distinct from a measured zero-second duration (`Some(0)`).

use std::collections::BTreeMap;

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub struct TreasuryScope {
    pub network: String,
    pub treasury: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QuorumTransition {
    Reached,
    Lost,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuorumLossReport {
    pub proposals_reaching_quorum: usize,
    pub proposals_losing_quorum: usize,
    pub total_quorum_loss_events: usize,
}

/// Tracks quorum-loss frequency per `(network, treasury)` (#1237).
pub fn track_quorum_loss_frequency(
    histories: &[(TreasuryScope, Vec<QuorumTransition>)],
) -> BTreeMap<TreasuryScope, QuorumLossReport> {
    let mut out: BTreeMap<TreasuryScope, QuorumLossReport> = BTreeMap::new();
    for (scope, transitions) in histories {
        let entry = out.entry(scope.clone()).or_insert(QuorumLossReport {
            proposals_reaching_quorum: 0,
            proposals_losing_quorum: 0,
            total_quorum_loss_events: 0,
        });
        let reached = transitions.iter().any(|t| *t == QuorumTransition::Reached);
        let loss_events = transitions
            .iter()
            .filter(|t| **t == QuorumTransition::Lost)
            .count();
        if reached {
            entry.proposals_reaching_quorum += 1;
        }
        if loss_events > 0 {
            entry.proposals_losing_quorum += 1;
            entry.total_quorum_loss_events += loss_events;
        }
    }
    out
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub enum ExclusionReason {
    MissingCreationTimestamp,
    MissingApprovalTimestamp,
    NegativeDuration,
    NoIndependentApproval,
    DuplicateEvent,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TimingObservationInput {
    pub proposal_id: String,
    pub created_at: Option<i64>,
    pub approved_at: Option<i64>,
    pub has_independent_approval: bool,
    pub is_duplicate: bool,
}

/// Explains why individual timing observations were excluded from turnaround
/// aggregates (#1236).
pub fn explain_excluded_timing_observations(
    observations: &[TimingObservationInput],
) -> BTreeMap<ExclusionReason, Vec<String>> {
    let mut excluded: BTreeMap<ExclusionReason, Vec<String>> = BTreeMap::new();
    for obs in observations {
        if obs.is_duplicate {
            excluded
                .entry(ExclusionReason::DuplicateEvent)
                .or_default()
                .push(obs.proposal_id.clone());
            continue;
        }
        let Some(created) = obs.created_at else {
            excluded
                .entry(ExclusionReason::MissingCreationTimestamp)
                .or_default()
                .push(obs.proposal_id.clone());
            continue;
        };
        if !obs.has_independent_approval {
            excluded
                .entry(ExclusionReason::NoIndependentApproval)
                .or_default()
                .push(obs.proposal_id.clone());
            continue;
        }
        let Some(approved) = obs.approved_at else {
            excluded
                .entry(ExclusionReason::MissingApprovalTimestamp)
                .or_default()
                .push(obs.proposal_id.clone());
            continue;
        };
        if approved < created {
            excluded
                .entry(ExclusionReason::NegativeDuration)
                .or_default()
                .push(obs.proposal_id.clone());
        }
    }
    excluded
}

/// Computes UTC business-hours duration (Mon–Fri, 09:00–17:00 UTC) in seconds
/// between `created_at` and `approved_at` (#1235).
/// Returns `None` if either timestamp is missing or `approved_at < created_at`.
pub fn calculate_business_hours_approval_duration(
    created_at: Option<i64>,
    approved_at: Option<i64>,
) -> Option<u64> {
    let start = created_at?;
    let end = approved_at?;
    if end < start {
        return None;
    }
    if end == start {
        return Some(0);
    }
    const SEC_PER_DAY: i64 = 86_400;
    const WORK_START: i64 = 9 * 3_600;
    const WORK_END: i64 = 17 * 3_600;

    let first_day = start.div_euclid(SEC_PER_DAY);
    let last_day = end.div_euclid(SEC_PER_DAY);
    let mut total: u64 = 0;

    for day in first_day..=last_day {
        // 1970-01-01 was Thursday (day 0 -> 3 if Mon=0..Sun=6)
        let weekday = (day + 3).rem_euclid(7);
        if weekday >= 5 {
            continue; // Saturday (5) or Sunday (6)
        }
        let day_start = day * SEC_PER_DAY + WORK_START;
        let day_end = day * SEC_PER_DAY + WORK_END;
        let overlap_start = start.max(day_start);
        let overlap_end = end.min(day_end);
        if overlap_end > overlap_start {
            total += (overlap_end - overlap_start) as u64;
        }
    }
    Some(total)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PercentileReport {
    pub sample_size: usize,
    pub median_secs: Option<u64>,
    pub p90_secs: Option<u64>,
}

/// Nearest-rank percentile helper: `index = ceil(p / 100 * n) - 1` on a sorted
/// non-empty slice (#1233).
pub fn nearest_rank_percentile(sorted: &[u64], percentile: usize) -> Option<u64> {
    if sorted.is_empty() {
        return None;
    }
    let n = sorted.len();
    let rank = (percentile * n).div_ceil(100).max(1);
    Some(sorted[(rank - 1).min(n - 1)])
}

/// Reports median (p50) and p90 approval durations per `(network, treasury)`
/// using the nearest-rank percentile method (#1233).
pub fn report_approval_time_percentiles(
    samples: &[(TreasuryScope, Option<u64>)],
) -> BTreeMap<TreasuryScope, PercentileReport> {
    let mut grouped: BTreeMap<TreasuryScope, Vec<u64>> = BTreeMap::new();
    for (scope, duration) in samples {
        let entry = grouped.entry(scope.clone()).or_default();
        if let Some(d) = duration {
            entry.push(*d);
        }
    }
    grouped
        .into_iter()
        .map(|(scope, mut vals)| {
            vals.sort_unstable();
            let report = PercentileReport {
                sample_size: vals.len(),
                median_secs: nearest_rank_percentile(&vals, 50),
                p90_secs: nearest_rank_percentile(&vals, 90),
            };
            (scope, report)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_quorum_loss_frequency_per_treasury() {
        let scope = TreasuryScope {
            network: "testnet".into(),
            treasury: "T1".into(),
        };
        let report = track_quorum_loss_frequency(&[
            (scope.clone(), vec![QuorumTransition::Reached, QuorumTransition::Lost]),
            (scope.clone(), vec![QuorumTransition::Reached]),
        ]);
        let r = &report[&scope];
        assert_eq!(r.proposals_reaching_quorum, 2);
        assert_eq!(r.proposals_losing_quorum, 1);
        assert_eq!(r.total_quorum_loss_events, 1);
    }

    #[test]
    fn explains_excluded_timing_observations() {
        let excluded = explain_excluded_timing_observations(&[
            TimingObservationInput {
                proposal_id: "p1".into(),
                created_at: None,
                approved_at: Some(100),
                has_independent_approval: true,
                is_duplicate: false,
            },
            TimingObservationInput {
                proposal_id: "p2".into(),
                created_at: Some(200),
                approved_at: Some(100),
                has_independent_approval: true,
                is_duplicate: false,
            },
        ]);
        assert_eq!(excluded[&ExclusionReason::MissingCreationTimestamp], vec!["p1"]);
        assert_eq!(excluded[&ExclusionReason::NegativeDuration], vec!["p2"]);
    }

    #[test]
    fn computes_business_hours_skipping_weekend() {
        // 1970-01-02 (Fri) 16:00 UTC -> 1970-01-05 (Mon) 10:00 UTC = 2 business hours
        let fri_16 = 86_400 + 16 * 3_600;
        let mon_10 = 4 * 86_400 + 10 * 3_600;
        assert_eq!(
            calculate_business_hours_approval_duration(Some(fri_16), Some(mon_10)),
            Some(2 * 3_600)
        );
        assert_eq!(calculate_business_hours_approval_duration(None, Some(mon_10)), None);
    }

    #[test]
    fn reports_percentiles_including_single_observation() {
        let scope = TreasuryScope {
            network: "mainnet".into(),
            treasury: "T1".into(),
        };
        let single = report_approval_time_percentiles(&[(scope.clone(), Some(42))]);
        assert_eq!(single[&scope].sample_size, 1);
        assert_eq!(single[&scope].median_secs, Some(42));
        assert_eq!(single[&scope].p90_secs, Some(42));
    }
}
