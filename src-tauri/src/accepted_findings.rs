//! Warnings a manager has decided to accept for one schedule, with the reason.
//! An entry names the exact finding. When the people, hours or dates behind a
//! warning change, its identity changes too, so the warning comes back as open.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    metadata::{MetadataClock, clock_timestamp},
    schedule_assignments::Assignment,
    schedules::{read_schedule, require_draft},
    text::normalize_optional_notes,
    validation::{Severity, VALIDATION_OUTPUT_LIMIT, ValidationCode, open_shift_finding},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use std::collections::BTreeSet;

#[derive(Serialize, FromRow)]
pub struct AcceptedFinding {
    finding_id: String,
    code: String,
    note: Option<String>,
    accepted_at: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct List {
    schedule_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Named {
    id: String,
    code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    schedule_id: String,
    findings: Vec<Named>,
    note: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Remove {
    schedule_id: String,
    finding_ids: Vec<String>,
}

fn invalid() -> AppError {
    AppError::new(
        ErrorCode::InvalidAcknowledgement,
        "Check the schedule again, then accept its warnings.",
    )
}

/// A finding's identity is a version and a SHA-256 digest.
fn check_ids<'a>(ids: impl ExactSizeIterator<Item = &'a String>) -> AppResult<()> {
    let count = ids.len();
    let mut seen = BTreeSet::new();
    if (1..=VALIDATION_OUTPUT_LIMIT).contains(&count)
        && ids.into_iter().all(|id| {
            id.strip_prefix("v1:").is_some_and(|digest| {
                digest.len() == 64
                    && digest
                        .bytes()
                        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            }) && seen.insert(id)
        })
    {
        return Ok(());
    }
    Err(invalid())
}

pub async fn list(pool: &SqlitePool, request: List) -> AppResult<Vec<AcceptedFinding>> {
    let mut tx = pool.begin().await?;
    let schedule = read_schedule(&mut tx, &request.schedule_id).await?;
    Ok(sqlx::query_as(
        "SELECT finding_id,code,note,accepted_at FROM accepted_findings
         WHERE schedule_id=? ORDER BY accepted_at,finding_id",
    )
    .bind(&schedule.id)
    .fetch_all(&mut *tx)
    .await?)
}

/// Accepting an already accepted warning replaces its note.
pub async fn save(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: Save,
) -> AppResult<Vec<AcceptedFinding>> {
    check_ids(request.findings.iter().map(|f| &f.id))?;
    // Errors are never acceptable; finalizing refuses them whatever is stored.
    if request.findings.iter().any(|f| {
        ValidationCode::named(&f.code).is_none_or(|code| code.severity() != Severity::Warning)
    }) {
        return Err(invalid());
    }
    let note = normalize_optional_notes(request.note)?;
    let (_guard, mut tx) = crate::schedule_write::SCHEDULE_WRITES.begin(pool).await?;
    let schedule = read_schedule(&mut tx, &request.schedule_id).await?;
    require_draft(&schedule)?;
    let accepted_at = clock_timestamp(clock)?;
    let mut saved = Vec::with_capacity(request.findings.len());
    for Named { id, code } in request.findings {
        sqlx::query(
            "INSERT INTO accepted_findings (schedule_id,finding_id,code,note,accepted_at)
             VALUES (?,?,?,?,?) ON CONFLICT(schedule_id,finding_id)
             DO UPDATE SET note=excluded.note,accepted_at=excluded.accepted_at",
        )
        .bind(&schedule.id)
        .bind(&id)
        .bind(&code)
        .bind(&note)
        .bind(&accepted_at)
        .execute(&mut *tx)
        .await?;
        saved.push(AcceptedFinding {
            finding_id: id,
            code,
            note: note.clone(),
            accepted_at: accepted_at.clone(),
        });
    }
    tx.commit().await?;
    Ok(saved)
}

pub async fn remove(pool: &SqlitePool, request: Remove) -> AppResult<()> {
    check_ids(request.finding_ids.iter())?;
    let (_guard, mut tx) = crate::schedule_write::SCHEDULE_WRITES.begin(pool).await?;
    let schedule = read_schedule(&mut tx, &request.schedule_id).await?;
    require_draft(&schedule)?;
    let ids = crate::schedule_sources::json_ids(request.finding_ids.iter().map(String::as_str))?;
    sqlx::query(
        "DELETE FROM accepted_findings
         WHERE schedule_id=? AND finding_id IN (SELECT value FROM json_each(?))",
    )
    .bind(&schedule.id)
    .bind(ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Forgets that this shift was left open on purpose, now that it has someone. If
/// it opens again, its warning does too.
pub(crate) async fn filled(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    shift: &Assignment,
) -> AppResult<()> {
    sqlx::query("DELETE FROM accepted_findings WHERE schedule_id=? AND finding_id=?")
        .bind(&shift.schedule_id)
        .bind(open_shift_finding(shift)?)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// What a final schedule keeps: the notes on the warnings it was finalized with.
/// Entries for warnings that changed since are dropped.
pub(crate) async fn keep_only(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    schedule_id: &str,
    finding_ids: &[String],
) -> AppResult<()> {
    let ids = crate::schedule_sources::json_ids(finding_ids.iter().map(String::as_str))?;
    sqlx::query(
        "DELETE FROM accepted_findings
         WHERE schedule_id=? AND finding_id NOT IN (SELECT value FROM json_each(?))",
    )
    .bind(schedule_id)
    .bind(ids)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
