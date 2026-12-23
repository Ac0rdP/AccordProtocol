//! Time from proposal creation to the first quorum crossing (#1229).
//!
//! Unknown durations are `None`. A measured instant crossing is `Some(0)`.
//! The binary does not call this reconstruction yet; unit tests cover it, and
//! the non-test build allows the otherwise-unused items.
#![cfg_attr(not(test), allow(dead_code))]

use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ApprovalKind {
    Approve,
    Revoke,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApprovalAction {
    pub network: String,
    pub treasury: String,
    pub proposal_id: String,
    pub kind: ApprovalKind,
    pub approver: String,
    pub weight: u64,
    /// Unix seconds. Actions are ordered by this, then by input order.
    pub at_unix: i64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuorumTimingQuery {
    pub network: String,
    pub treasury: String,
    pub proposal_id: String,
    pub quorum_weight: Option<u64>,
    pub created_at_unix: Option<i64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuorumTiming {
    pub seconds: Option<u64>,
    pub reason: Option<&'static str>,
    pub crossed_at_unix: Option<i64>,
}

fn unknown(reason: &'static str) -> QuorumTiming {
    QuorumTiming {
        seconds: None,
        reason: Some(reason),
        crossed_at_unix: None,
    }
}

/// Reconstructs how long a proposal took to first reach quorum.
///
/// Approvals contribute the weight recorded on that event. A revocation
/// removes that approver. The first time the running total meets quorum is
/// kept even if a later revocation drops the total back below it.
/// Actions outside `network` and `treasury` are ignored.
pub fn reconstruct_time_to_first_quorum(
    query: &QuorumTimingQuery,
    actions: &[ApprovalAction],
) -> QuorumTiming {
    let network = query.network.trim();
    let treasury = query.treasury.trim();
    let proposal_id = query.proposal_id.trim();
    if network.is_empty() || treasury.is_empty() || proposal_id.is_empty() {
        return unknown("missing_configuration");
    }
    let Some(quorum) = query.quorum_weight.filter(|weight| *weight >= 1) else {
        return unknown("missing_configuration");
    };
    let Some(created_at) = query.created_at_unix else {
        return unknown("missing_configuration");
    };

    let mut scoped: Vec<(usize, &ApprovalAction)> = Vec::new();
    for (index, action) in actions.iter().enumerate() {
        if action.network != network
            || !action.treasury.eq_ignore_ascii_case(treasury)
            || action.proposal_id != proposal_id
        {
            continue;
        }
        if action.approver.trim().is_empty() {
            return unknown("missing_configuration");
        }
        scoped.push((index, action));
    }
    scoped.sort_by(|a, b| a.1.at_unix.cmp(&b.1.at_unix).then(a.0.cmp(&b.0)));

    let mut active: BTreeMap<&str, u64> = BTreeMap::new();
    let mut crossed_at = None;
    for (_, action) in scoped {
        match action.kind {
            ApprovalKind::Approve => {
                active.insert(action.approver.as_str(), action.weight);
            }
            ApprovalKind::Revoke => {
                active.remove(action.approver.as_str());
            }
        }
        let sum: u64 = active.values().sum();
        if crossed_at.is_none() && sum >= quorum {
            crossed_at = Some(action.at_unix);
        }
    }

    let Some(crossed_at) = crossed_at else {
        return unknown("quorum_not_reached");
    };
    let Some(seconds) = crossed_at.checked_sub(created_at) else {
        return unknown("missing_configuration");
    };
    if seconds < 0 {
        return unknown("missing_configuration");
    }
    QuorumTiming {
        seconds: Some(seconds as u64),
        reason: None,
        crossed_at_unix: Some(crossed_at),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query() -> QuorumTimingQuery {
        QuorumTimingQuery {
            network: "testnet".into(),
            treasury: "CTREASURY".into(),
            proposal_id: "7".into(),
            quorum_weight: Some(5),
            created_at_unix: Some(1_000),
        }
    }

    fn action(kind: ApprovalKind, approver: &str, weight: u64, at_unix: i64) -> ApprovalAction {
        ApprovalAction {
            network: "testnet".into(),
            treasury: "CTREASURY".into(),
            proposal_id: "7".into(),
            kind,
            approver: approver.into(),
            weight,
            at_unix,
        }
    }

    #[test]
    fn keeps_the_first_crossing_after_a_later_revoke() {
        let actions = vec![
            action(ApprovalKind::Approve, "bob", 3, 1_040),
            action(ApprovalKind::Approve, "alice", 2, 1_010),
            action(ApprovalKind::Revoke, "alice", 2, 1_200),
            action(ApprovalKind::Approve, "cara", 9, 1_300),
        ];
        let timing = reconstruct_time_to_first_quorum(&query(), &actions);
        assert_eq!(timing.seconds, Some(40));
        assert_eq!(timing.crossed_at_unix, Some(1_040));
        assert_eq!(timing.reason, None);
    }

    #[test]
    fn missing_configuration_and_an_unreached_quorum_are_unknown_not_zero() {
        let events = vec![action(ApprovalKind::Approve, "alice", 1, 1_010)];
        let mut missing = query();
        missing.network = "  ".into();
        let timing = reconstruct_time_to_first_quorum(&missing, &events);
        assert_eq!(timing.seconds, None);
        assert_eq!(timing.reason, Some("missing_configuration"));

        let short = reconstruct_time_to_first_quorum(&query(), &events);
        assert_eq!(short.seconds, None);
        assert_eq!(short.reason, Some("quorum_not_reached"));
    }

    #[test]
    fn other_scopes_are_ignored_and_an_instant_crossing_is_zero() {
        let mut other = action(ApprovalKind::Approve, "alice", 5, 1_001);
        other.network = "mainnet".into();
        let isolated = reconstruct_time_to_first_quorum(&query(), &[other.clone()]);
        assert_eq!(isolated.seconds, None);
        assert_eq!(isolated.reason, Some("quorum_not_reached"));

        let instant = action(ApprovalKind::Approve, "cara", 5, 1_000);
        let zero = reconstruct_time_to_first_quorum(&query(), &[other, instant]);
        assert_eq!(zero.seconds, Some(0));
        assert_eq!(zero.reason, None);
    }

    #[test]
    fn an_in_scope_action_without_an_approver_is_missing_configuration() {
        let mut blank = action(ApprovalKind::Approve, "alice", 5, 1_000);
        blank.approver.clear();
        let timing = reconstruct_time_to_first_quorum(&query(), &[blank]);
        assert_eq!(timing.seconds, None);
        assert_eq!(timing.reason, Some("missing_configuration"));
    }
}
