//! Approval turnaround breakdown and timing helpers scoped by `(network, treasury)`
//! (#1230, #1231, #1232, #1234).
//!
//! Unknown durations remain `Option<u64>::None` (distinct from `Some(0)`).

use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub struct CategoryScope {
    pub network: String,
    pub treasury: String,
    pub category: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CategoryPercentileSummary {
    pub sample_size: usize,
    pub median_secs: Option<u64>,
    pub p90_secs: Option<u64>,
}

fn nearest_rank(sorted: &[u64], p: usize) -> Option<u64> {
    if sorted.is_empty() {
        return None;
    }
    let rank = (p * sorted.len()).div_ceil(100).max(1);
    Some(sorted[(rank - 1).min(sorted.len() - 1)])
}

/// Compares turnaround percentiles directly from raw durations per category
/// (never averaging precomputed percentiles), retaining `"uncategorized"` (#1234).
pub fn compare_turnaround_by_category(
    observations: &[(String, String, Option<String>, Option<u64>)],
) -> BTreeMap<CategoryScope, CategoryPercentileSummary> {
    let mut grouped: BTreeMap<CategoryScope, Vec<u64>> = BTreeMap::new();
    for (network, treasury, category, duration) in observations {
        let cat = category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("uncategorized")
            .to_string();
        let key = CategoryScope {
            network: network.clone(),
            treasury: treasury.clone(),
            category: cat,
        };
        let entry = grouped.entry(key).or_default();
        if let Some(d) = duration {
            entry.push(*d);
        }
    }
    grouped
        .into_iter()
        .map(|(k, mut vals)| {
            vals.sort_unstable();
            let summary = CategoryPercentileSummary {
                sample_size: vals.len(),
                median_secs: nearest_rank(&vals, 50),
                p90_secs: nearest_rank(&vals, 90),
            };
            (k, summary)
        })
        .collect()
}

/// Documented waiting-time age buckets for non-terminal pending proposals (#1232):
/// - `Under1Hour`: `age < 3_600`
/// - `OneTo24Hours`: `3_600 <= age < 86_400`
/// - `OneTo3Days`: `86_400 <= age < 259_200`
/// - `Over3Days`: `age >= 259_200`
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub enum WaitingAgeBucket {
    Under1Hour,
    OneTo24Hours,
    OneTo3Days,
    Over3Days,
}

#[derive(Clone, Debug)]
pub struct PendingProposalRecord {
    pub id: String,
    pub created_at: u64,
    pub is_terminal: bool,
}

/// Groups non-terminal pending proposals by waiting time at `now_ts` (#1232).
pub fn group_pending_proposals_by_waiting_time(
    proposals: &[PendingProposalRecord],
    now_ts: u64,
) -> BTreeMap<WaitingAgeBucket, Vec<String>> {
    let mut buckets: BTreeMap<WaitingAgeBucket, Vec<String>> = BTreeMap::new();
    for p in proposals {
        if p.is_terminal || now_ts < p.created_at {
            continue;
        }
        let age = now_ts - p.created_at;
        let bucket = if age < 3_600 {
            WaitingAgeBucket::Under1Hour
        } else if age < 86_400 {
            WaitingAgeBucket::OneTo24Hours
        } else if age < 259_200 {
            WaitingAgeBucket::OneTo3Days
        } else {
            WaitingAgeBucket::Over3Days
        };
        buckets.entry(bucket).or_default().push(p.id.clone());
    }
    buckets
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QuorumReadyEventKind {
    BecameReady,
    LostReady,
    Executed,
}

/// Measures execution delay starting at the **last uninterrupted quorum-ready
/// interval** before execution (#1231). Returns `None` if never ready or not executed.
pub fn measure_execution_delay_after_final_quorum(
    events: &[(u64, QuorumReadyEventKind)],
) -> Option<u64> {
    let mut ready_since: Option<u64> = None;
    for &(ts, kind) in events {
        match kind {
            QuorumReadyEventKind::BecameReady => {
                if ready_since.is_none() {
                    ready_since = Some(ts);
                }
            }
            QuorumReadyEventKind::LostReady => {
                ready_since = None;
            }
            QuorumReadyEventKind::Executed => {
                let start = ready_since?;
                return ts.checked_sub(start);
            }
        }
    }
    None
}

#[derive(Clone, Debug)]
pub struct ApprovalEvent {
    pub approver: String,
    pub timestamp: u64,
}

/// Measures seconds from `created_at` to the first independent approval,
/// excluding proposer self-approvals and duplicate approver events (#1230).
/// Returns `None` when no independent approval exists.
pub fn measure_time_to_first_independent_approval(
    proposer: &str,
    created_at: u64,
    events: &[ApprovalEvent],
) -> Option<u64> {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut earliest: Option<u64> = None;
    for ev in events {
        if ev.approver == proposer || !seen.insert(ev.approver.as_str()) {
            continue;
        }
        if ev.timestamp >= created_at {
            earliest = Some(match earliest {
                Some(prev) => prev.min(ev.timestamp),
                None => ev.timestamp,
            });
        }
    }
    earliest.map(|ts| ts - created_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_categories_and_retains_uncategorized() {
        let res = compare_turnaround_by_category(&[
            ("testnet".into(), "T1".into(), Some("payroll".into()), Some(10)),
            ("testnet".into(), "T1".into(), Some("payroll".into()), Some(30)),
            ("testnet".into(), "T1".into(), None, Some(50)),
        ]);
        let uncat = CategoryScope {
            network: "testnet".into(),
            treasury: "T1".into(),
            category: "uncategorized".into(),
        };
        assert_eq!(res[&uncat].median_secs, Some(50));
    }

    #[test]
    fn groups_pending_proposals_at_exact_cutoffs_and_excludes_terminal() {
        let now = 300_000;
        let groups = group_pending_proposals_by_waiting_time(
            &[
                PendingProposalRecord { id: "a".into(), created_at: now - 3_599, is_terminal: false },
                PendingProposalRecord { id: "b".into(), created_at: now - 3_600, is_terminal: false },
                PendingProposalRecord { id: "c".into(), created_at: now - 86_400, is_terminal: false },
                PendingProposalRecord { id: "d".into(), created_at: now - 259_200, is_terminal: false },
                PendingProposalRecord { id: "done".into(), created_at: now - 10, is_terminal: true },
            ],
            now,
        );
        assert_eq!(groups[&WaitingAgeBucket::Under1Hour], vec!["a"]);
        assert_eq!(groups[&WaitingAgeBucket::OneTo24Hours], vec!["b"]);
        assert_eq!(groups[&WaitingAgeBucket::OneTo3Days], vec!["c"]);
        assert_eq!(groups[&WaitingAgeBucket::Over3Days], vec!["d"]);
    }

    #[test]
    fn execution_delay_resets_after_revoke_and_renewed_approval() {
        let delay = measure_execution_delay_after_final_quorum(&[
            (100, QuorumReadyEventKind::BecameReady),
            (150, QuorumReadyEventKind::LostReady),
            (200, QuorumReadyEventKind::BecameReady),
            (260, QuorumReadyEventKind::Executed),
        ]);
        assert_eq!(delay, Some(60));
    }

    #[test]
    fn first_independent_approval_excludes_self_and_duplicates() {
        let none = measure_time_to_first_independent_approval(
            "alice",
            100,
            &[ApprovalEvent { approver: "alice".into(), timestamp: 110 }],
        );
        assert_eq!(none, None);

        let some = measure_time_to_first_independent_approval(
            "alice",
            100,
            &[
                ApprovalEvent { approver: "alice".into(), timestamp: 105 },
                ApprovalEvent { approver: "bob".into(), timestamp: 140 },
                ApprovalEvent { approver: "bob".into(), timestamp: 120 },
            ],
        );
        assert_eq!(some, Some(40));
    }
}
