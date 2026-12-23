use std::{
    collections::{BTreeMap, HashMap},
    env,
    net::SocketAddr,
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result, bail};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{StatusCode, header},
    middleware,
    response::IntoResponse,
    routing::{delete, get, post, put},
};
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    PgPool, QueryBuilder,
    postgres::{PgPoolOptions, Postgres},
    types::Json as SqlJson,
};
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

mod admin;
mod alert_rules;
mod alerts;
mod benchmarks;
mod billing;
mod branding;
mod costs;
mod digest;
mod freshness;
mod funnel;
mod http_cache;
mod integrations;
mod kpi;
mod limits;
mod mail;
mod quorum_time;
mod reports;
mod schedule;
mod scope;
mod templates;
mod workflows;

#[cfg(test)]
mod contract_tests;

use alerts::AlertEngine;
use limits::Limits;
use mail::ReportTransport;
use reports::{ReportFormat, ReportPeriod};
use schedule::{ReportConfig, ReportConfigSummary, ReportRunRecord, run_reports};
use scope::{RequestScope, ScopeConfig, push_scope};

#[derive(Clone)]
struct Config {
    listen_host: String,
    listen_port: u16,
    database_url: String,
    scope: ScopeConfig,
    limits: limits::LimitsConfig,
}

mod graphql;
mod metrics;

#[derive(Clone)]
struct AppState {
    pool: PgPool,
    /// The contract the GraphQL schema is scoped to (the first configured one).
    contract_id: String,
    scope: ScopeConfig,
    reports: Arc<ReportConfig>,
    transport: Option<Arc<dyn ReportTransport>>,
    limits: Arc<Limits>,
    alert_engine: Option<Arc<AlertEngine>>,
    /// Bearer token the write endpoints require; `None` leaves them open.
    admin_token: Option<Arc<str>>,
    /// Smallest peer cohort `/benchmarks/peers` will publish statistics for.
    benchmark_min_peers: usize,
    schema: graphql::AccordSchema,
    graphql_timeout: Duration,
}

impl AppState {
    #[cfg(test)]
    fn new(pool: PgPool, contract_id: String) -> Self {
        let scope = ScopeConfig::new(vec![contract_id.clone()], vec!["testnet".to_owned()]);
        Self::with_scope(pool, scope, Arc::new(ReportConfig::disabled()), None)
    }

    fn with_scope(
        pool: PgPool,
        scope: ScopeConfig,
        reports: Arc<ReportConfig>,
        transport: Option<Arc<dyn ReportTransport>>,
    ) -> Self {
        Self {
            pool,
            contract_id: scope.contract_ids.first().cloned().unwrap_or_default(),
            scope,
            reports,
            transport,
            limits: Arc::new(Limits::disabled()),
            alert_engine: None,
            admin_token: None,
            benchmark_min_peers: benchmarks::DEFAULT_MIN_PEERS,
            schema: graphql::build_schema(&graphql::GraphqlConfig::default()),
            graphql_timeout: graphql::GraphqlConfig::default().timeout,
        }
    }

    fn with_limits(mut self, limits: Arc<Limits>) -> Self {
        self.limits = limits;
        self
    }

    fn with_alerts(mut self, engine: Option<Arc<AlertEngine>>) -> Self {
        self.alert_engine = engine;
        self
    }

    fn with_admin_token(mut self, token: Option<Arc<str>>) -> Self {
        self.admin_token = token;
        self
    }

    fn with_benchmark_min_peers(mut self, peers: usize) -> Self {
        self.benchmark_min_peers = peers;
        self
    }

    fn with_graphql(mut self, config: graphql::GraphqlConfig) -> Self {
        self.schema = graphql::build_schema(&config);
        self.graphql_timeout = config.timeout;
        self
    }
}

impl Config {
    fn from_env() -> Result<Self> {
        let listen_host = env::var("LISTEN_HOST").unwrap_or_else(|_| "127.0.0.1".into());
        let listen_port = env::var("LISTEN_PORT")
            .unwrap_or_else(|_| "8080".into())
            .parse()
            .context("LISTEN_PORT must be a valid port number")?;
        let database_url = env::var("DATABASE_URL")
            .context("DATABASE_URL must point to the indexer PostgreSQL database")?;
        let scope = ScopeConfig::from_env()?;
        let limits = limits::LimitsConfig::from_env()?;

        if listen_host.is_empty() {
            bail!("LISTEN_HOST must not be empty");
        }

        Ok(Self {
            listen_host,
            listen_port,
            database_url,
            scope,
            limits,
        })
    }
}

#[derive(Serialize)]
struct RootResponse {
    service: &'static str,
    status: &'static str,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    database: &'static str,
}

/// One dependency of the service and whether it is healthy.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusCheck {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    age_seconds: Option<u64>,
}

/// Structured service status consumed by the public status page.
///
/// `/health` and `/readyz` answer a single boolean; the status page needs to
/// know *which* dependency is unhappy, so every dependency is reported on its
/// own and the overall status is derived from them.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusResponse {
    service: &'static str,
    status: &'static str,
    checks: BTreeMap<&'static str, StatusCheck>,
    updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_ledger: Option<i64>,
}

fn app(state: AppState) -> Router {
    Router::new()
        .route("/", get(root))
        .route("/health", get(health))
        .route("/livez", get(livez))
        .route("/readyz", get(readyz))
        .route("/status", get(status))
        .route("/metrics", get(metrics_endpoint))
        .route("/freshness", get(freshness::get))
        .route(
            "/graphql",
            post(graphql::handler).layer(DefaultBodyLimit::max(graphql::MAX_BODY_BYTES)),
        )
        .route("/proposals", get(proposals::list))
        .route("/proposals/funnel", get(funnel::list))
        .route("/proposals/{id}", get(proposals::get_detail))
        .route("/spend/by-category", get(spend::by_category))
        .route("/treasury/kpis", get(kpi::list))
        .route("/benchmarks/peers", get(benchmarks::peers))
        .route("/costs/attribution", get(costs::attribution))
        .route("/reports", get(report_api::list))
        .route("/reports/run", post(report_api::run_now))
        .route(
            "/report-templates",
            get(templates::list)
                .put(templates::put)
                .delete(templates::delete)
                .layer(DefaultBodyLimit::max(templates::MAX_BODY_BYTES)),
        )
        .route("/integrations", get(integrations::list))
        .route(
            "/integrations/{id}",
            put(integrations::put)
                .delete(integrations::delete)
                .layer(DefaultBodyLimit::max(integrations::MAX_BODY_BYTES)),
        )
        .route(
            "/branding",
            get(branding::list)
                .put(branding::put)
                .delete(branding::delete)
                .layer(DefaultBodyLimit::max(branding::MAX_BODY_BYTES)),
        )
        .route("/billing", get(billing::get_plan))
        .route(
            "/billing/plan",
            put(billing::update_plan).layer(DefaultBodyLimit::max(billing::MAX_BODY_BYTES)),
        )
        .route(
            "/workflows/webhooks",
            get(workflows::list)
                .post(workflows::create)
                .layer(DefaultBodyLimit::max(workflows::MAX_BODY_BYTES)),
        )
        .route("/workflows/webhooks/{id}", delete(workflows::remove))
        .route(
            "/workflows/webhooks/{id}/test",
            post(workflows::test_trigger),
        )
        .route("/alerts", get(alert_api::list))
        .route("/alerts/rules", get(alert_api::rules))
        .route(
            "/alert-rules",
            get(alert_rules::list)
                .post(alert_rules::create)
                .layer(DefaultBodyLimit::max(alert_rules::MAX_BODY_BYTES)),
        )
        .route(
            "/alert-rules/test",
            post(alert_rules::test_draft).layer(DefaultBodyLimit::max(alert_rules::MAX_BODY_BYTES)),
        )
        .route(
            "/alert-rules/{id}",
            get(alert_rules::get_one)
                .put(alert_rules::replace)
                .delete(alert_rules::remove)
                .layer(DefaultBodyLimit::max(alert_rules::MAX_BODY_BYTES)),
        )
        .route("/alert-rules/{id}/pause", post(alert_rules::pause))
        .route("/alert-rules/{id}/resume", post(alert_rules::resume))
        .route("/alert-rules/{id}/test", post(alert_rules::test_saved))
        .route("/owners/participation", get(owner_participation::list))
        .layer(middleware::from_fn_with_state(state.clone(), limits::guard))
        .layer(middleware::from_fn(metrics::track))
        .with_state(state)
}

mod spend {
    use super::*;

    const CATEGORIES: &[&str] = &["Transfer", "Payroll", "Grant", "Ops", "Other"];

    /// Query parameters `GET /spend/by-category` accepts.
    pub(super) const QUERY_PARAMS: &[&str] =
        &["token", "startDate", "endDate", "contractId", "network"];

    #[derive(Serialize)]
    pub(super) struct CategorySpendBucket {
        category: String,
        token: String,
        total: String,
        count: i64,
        share: f64,
    }

    #[derive(sqlx::FromRow)]
    struct CategoryTotal {
        category: String,
        total: String,
        count: i64,
    }

    #[derive(Debug, Default)]
    struct SpendQuery {
        token: Option<String>,
        start_date: Option<DateTime<Utc>>,
        end_date: Option<DateTime<Utc>>,
        scope: RequestScope,
    }

    pub(super) async fn by_category(
        State(state): State<AppState>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<Vec<CategorySpendBucket>>, (StatusCode, Json<proposals::ApiError>)> {
        let query = parse_query(raw, &state.scope).map_err(|details| {
            (
                StatusCode::BAD_REQUEST,
                Json(proposals::ApiError::invalid(details)),
            )
        })?;

        let mut token_query = QueryBuilder::<Postgres>::new(
            "SELECT DISTINCT token FROM proposals WHERE status = 'executed' AND kind = 'transfer'",
        );
        push_scope(&mut token_query, "", &query.scope);
        if let Some(token) = query.token.as_deref() {
            token_query.push(" AND token = ").push_bind(token);
        }
        token_query.push(" ORDER BY token");
        let mut tokens: Vec<String> = token_query
            .build_query_scalar()
            .fetch_all(&state.pool)
            .await
            .map_err(proposals::internal_error)?;
        if tokens.is_empty() {
            tokens.push(query.token.clone().unwrap_or_else(|| "XLM".to_owned()));
        }

        let mut buckets = Vec::new();
        for token in tokens {
            let mut totals_query = QueryBuilder::<Postgres>::new(
                "SELECT category, COALESCE(SUM(amount::numeric), 0)::text AS total, \
                 COUNT(*)::bigint AS count FROM proposals \
                 WHERE status = 'executed' AND kind = 'transfer' AND token = ",
            );
            totals_query.push_bind(&token);
            push_scope(&mut totals_query, "", &query.scope);
            if let Some(start) = query.start_date {
                totals_query.push(" AND executed_at >= ").push_bind(start);
            }
            if let Some(end) = query.end_date {
                totals_query.push(" AND executed_at <= ").push_bind(end);
            }
            totals_query.push(" GROUP BY category");
            let totals: Vec<CategoryTotal> = totals_query
                .build_query_as()
                .fetch_all(&state.pool)
                .await
                .map_err(proposals::internal_error)?;
            buckets.extend(build_buckets(token, totals));
        }

        Ok(Json(buckets))
    }

    fn build_buckets(token: String, totals: Vec<CategoryTotal>) -> Vec<CategorySpendBucket> {
        let totals: HashMap<String, CategoryTotal> = totals
            .into_iter()
            .map(|total| (total.category.clone(), total))
            .collect();
        let grand_total: f64 = totals
            .values()
            .filter_map(|row| row.total.parse::<f64>().ok())
            .sum();

        CATEGORIES
            .iter()
            .map(|category| {
                let row = totals.get(*category);
                let total = row
                    .map(|row| row.total.clone())
                    .unwrap_or_else(|| "0".to_owned());
                let amount = total.parse::<f64>().unwrap_or(0.0);
                CategorySpendBucket {
                    category: (*category).to_owned(),
                    token: token.clone(),
                    total,
                    count: row.map(|row| row.count).unwrap_or(0),
                    share: if grand_total == 0.0 {
                        0.0
                    } else {
                        amount / grand_total * 100.0
                    },
                }
            })
            .collect()
    }

    fn parse_query(
        raw: HashMap<String, String>,
        config: &ScopeConfig,
    ) -> Result<SpendQuery, Vec<proposals::ErrorDetail>> {
        let mut details = Vec::new();
        for key in raw.keys() {
            if !QUERY_PARAMS.contains(&key.as_str()) {
                details.push(proposals::detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }
        let start_date = proposals::parse_date(&raw, "startDate", false, &mut details);
        let end_date = proposals::parse_date(&raw, "endDate", true, &mut details);
        if matches!((start_date, end_date), (Some(start), Some(end)) if start > end) {
            details.push(proposals::detail(
                "startDate",
                "must be before or equal to endDate",
                "INVALID_DATE_RANGE",
            ));
        }
        let scope = config.resolve(&raw, &mut details);
        if !details.is_empty() {
            return Err(details);
        }
        Ok(SpendQuery {
            token: proposals::nonempty(&raw, "token"),
            start_date,
            end_date,
            scope,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::{CategoryTotal, ScopeConfig, build_buckets, parse_query};
        use std::collections::HashMap;

        fn scope() -> ScopeConfig {
            ScopeConfig::new(vec!["test-contract".into()], vec!["testnet".into()])
        }

        #[test]
        fn includes_every_category_with_zeroes() {
            let buckets = build_buckets("XLM".to_owned(), Vec::new());

            assert_eq!(buckets.len(), 5);
            assert!(buckets.iter().all(|bucket| bucket.total == "0"));
            assert!(buckets.iter().all(|bucket| bucket.count == 0));
            assert!(buckets.iter().all(|bucket| bucket.share == 0.0));
        }

        #[test]
        fn computes_shares_for_each_token() {
            let buckets = build_buckets(
                "USDC".to_owned(),
                vec![
                    CategoryTotal {
                        category: "Payroll".to_owned(),
                        total: "75.0000000".to_owned(),
                        count: 3,
                    },
                    CategoryTotal {
                        category: "Grant".to_owned(),
                        total: "25.0000000".to_owned(),
                        count: 1,
                    },
                ],
            );

            let payroll = buckets
                .iter()
                .find(|bucket| bucket.category == "Payroll")
                .unwrap();
            let grant = buckets
                .iter()
                .find(|bucket| bucket.category == "Grant")
                .unwrap();
            let ops = buckets
                .iter()
                .find(|bucket| bucket.category == "Ops")
                .unwrap();
            assert_eq!(payroll.share, 75.0);
            assert_eq!(grant.share, 25.0);
            assert_eq!(ops.share, 0.0);
            assert_eq!(payroll.token, "USDC");
        }

        #[test]
        fn rejects_inverted_date_ranges_and_unsupported_parameters() {
            let error = parse_query(
                HashMap::from([
                    ("startDate".to_owned(), "2026-09-27".to_owned()),
                    ("endDate".to_owned(), "2026-09-26".to_owned()),
                    ("limit".to_owned(), "5".to_owned()),
                ]),
                &scope(),
            )
            .unwrap_err();

            assert_eq!(error.len(), 2);
        }
    }
}

mod report_api {
    use super::*;

    pub(super) const STATUSES: &[&str] = &["generated", "delivered", "failed"];

    /// Query parameters `GET /reports` accepts.
    pub(super) const LIST_PARAMS: &[&str] = &[
        "limit",
        "offset",
        "status",
        "format",
        "contractId",
        "network",
    ];
    /// Query parameters `POST /reports/run` accepts.
    pub(super) const RUN_PARAMS: &[&str] = &["format", "periodDays", "contractId", "network"];

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct ReportPage {
        config: ReportConfigSummary,
        next_run: Option<DateTime<Utc>>,
        runs: Vec<ReportRunRecord>,
        total: i64,
        limit: i64,
        offset: i64,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct ManualRunResponse {
        period: ReportPeriod,
        runs: Vec<ReportRunRecord>,
    }

    /// `GET /reports` — the configured schedule plus the recorded report runs,
    /// newest first. Scoped and filterable the same way the other endpoints are.
    pub(super) async fn list(
        State(state): State<AppState>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<ReportPage>, (StatusCode, Json<proposals::ApiError>)> {
        let mut details = Vec::new();
        for key in raw.keys() {
            if !LIST_PARAMS.contains(&key.as_str()) {
                details.push(proposals::detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }

        let limit = proposals::parse_integer(&raw, "limit", 20, 1, 100, &mut details);
        let offset = proposals::parse_integer(&raw, "offset", 0, 0, i64::MAX, &mut details);

        let status = proposals::nonempty(&raw, "status");
        if let Some(value) = status.as_deref()
            && !STATUSES.contains(&value)
        {
            details.push(proposals::detail(
                "status",
                "must be one of: generated, delivered, failed",
                "INVALID_STATUS",
            ));
        }

        let format = match proposals::nonempty(&raw, "format") {
            None => None,
            Some(value) => match value.parse::<ReportFormat>() {
                Ok(format) => Some(format),
                Err(_) => {
                    details.push(proposals::detail(
                        "format",
                        "must be csv or pdf",
                        "INVALID_FORMAT",
                    ));
                    None
                }
            },
        };

        let scope = state.scope.resolve(&raw, &mut details);
        if !details.is_empty() {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(proposals::ApiError::invalid(details)),
            ));
        }

        let mut count =
            QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM report_runs WHERE TRUE");
        push_scope(&mut count, "", &scope);
        add_filters(&mut count, status.as_deref(), format);
        let total: i64 = count
            .build_query_scalar()
            .fetch_one(&state.pool)
            .await
            .map_err(internal_error)?;

        let mut rows = QueryBuilder::<Postgres>::new(
            "SELECT id, network, contract_id, period_start, period_end, format, trigger_source, \
             status, attempts, recipients, byte_size, file_path, error, created_at, delivered_at \
             FROM report_runs WHERE TRUE",
        );
        push_scope(&mut rows, "", &scope);
        add_filters(&mut rows, status.as_deref(), format);
        rows.push(" ORDER BY created_at DESC, id DESC LIMIT ");
        rows.push_bind(limit);
        rows.push(" OFFSET ");
        rows.push_bind(offset);

        let runs = rows
            .build_query_as::<ReportRunRecord>()
            .fetch_all(&state.pool)
            .await
            .map_err(internal_error)?;

        Ok(Json(ReportPage {
            config: state.reports.summary(state.transport.as_ref()),
            next_run: state.reports.next_run_after(Utc::now()),
            runs,
            total,
            limit,
            offset,
        }))
    }

    /// `POST /reports/run` — generates and delivers a report immediately for the
    /// scoped contracts, without waiting for the schedule.
    pub(super) async fn run_now(
        State(state): State<AppState>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<ManualRunResponse>, (StatusCode, Json<proposals::ApiError>)> {
        let mut details = Vec::new();
        for key in raw.keys() {
            if !RUN_PARAMS.contains(&key.as_str()) {
                details.push(proposals::detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }

        let period_days = proposals::parse_integer(
            &raw,
            "periodDays",
            state.reports.period_days,
            1,
            3650,
            &mut details,
        );

        let mut config = (*state.reports).clone();
        if let Some(value) = proposals::nonempty(&raw, "format") {
            match value.parse::<ReportFormat>() {
                Ok(format) => config.formats = vec![format],
                Err(_) => details.push(proposals::detail(
                    "format",
                    "must be csv or pdf",
                    "INVALID_FORMAT",
                )),
            }
        }
        config.period_days = period_days;

        let scope = state.scope.resolve(&raw, &mut details);
        if !details.is_empty() {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(proposals::ApiError::invalid(details)),
            ));
        }

        let pairs: Vec<(String, String)> = scope
            .networks
            .iter()
            .flat_map(|network| {
                scope
                    .contract_ids
                    .iter()
                    .map(move |contract_id| (network.clone(), contract_id.clone()))
            })
            .collect();

        let now = Utc::now();
        let period = ReportPeriod::ending_at(now, period_days);
        let runs = run_reports(
            &state.pool,
            &pairs,
            &config,
            state.transport.as_ref(),
            "manual",
            period,
            now,
        )
        .await;

        Ok(Json(ManualRunResponse { period, runs }))
    }

    fn add_filters(
        builder: &mut QueryBuilder<'_, Postgres>,
        status: Option<&str>,
        format: Option<ReportFormat>,
    ) {
        if let Some(status) = status {
            builder.push(" AND status = ").push_bind(status.to_owned());
        }
        if let Some(format) = format {
            builder
                .push(" AND format = ")
                .push_bind(format.as_str().to_owned());
        }
    }

    fn internal_error(error: sqlx::Error) -> (StatusCode, Json<proposals::ApiError>) {
        tracing::error!(%error, "failed to query treasury report runs");
        proposals::internal_error(error)
    }
}

mod alert_api {
    use super::*;
    use alerts::{Rule, StormSettings};

    pub(super) const SEVERITIES: &[&str] = &["info", "warning", "critical"];

    /// Query parameters `GET /alerts` accepts.
    pub(super) const QUERY_PARAMS: &[&str] = &[
        "limit",
        "offset",
        "ruleId",
        "severity",
        "contractId",
        "network",
    ];

    #[derive(Serialize, sqlx::FromRow)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct AlertRecord {
        id: i64,
        rule_id: String,
        kind: String,
        severity: String,
        network: String,
        contract_id: String,
        subject: String,
        message: String,
        details: SqlJson<serde_json::Value>,
        fired_at: DateTime<Utc>,
        delivered_channels: SqlJson<Vec<String>>,
        failed_channels: SqlJson<Vec<String>>,
    }

    #[derive(Serialize)]
    pub(super) struct AlertPage {
        alerts: Vec<AlertRecord>,
        total: i64,
        limit: i64,
        offset: i64,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct RulesResponse {
        enabled: bool,
        rules: Vec<Rule>,
        cooldown_secs: Option<u64>,
        max_alerts_per_window: Option<u32>,
        storm_window_secs: Option<u64>,
    }

    /// `GET /alerts` — raised alerts, newest first.
    pub(super) async fn list(
        State(state): State<AppState>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<AlertPage>, (StatusCode, Json<proposals::ApiError>)> {
        let mut details = Vec::new();
        for key in raw.keys() {
            if !QUERY_PARAMS.contains(&key.as_str()) {
                details.push(proposals::detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }
        let limit = proposals::parse_integer(&raw, "limit", 20, 1, 100, &mut details);
        let offset = proposals::parse_integer(&raw, "offset", 0, 0, i64::MAX, &mut details);
        let severity = proposals::nonempty(&raw, "severity");
        if let Some(value) = severity.as_deref()
            && !SEVERITIES.contains(&value)
        {
            details.push(proposals::detail(
                "severity",
                "must be one of: info, warning, critical",
                "INVALID_SEVERITY",
            ));
        }
        let scope = state.scope.resolve(&raw, &mut details);
        if !details.is_empty() {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(proposals::ApiError::invalid(details)),
            ));
        }
        let rule_id = proposals::nonempty(&raw, "ruleId");

        let mut count = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM alerts WHERE TRUE");
        push_scope(&mut count, "", &scope);
        add_filters(&mut count, rule_id.as_deref(), severity.as_deref());
        let total: i64 = count
            .build_query_scalar()
            .fetch_one(&state.pool)
            .await
            .map_err(internal_error)?;

        let mut rows = QueryBuilder::<Postgres>::new(
            "SELECT id, rule_id, kind, severity, network, contract_id, subject, message, \
             details, fired_at, delivered_channels, failed_channels FROM alerts WHERE TRUE",
        );
        push_scope(&mut rows, "", &scope);
        add_filters(&mut rows, rule_id.as_deref(), severity.as_deref());
        rows.push(" ORDER BY fired_at DESC, id DESC LIMIT ");
        rows.push_bind(limit);
        rows.push(" OFFSET ");
        rows.push_bind(offset);
        let alerts = rows
            .build_query_as::<AlertRecord>()
            .fetch_all(&state.pool)
            .await
            .map_err(internal_error)?;

        Ok(Json(AlertPage {
            alerts,
            total,
            limit,
            offset,
        }))
    }

    /// `GET /alerts/rules` — the configured rules and storm protection.
    pub(super) async fn rules(State(state): State<AppState>) -> Json<RulesResponse> {
        let active = state
            .alert_engine
            .as_ref()
            .map(|engine| (engine.rules(), engine.settings().clone()))
            .filter(|(rules, _)| !rules.is_empty());
        Json(match active {
            Some((
                rules,
                StormSettings {
                    cooldown,
                    max_alerts,
                    window,
                },
            )) => RulesResponse {
                enabled: true,
                rules,
                cooldown_secs: Some(cooldown.as_secs()),
                max_alerts_per_window: Some(max_alerts),
                storm_window_secs: Some(window.as_secs()),
            },
            None => RulesResponse {
                enabled: false,
                rules: Vec::new(),
                cooldown_secs: None,
                max_alerts_per_window: None,
                storm_window_secs: None,
            },
        })
    }

    fn add_filters<'a>(
        builder: &mut QueryBuilder<'a, Postgres>,
        rule_id: Option<&'a str>,
        severity: Option<&'a str>,
    ) {
        if let Some(rule_id) = rule_id {
            builder.push(" AND rule_id = ").push_bind(rule_id);
        }
        if let Some(severity) = severity {
            builder.push(" AND severity = ").push_bind(severity);
        }
    }

    fn internal_error(error: sqlx::Error) -> (StatusCode, Json<proposals::ApiError>) {
        tracing::error!(%error, "failed to query alerts");
        proposals::internal_error(error)
    }
}

async fn root() -> Json<RootResponse> {
    Json(RootResponse {
        service: "accord-analytics-api",
        status: "ok",
    })
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    match sqlx::query("SELECT 1").execute(&state.pool).await {
        Ok(_) => (
            StatusCode::OK,
            Json(HealthResponse {
                status: "ok",
                database: "connected",
            }),
        ),
        Err(error) => {
            tracing::error!(%error, "analytics database health check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(HealthResponse {
                    status: "unavailable",
                    database: "disconnected",
                }),
            )
        }
    }
}

#[derive(Serialize)]
struct LivenessResponse {
    status: &'static str,
}

/// Liveness: the process is up and serving requests; never touches the database.
async fn livez() -> Json<LivenessResponse> {
    Json(LivenessResponse { status: "ok" })
}

/// Readiness: the datastore answers within two seconds.
async fn readyz(State(state): State<AppState>) -> impl IntoResponse {
    let ping = tokio::time::timeout(
        Duration::from_secs(2),
        sqlx::query("SELECT 1").execute(&state.pool),
    )
    .await;
    match ping {
        Ok(Ok(_)) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "ok", "checks": { "database": "ok" } })),
        ),
        failure => {
            tracing::error!(?failure, "analytics database readiness check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "status": "unavailable",
                    "checks": { "database": "unavailable" }
                })),
            )
        }
    }
}

/// Maximum age of the indexer checkpoint before ingestion counts as degraded.
const INGESTION_MAX_STALENESS_SECONDS: f64 = 120.0;

/// Structured status for the public status page.
///
/// The overall status is derived from the individual checks: a broken datastore
/// is an `outage`, a datastore that answers but stale ingestion data is
/// `degraded`, everything else is `operational`.
async fn status(State(state): State<AppState>) -> impl IntoResponse {
    let mut checks: BTreeMap<&'static str, StatusCheck> = BTreeMap::new();

    let database = tokio::time::timeout(
        Duration::from_secs(2),
        sqlx::query("SELECT 1").execute(&state.pool),
    )
    .await;
    let database_ok = matches!(database, Ok(Ok(_)));
    if !database_ok {
        tracing::error!(?database, "analytics database status check failed");
    }
    checks.insert(
        "database",
        StatusCheck {
            ok: database_ok,
            detail: (!database_ok).then(|| "the datastore did not answer within 2s".to_owned()),
            age_seconds: None,
        },
    );

    // The checkpoint row is written by the indexer. A missing or stale row
    // means the analytics data is not advancing even though the API answers.
    let checkpoint = tokio::time::timeout(
        Duration::from_secs(2),
        sqlx::query_as::<_, (i64, f64)>(
            "SELECT last_ledger, EXTRACT(EPOCH FROM (NOW() - updated_at))::float8 \
             FROM checkpoints WHERE contract_id = $1",
        )
        .bind(&state.contract_id)
        .fetch_optional(&state.pool),
    )
    .await;

    let mut latest_ledger = None;
    let mut ingestion = StatusCheck {
        ok: false,
        detail: Some("no ingestion checkpoint recorded".to_owned()),
        age_seconds: None,
    };
    match checkpoint {
        Ok(Ok(Some((ledger, age)))) => {
            latest_ledger = Some(ledger);
            let age_seconds = age.max(0.0).round() as u64;
            let fresh = age <= INGESTION_MAX_STALENESS_SECONDS;
            ingestion = StatusCheck {
                ok: fresh,
                detail: (!fresh)
                    .then(|| format!("the indexer checkpoint has not advanced for {age_seconds}s")),
                age_seconds: Some(age_seconds),
            };
        }
        Ok(Ok(None)) => {}
        Ok(Err(error)) => {
            ingestion.detail = Some(format!(
                "the ingestion checkpoint could not be read: {error}"
            ));
        }
        Err(_) => {
            ingestion.detail = Some("the ingestion checkpoint did not answer within 2s".to_owned());
        }
    }
    checks.insert("ingestion", ingestion);

    let database_ok = checks.get("database").is_some_and(|check| check.ok);
    let status = if !database_ok {
        "outage"
    } else if checks.values().all(|check| check.ok) {
        "operational"
    } else {
        "degraded"
    };

    let code = if status == "outage" {
        StatusCode::SERVICE_UNAVAILABLE
    } else {
        StatusCode::OK
    };

    (
        code,
        Json(StatusResponse {
            service: "analytics-api",
            status,
            checks,
            updated_at: Utc::now().to_rfc3339(),
            latest_ledger,
        }),
    )
}

async fn metrics_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    use std::fmt::Write as _;

    let mut body = metrics::registry().render();

    let size = state.pool.size();
    let idle = state.pool.num_idle() as u32;
    body.push_str("# HELP accord_api_db_pool_connections Database pool connections by state.\n");
    body.push_str("# TYPE accord_api_db_pool_connections gauge\n");
    let _ = writeln!(
        body,
        "accord_api_db_pool_connections{{state=\"idle\"}} {idle}"
    );
    let _ = writeln!(
        body,
        "accord_api_db_pool_connections{{state=\"active\"}} {}",
        size.saturating_sub(idle)
    );

    body.push_str("# HELP accord_api_cache_entries Responses currently held in the cache.\n");
    body.push_str("# TYPE accord_api_cache_entries gauge\n");
    let _ = writeln!(
        body,
        "accord_api_cache_entries {}",
        limits::cache_len(&state.limits)
    );

    // Ingestion progress is best effort: a missing checkpoint row or an
    // unreachable database must not fail the scrape.
    let checkpoint = tokio::time::timeout(
        Duration::from_secs(2),
        sqlx::query_as::<_, (i64, f64)>(
            "SELECT last_ledger, EXTRACT(EPOCH FROM (NOW() - updated_at))::float8 \
             FROM checkpoints WHERE contract_id = $1",
        )
        .bind(&state.contract_id)
        .fetch_optional(&state.pool),
    )
    .await;
    if let Ok(Ok(Some((ledger, age)))) = checkpoint {
        body.push_str(
            "# HELP accord_api_indexed_ledger Last ledger recorded by the indexer checkpoint.\n",
        );
        body.push_str("# TYPE accord_api_indexed_ledger gauge\n");
        let _ = writeln!(body, "accord_api_indexed_ledger {ledger}");
        body.push_str("# HELP accord_api_checkpoint_age_seconds Seconds since the indexer checkpoint last advanced.\n");
        body.push_str("# TYPE accord_api_checkpoint_age_seconds gauge\n");
        let _ = writeln!(body, "accord_api_checkpoint_age_seconds {}", age.max(0.0));
    }

    ([(header::CONTENT_TYPE, metrics::CONTENT_TYPE)], body)
}

mod owner_participation {
    use super::*;

    pub(super) const QUERY_PARAMS: &[&str] = &[
        "limit",
        "offset",
        "startDate",
        "endDate",
        "contractId",
        "network",
    ];

    #[derive(Debug, Serialize, sqlx::FromRow)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct OwnerParticipationRow {
        pub owner: String,
        pub network: String,
        pub contract_id: String,
        pub total_proposals: i64,
        pub approved_proposals: i64,
        pub participation_rate: f64,
        pub avg_latency_seconds: Option<f64>,
        pub is_inactive: bool,
        pub last_approved_at: Option<DateTime<Utc>>,
    }

    #[derive(Debug, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct OwnerParticipationPage {
        pub items: Vec<OwnerParticipationRow>,
        pub total: i64,
        pub limit: i64,
        pub offset: i64,
    }

    pub(super) async fn list(
        State(state): State<AppState>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<OwnerParticipationPage>, (StatusCode, Json<proposals::ApiError>)> {
        let mut details = Vec::new();
        for key in raw.keys() {
            if !QUERY_PARAMS.contains(&key.as_str()) {
                details.push(proposals::detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }

        let limit = proposals::parse_integer(&raw, "limit", 20, 1, 100, &mut details);
        let offset = proposals::parse_integer(&raw, "offset", 0, 0, i64::MAX, &mut details);
        let start_date = proposals::parse_date(&raw, "startDate", false, &mut details);
        let end_date = proposals::parse_date(&raw, "endDate", true, &mut details);

        if matches!((start_date, end_date), (Some(start), Some(end)) if start > end) {
            details.push(proposals::detail(
                "startDate",
                "must be before or equal to endDate",
                "INVALID_DATE_RANGE",
            ));
        }

        let scope = state.scope.resolve(&raw, &mut details);
        if !details.is_empty() {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(proposals::ApiError::invalid(details)),
            ));
        }

        let mut total_query = QueryBuilder::<Postgres>::new(
            "SELECT COUNT(DISTINCT a.owner) FROM proposal_approvals a WHERE TRUE",
        );
        push_scope(&mut total_query, "a.", &scope);
        if let Some(start) = start_date {
            total_query.push(" AND a.occurred_at >= ").push_bind(start);
        }
        if let Some(end) = end_date {
            total_query.push(" AND a.occurred_at <= ").push_bind(end);
        }

        let total: i64 = total_query
            .build_query_scalar()
            .fetch_one(&state.pool)
            .await
            .unwrap_or(0);

        let mut data_query = QueryBuilder::<Postgres>::new(
            "SELECT a.owner, a.network, a.contract_id, \
             COUNT(DISTINCT p.proposal_id) AS total_proposals, \
             COUNT(DISTINCT a.proposal_id) AS approved_proposals, \
             ROUND((COUNT(DISTINCT a.proposal_id)::numeric / NULLIF(COUNT(DISTINCT p.proposal_id), 0) * 100)::numeric, 2)::float8 AS participation_rate, \
             AVG(EXTRACT(EPOCH FROM (a.occurred_at - p.created_at)))::float8 AS avg_latency_seconds, \
             (MAX(a.occurred_at) < NOW() - INTERVAL '30 days') AS is_inactive, \
             MAX(a.occurred_at) AS last_approved_at \
             FROM proposal_approvals a \
             JOIN proposals p ON a.network = p.network AND a.contract_id = p.contract_id \
             WHERE TRUE",
        );
        push_scope(&mut data_query, "a.", &scope);
        if let Some(start) = start_date {
            data_query.push(" AND a.occurred_at >= ").push_bind(start);
        }
        if let Some(end) = end_date {
            data_query.push(" AND a.occurred_at <= ").push_bind(end);
        }
        data_query.push(" GROUP BY a.owner, a.network, a.contract_id ORDER BY a.owner ASC");
        data_query
            .push(" LIMIT ")
            .push_bind(limit)
            .push(" OFFSET ")
            .push_bind(offset);

        let items: Vec<OwnerParticipationRow> = data_query
            .build_query_as()
            .fetch_all(&state.pool)
            .await
            .unwrap_or_default();

        Ok(Json(OwnerParticipationPage {
            items,
            total,
            limit,
            offset,
        }))
    }
}

mod proposals {
    use super::*;

    pub(super) const STATUSES: &[&str] = &["pending", "ready", "executed", "expired", "revoked"];
    pub(super) const CATEGORIES: &[&str] = &["Transfer", "Payroll", "Grant", "Ops", "Other"];

    /// Query parameters `GET /proposals` accepts.
    pub(super) const QUERY_PARAMS: &[&str] = &[
        "limit",
        "offset",
        "sort",
        "order",
        "status",
        "category",
        "owner",
        "token",
        "startDate",
        "endDate",
        "contractId",
        "network",
    ];
    /// Query parameters `GET /proposals/{id}` accepts.
    pub(super) const DETAIL_PARAMS: &[&str] = &["contractId", "network"];

    #[derive(Debug, Deserialize, sqlx::FromRow)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct ProposalRow {
        id: i64,
        network: String,
        contract_id: String,
        kind: String,
        to: String,
        amount: String,
        token: String,
        description: String,
        approvals: i32,
        threshold: i32,
        quorum_weight: Option<i32>,
        approval_weight: Option<i32>,
        total_weight: Option<i32>,
        approver_addresses: SqlJson<Vec<String>>,
        status: String,
        deadline: DateTime<Utc>,
        created_at: DateTime<Utc>,
        proposer: String,
        category: String,
        executed_at: Option<DateTime<Utc>>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct ProposalResponse {
        id: i64,
        network: String,
        contract_id: String,
        kind: String,
        to: String,
        amount: String,
        token: String,
        description: String,
        approvals: i32,
        threshold: i32,
        quorum_weight: Option<i32>,
        approval_weight: Option<i32>,
        total_weight: Option<i32>,
        status: String,
        deadline: DateTime<Utc>,
        deadline_ts: i64,
        created_at: DateTime<Utc>,
        proposer: String,
        user_has_approved: bool,
        approver_addresses: Vec<String>,
        category: String,
        executed_at: Option<DateTime<Utc>>,
    }

    impl From<ProposalRow> for ProposalResponse {
        fn from(row: ProposalRow) -> Self {
            Self {
                id: row.id,
                network: row.network,
                contract_id: row.contract_id,
                kind: row.kind,
                to: row.to,
                amount: row.amount,
                token: row.token,
                description: row.description,
                approvals: row.approvals,
                threshold: row.threshold,
                quorum_weight: row.quorum_weight,
                approval_weight: row.approval_weight,
                total_weight: row.total_weight,
                status: row.status,
                deadline_ts: row.deadline.timestamp(),
                deadline: row.deadline,
                created_at: row.created_at,
                proposer: row.proposer,
                user_has_approved: false,
                approver_addresses: row.approver_addresses.0,
                category: row.category,
                executed_at: row.executed_at,
            }
        }
    }

    #[derive(Serialize)]
    pub(super) struct ProposalPage {
        proposals: Vec<ProposalResponse>,
        total: i64,
        limit: i64,
        offset: i64,
    }

    #[derive(Serialize)]
    pub(super) struct ProposalDetail {
        proposal: ProposalResponse,
        timeline: Vec<EventResponse>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EventResponse {
        #[serde(rename = "type")]
        event_type: String,
        actor: String,
        timestamp: DateTime<Utc>,
        ledger: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        schedule_id: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        amount: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        token: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        recipient: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        details: Option<String>,
    }

    #[derive(sqlx::FromRow)]
    struct EventRow {
        topic: String,
        actor: String,
        occurred_at: DateTime<Utc>,
        ledger: i64,
        data: SqlJson<serde_json::Value>,
    }

    impl From<EventRow> for EventResponse {
        fn from(row: EventRow) -> Self {
            let data = row.data.0;
            Self {
                event_type: row.topic,
                actor: row.actor,
                timestamp: row.occurred_at,
                ledger: row.ledger,
                schedule_id: json_i64(&data, "schedule_id"),
                amount: json_string(&data, "amount"),
                token: json_string(&data, "token"),
                recipient: json_string(&data, "recipient"),
                details: json_string(&data, "details"),
            }
        }
    }

    #[derive(Debug, Default)]
    struct ProposalQuery {
        limit: i64,
        offset: i64,
        sort: String,
        order: String,
        status: Option<String>,
        category: Option<String>,
        owner: Option<String>,
        token: Option<String>,
        start_date: Option<DateTime<Utc>>,
        end_date: Option<DateTime<Utc>>,
        scope: RequestScope,
    }

    #[derive(Serialize)]
    pub(super) struct ApiError {
        error: ErrorBody,
    }

    #[derive(Serialize)]
    struct ErrorBody {
        code: &'static str,
        message: &'static str,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        details: Vec<ErrorDetail>,
    }

    #[derive(Debug, Serialize)]
    pub(super) struct ErrorDetail {
        pub(crate) field: String,
        pub(crate) message: String,
        pub(crate) code: &'static str,
    }

    pub(super) fn error_detail(
        field: &str,
        message: impl Into<String>,
        code: &'static str,
    ) -> ErrorDetail {
        ErrorDetail {
            field: field.to_owned(),
            message: message.into(),
            code,
        }
    }

    impl ApiError {
        pub(super) fn invalid(details: Vec<ErrorDetail>) -> Self {
            Self {
                error: ErrorBody {
                    code: "VALIDATION_ERROR",
                    message: "Invalid query parameters",
                    details,
                },
            }
        }

        /// An error with a fixed code and message and no per-field details.
        pub(super) fn new(code: &'static str, message: &'static str) -> Self {
            Self {
                error: ErrorBody {
                    code,
                    message,
                    details: Vec::new(),
                },
            }
        }

        fn parameter(message: &'static str) -> Self {
            Self {
                error: ErrorBody {
                    code: "INVALID_PARAMETER",
                    message,
                    details: Vec::new(),
                },
            }
        }

        fn not_found() -> Self {
            Self {
                error: ErrorBody {
                    code: "NOT_FOUND",
                    message: "Proposal not found",
                    details: Vec::new(),
                },
            }
        }
    }

    pub(super) async fn list(
        State(state): State<AppState>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<ProposalPage>, (StatusCode, Json<ApiError>)> {
        let query = parse_query(raw, &state.scope)
            .map_err(|details| (StatusCode::BAD_REQUEST, Json(ApiError::invalid(details))))?;

        let mut count =
            QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM proposals p WHERE TRUE");
        add_filters(&mut count, &query);
        let total: i64 = count
            .build_query_scalar()
            .fetch_one(&state.pool)
            .await
            .map_err(internal_error)?;

        let sort_column = match query.sort.as_str() {
            "deadline" => "p.deadline",
            "amount" => "p.amount::numeric",
            _ => "p.created_at",
        };
        let direction = if query.order == "asc" { "ASC" } else { "DESC" };
        let mut rows = QueryBuilder::<Postgres>::new(
            "SELECT p.proposal_id AS id, p.network, p.contract_id, p.kind, p.recipient AS to, \
             p.amount, p.token, p.description, p.approvals, p.threshold, p.quorum_weight, \
             p.approval_weight, p.total_weight, p.approver_addresses, p.status, p.deadline, \
             p.created_at, p.proposer, p.category, p.executed_at FROM proposals p WHERE TRUE",
        );
        add_filters(&mut rows, &query);
        rows.push(" ORDER BY ");
        rows.push(sort_column);
        rows.push(" ");
        rows.push(direction);
        rows.push(", p.network ASC, p.contract_id ASC, p.proposal_id DESC LIMIT ");
        rows.push_bind(query.limit);
        rows.push(" OFFSET ");
        rows.push_bind(query.offset);

        let proposals = rows
            .build_query_as::<ProposalRow>()
            .fetch_all(&state.pool)
            .await
            .map_err(internal_error)?
            .into_iter()
            .map(ProposalResponse::from)
            .collect();

        Ok(Json(ProposalPage {
            proposals,
            total,
            limit: query.limit,
            offset: query.offset,
        }))
    }

    pub(super) async fn get_detail(
        State(state): State<AppState>,
        axum::extract::Path(raw_id): axum::extract::Path<String>,
        axum::extract::Query(raw): axum::extract::Query<HashMap<String, String>>,
    ) -> Result<Json<ProposalDetail>, (StatusCode, Json<ApiError>)> {
        let id = raw_id
            .parse::<i64>()
            .ok()
            .filter(|id| *id >= 0)
            .ok_or_else(|| {
                (
                    StatusCode::BAD_REQUEST,
                    Json(ApiError::parameter(
                        "Proposal id must be a non-negative integer",
                    )),
                )
            })?;

        let mut details = Vec::new();
        for key in raw.keys() {
            if !DETAIL_PARAMS.contains(&key.as_str()) {
                details.push(detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }
        let scope = state.scope.resolve(&raw, &mut details);
        if !details.is_empty() {
            return Err((StatusCode::BAD_REQUEST, Json(ApiError::invalid(details))));
        }

        // A proposal id is only unique within one contract on one network. With
        // several in scope the first pair in a stable order wins, and the
        // response names it so the caller can narrow with contractId/network.
        let mut proposal_query = QueryBuilder::<Postgres>::new(
            "SELECT p.proposal_id AS id, p.network, p.contract_id, p.kind, p.recipient AS to, \
             p.amount, p.token, p.description, p.approvals, p.threshold, p.quorum_weight, \
             p.approval_weight, p.total_weight, p.approver_addresses, p.status, p.deadline, \
             p.created_at, p.proposer, p.category, p.executed_at FROM proposals p \
             WHERE p.proposal_id = ",
        );
        proposal_query.push_bind(id);
        push_scope(&mut proposal_query, "p.", &scope);
        proposal_query.push(" ORDER BY p.network ASC, p.contract_id ASC LIMIT 1");

        let proposal = proposal_query
            .build_query_as::<ProposalRow>()
            .fetch_optional(&state.pool)
            .await
            .map_err(internal_error)?
            .ok_or_else(|| (StatusCode::NOT_FOUND, Json(ApiError::not_found())))?;

        let events = sqlx::query_as::<_, EventRow>(
            "SELECT topic, actor, occurred_at, ledger, data FROM events \
             WHERE network = $1 AND contract_id = $2 AND proposal_id = $3 \
             ORDER BY ledger ASC, event_index ASC",
        )
        .bind(&proposal.network)
        .bind(&proposal.contract_id)
        .bind(id)
        .fetch_all(&state.pool)
        .await
        .map_err(internal_error)?
        .into_iter()
        .map(EventResponse::from)
        .collect();

        Ok(Json(ProposalDetail {
            proposal: ProposalResponse::from(proposal),
            timeline: events,
        }))
    }

    fn json_string(data: &serde_json::Value, key: &str) -> Option<String> {
        data.get(key).and_then(|value| match value {
            serde_json::Value::String(value) => Some(value.clone()),
            serde_json::Value::Number(value) => Some(value.to_string()),
            _ => None,
        })
    }

    fn json_i64(data: &serde_json::Value, key: &str) -> Option<i64> {
        data.get(key).and_then(|value| {
            value
                .as_i64()
                .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
        })
    }

    fn add_filters<'a>(builder: &mut QueryBuilder<'a, Postgres>, query: &'a ProposalQuery) {
        push_scope(builder, "p.", &query.scope);
        if let Some(status) = query.status.as_deref() {
            builder.push(" AND p.status = ").push_bind(status);
        }
        if let Some(category) = query.category.as_deref() {
            builder.push(" AND p.category = ").push_bind(category);
        }
        if let Some(owner) = query.owner.as_deref() {
            builder
                .push(" AND p.proposer ILIKE ")
                .push_bind(format!("%{owner}%"));
        }
        if let Some(token) = query.token.as_deref() {
            builder.push(" AND p.token = ").push_bind(token);
        }
        if let Some(start) = query.start_date {
            builder.push(" AND p.created_at >= ").push_bind(start);
        }
        if let Some(end) = query.end_date {
            builder.push(" AND p.created_at <= ").push_bind(end);
        }
    }

    fn parse_query(
        raw: HashMap<String, String>,
        config: &ScopeConfig,
    ) -> Result<ProposalQuery, Vec<ErrorDetail>> {
        let mut details = Vec::new();
        for key in raw.keys() {
            if !QUERY_PARAMS.contains(&key.as_str()) {
                details.push(detail(
                    key,
                    "is not a supported query parameter",
                    "UNKNOWN_PARAMETER",
                ));
            }
        }

        let limit = parse_integer(&raw, "limit", 20, 1, 100, &mut details);
        let offset = parse_integer(&raw, "offset", 0, 0, i64::MAX, &mut details);
        let sort = raw.get("sort").map(String::as_str).unwrap_or("createdAt");
        if !["deadline", "amount", "createdAt"].contains(&sort) {
            details.push(detail(
                "sort",
                "must be one of: deadline, amount, createdAt",
                "INVALID_SORT",
            ));
        }
        let order = raw.get("order").map(String::as_str).unwrap_or("desc");
        if !["asc", "desc"].contains(&order) {
            details.push(detail("order", "must be asc or desc", "INVALID_ORDER"));
        }

        let status = nonempty(&raw, "status");
        if let Some(value) = status.as_deref().filter(|value| *value != "all")
            && !STATUSES.contains(&value)
        {
            details.push(detail(
                "status",
                "is not a supported proposal status",
                "INVALID_STATUS",
            ));
        }
        let status = status.filter(|value| value != "all");

        let category = nonempty(&raw, "category");
        if let Some(value) = category.as_deref().filter(|value| *value != "all")
            && !CATEGORIES.contains(&value)
        {
            details.push(detail(
                "category",
                "is not a supported proposal category",
                "INVALID_CATEGORY",
            ));
        }
        let category = category.filter(|value| value != "all");

        let start_date = parse_date(&raw, "startDate", false, &mut details);
        let end_date = parse_date(&raw, "endDate", true, &mut details);
        if matches!((start_date, end_date), (Some(start), Some(end)) if start > end) {
            details.push(detail(
                "startDate",
                "must be before or equal to endDate",
                "INVALID_DATE_RANGE",
            ));
        }

        let scope = config.resolve(&raw, &mut details);

        if !details.is_empty() {
            return Err(details);
        }
        Ok(ProposalQuery {
            limit,
            offset,
            sort: sort.to_owned(),
            order: order.to_owned(),
            status,
            category,
            owner: nonempty(&raw, "owner"),
            token: nonempty(&raw, "token"),
            start_date,
            end_date,
            scope,
        })
    }

    pub(super) fn parse_integer(
        raw: &HashMap<String, String>,
        field: &'static str,
        default: i64,
        min: i64,
        max: i64,
        details: &mut Vec<ErrorDetail>,
    ) -> i64 {
        let Some(value) = raw.get(field) else {
            return default;
        };
        match value.parse::<i64>() {
            Ok(parsed) if (min..=max).contains(&parsed) => parsed,
            _ => {
                let (message, code) = match field {
                    "limit" => ("must be an integer between 1 and 100", "INVALID_LIMIT"),
                    "periodDays" => (
                        "must be an integer between 1 and 3650",
                        "INVALID_PERIOD_DAYS",
                    ),
                    _ => ("must be a non-negative integer", "INVALID_OFFSET"),
                };
                details.push(detail(field, message, code));
                default
            }
        }
    }

    pub(super) fn parse_date(
        raw: &HashMap<String, String>,
        field: &'static str,
        end_of_day: bool,
        details: &mut Vec<ErrorDetail>,
    ) -> Option<DateTime<Utc>> {
        let value = nonempty(raw, field)?;
        if let Ok(date_time) = DateTime::parse_from_rfc3339(&value) {
            return Some(date_time.with_timezone(&Utc));
        }
        if let Ok(date) = NaiveDate::parse_from_str(&value, "%Y-%m-%d") {
            let time = if end_of_day {
                NaiveTime::from_hms_nano_opt(23, 59, 59, 999_999_999).unwrap()
            } else {
                NaiveTime::MIN
            };
            return Some(date.and_time(time).and_utc());
        }
        details.push(detail(
            field,
            "must be a valid ISO 8601 date or date-time",
            "INVALID_DATE",
        ));
        None
    }

    pub(super) fn nonempty(raw: &HashMap<String, String>, field: &str) -> Option<String> {
        raw.get(field)
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    }

    pub(super) fn detail(
        field: impl Into<String>,
        message: &str,
        code: &'static str,
    ) -> ErrorDetail {
        ErrorDetail {
            field: field.into(),
            message: message.to_owned(),
            code,
        }
    }

    pub(super) fn internal_error(error: sqlx::Error) -> (StatusCode, Json<ApiError>) {
        tracing::error!(%error, "failed to query indexed proposals");
        metrics::record_error("database");
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiError {
                error: ErrorBody {
                    code: "INTERNAL_ERROR",
                    message: "Failed to query indexed proposals",
                    details: Vec::new(),
                },
            }),
        )
    }

    #[cfg(test)]
    mod tests {
        use super::{ScopeConfig, parse_query};
        use std::collections::HashMap;

        fn scope() -> ScopeConfig {
            ScopeConfig::new(
                vec!["CONTRACT_A".into(), "CONTRACT_B".into()],
                vec!["testnet".into(), "pubnet".into()],
            )
        }

        #[test]
        fn applies_defaults_and_accepts_filters() {
            let query = parse_query(
                HashMap::from([
                    ("status".to_owned(), "executed".to_owned()),
                    ("category".to_owned(), "Payroll".to_owned()),
                    ("owner".to_owned(), "GABC".to_owned()),
                    ("sort".to_owned(), "amount".to_owned()),
                ]),
                &scope(),
            )
            .unwrap();

            assert_eq!(query.limit, 20);
            assert_eq!(query.offset, 0);
            assert_eq!(query.status.as_deref(), Some("executed"));
            assert_eq!(query.category.as_deref(), Some("Payroll"));
            assert_eq!(query.sort, "amount");
            assert_eq!(
                query.scope.contract_ids.len(),
                2,
                "defaults to every contract"
            );
            assert_eq!(query.scope.networks.len(), 2, "defaults to every network");
        }

        #[test]
        fn rejects_invalid_filters_and_sort_values() {
            let error = parse_query(
                HashMap::from([
                    ("limit".to_owned(), "101".to_owned()),
                    ("status".to_owned(), "active".to_owned()),
                    ("sort".to_owned(), "arbitrary_sql".to_owned()),
                ]),
                &scope(),
            )
            .unwrap_err();

            assert_eq!(error.len(), 3);
        }

        #[test]
        fn date_only_end_date_includes_the_entire_day() {
            let query = parse_query(
                HashMap::from([("endDate".to_owned(), "2026-09-26".to_owned())]),
                &scope(),
            )
            .unwrap();

            assert_eq!(
                query.end_date.unwrap().format("%H:%M:%S").to_string(),
                "23:59:59"
            );
        }

        #[test]
        fn narrows_to_one_contract_and_network_when_asked() {
            let query = parse_query(
                HashMap::from([
                    ("contractId".to_owned(), "CONTRACT_B".to_owned()),
                    ("network".to_owned(), "pubnet".to_owned()),
                ]),
                &scope(),
            )
            .unwrap();

            assert_eq!(query.scope.contract_ids, vec!["CONTRACT_B".to_owned()]);
            assert_eq!(query.scope.networks, vec!["pubnet".to_owned()]);
        }

        #[test]
        fn rejects_a_contract_this_deployment_does_not_serve() {
            let error = parse_query(
                HashMap::from([("contractId".to_owned(), "CONTRACT_Z".to_owned())]),
                &scope(),
            )
            .unwrap_err();

            assert_eq!(error.len(), 1);
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let config = Config::from_env()?;
    let graphql_config = graphql::GraphqlConfig::from_env()?;
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&config.database_url)
        .await
        .context("failed to connect to the analytics datastore")?;

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .context("failed to apply analytics datastore migrations")?;

    let reports = Arc::new(ReportConfig::from_env()?);
    let transport = reports.transport_from_env()?;
    let scheduler = schedule::spawn(
        pool.clone(),
        config.scope.pairs(),
        Arc::clone(&reports),
        transport.clone(),
    );
    if scheduler.is_none() {
        tracing::info!("no REPORT_SCHEDULE configured; scheduled treasury reports are off");
    }

    // Owner digest emails share the report transport and run on their own cron.
    let digests = Arc::new(digest::DigestConfig::from_env()?);
    let digest_scheduler = digest::spawn(pool.clone(), Arc::clone(&digests), transport.clone());
    if digest_scheduler.is_none() {
        tracing::info!("no OWNER_DIGEST_SCHEDULE configured; owner digest emails are off");
    }

    let limits = Arc::new(Limits::new(&config.limits));

    // The engine always runs: it evaluates the rules from `ALERT_RULES` plus
    // the active ones managed through `/alert-rules`. With no rules at all it
    // only advances its cursors and clears the response cache.
    let alert_config = alerts::AlertConfig::from_env()?;
    let alert_engine = Arc::new(AlertEngine::new(
        alert_config.rules.clone(),
        alert_config.settings.clone(),
    ));
    alert_engine.replace_managed(
        alert_rules::load_active(&pool)
            .await
            .context("failed to load the managed alert rules")?,
    );
    if alert_engine.rules().is_empty() {
        tracing::info!("no alert rules configured or managed; alerting is idle");
    }
    let alert_channels = alert_config.build_channels(transport.clone())?;
    let watcher = alerts::spawn(
        alerts::Watcher {
            pool: pool.clone(),
            pairs: config.scope.pairs(),
            limits: Arc::clone(&limits),
            alerts: Some(alerts::AlertRuntime {
                engine: Arc::clone(&alert_engine),
                channels: alert_channels,
                backfill: alert_config.backfill,
            }),
        },
        alert_config.poll_interval,
    );

    let address: SocketAddr = format!("{}:{}", config.listen_host, config.listen_port)
        .parse()
        .context("LISTEN_HOST and LISTEN_PORT did not form a valid socket address")?;
    let listener = TcpListener::bind(address)
        .await
        .with_context(|| format!("failed to listen on {address}"))?;

    tracing::info!(
        %address,
        contracts = config.scope.contract_ids.len(),
        networks = config.scope.networks.len(),
        rate_limit = config.limits.rate_limit_requests,
        cache_ttl_secs = config.limits.cache_ttl.as_secs(),
        alert_rules = alert_engine.rules().len(),
        "analytics API listening"
    );
    let state = AppState::with_scope(pool, config.scope.clone(), reports, transport)
        .with_limits(limits)
        .with_alerts(Some(alert_engine))
        .with_admin_token(
            env::var("ADMIN_TOKEN")
                .ok()
                .map(|token| token.trim().to_owned())
                .filter(|token| !token.is_empty())
                .map(Arc::from),
        )
        .with_benchmark_min_peers(benchmarks::min_peers_from_env()?)
        .with_graphql(graphql_config);
    axum::serve(
        listener,
        app(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;

    watcher.abort();
    if let Some(scheduler) = scheduler {
        scheduler.abort();
    }
    if let Some(digest_scheduler) = digest_scheduler {
        digest_scheduler.abort();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use sqlx::postgres::PgPoolOptions;
    use std::sync::Arc;
    use tower::ServiceExt;

    use super::{AppState, ReportConfig, ScopeConfig, app};

    /// The handlers under test reject their input before touching the database,
    /// so a lazy pool that never connects is enough.
    fn state() -> AppState {
        AppState::with_scope(
            PgPoolOptions::new()
                .connect_lazy("postgres://accord:accord@localhost/accord_analytics")
                .unwrap(),
            ScopeConfig::new(
                vec!["test-contract".to_owned(), "other-contract".to_owned()],
                vec!["testnet".to_owned()],
            ),
            Arc::new(ReportConfig::disabled()),
            None,
        )
    }

    async fn error_body(response: axum::response::Response) -> serde_json::Value {
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn root_returns_service_status() {
        let response = app(state())
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), axum::http::StatusCode::OK);
    }

    #[tokio::test]
    async fn proposals_reject_invalid_pagination_with_json_error() {
        let response = app(state())
            .oneshot(
                Request::builder()
                    .uri("/proposals?limit=101")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let error = error_body(response).await;
        assert_eq!(error["error"]["code"], "VALIDATION_ERROR");
        assert_eq!(error["error"]["details"][0]["field"], "limit");
    }

    #[tokio::test]
    async fn proposal_detail_rejects_malformed_ids() {
        let response = app(state())
            .oneshot(
                Request::builder()
                    .uri("/proposals/not-a-number")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let error = error_body(response).await;
        assert_eq!(error["error"]["code"], "INVALID_PARAMETER");
    }

    async fn get(state: AppState, uri: &str) -> axum::http::Response<Body> {
        app(state)
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    fn unreachable_state() -> AppState {
        let pool = PgPoolOptions::new()
            .acquire_timeout(std::time::Duration::from_millis(200))
            .connect_lazy("postgres://accord:accord@127.0.0.1:1/accord_analytics")
            .unwrap();
        AppState::new(pool, "test-contract".to_owned())
    }

    #[tokio::test]
    async fn livez_is_ok_without_a_database() {
        let response = get(unreachable_state(), "/livez").await;

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "ok");
    }

    #[tokio::test]
    async fn readyz_reports_unavailable_when_the_database_is_down() {
        let response = get(unreachable_state(), "/readyz").await;

        assert_eq!(
            response.status(),
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "unavailable");
        assert_eq!(json["checks"]["database"], "unavailable");
    }

    #[tokio::test]
    async fn status_reports_an_outage_when_the_database_is_down() {
        let response = get(unreachable_state(), "/status").await;

        assert_eq!(
            response.status(),
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["service"], "analytics-api");
        assert_eq!(json["status"], "outage");
        assert_eq!(json["checks"]["database"]["ok"], false);
        assert_eq!(json["checks"]["ingestion"]["ok"], false);
        assert!(json["updatedAt"].as_str().unwrap().contains('T'));
    }

    #[tokio::test]
    async fn metrics_expose_request_counters_and_latency_histograms() {
        let state = unreachable_state();
        get(state.clone(), "/livez").await;
        get(state.clone(), "/no-such-route").await;

        let response = get(state, "/metrics").await;

        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(
            response.headers()["content-type"],
            "text/plain; version=0.0.4; charset=utf-8"
        );
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains(
            "accord_api_http_requests_total{method=\"GET\",route=\"/livez\",status=\"200\"}"
        ));
        assert!(text.contains(
            "accord_api_http_requests_total{method=\"GET\",route=\"unmatched\",status=\"404\"}"
        ));
        assert!(text.contains(
            "accord_api_http_request_duration_seconds_bucket{method=\"GET\",route=\"/livez\",le=\"+Inf\"}"
        ));
        assert!(text.contains("accord_api_db_pool_connections{state=\"idle\"}"));
        assert!(
            !text.contains("accord_api_indexed_ledger"),
            "no checkpoint row, no gauge"
        );
    }
}
