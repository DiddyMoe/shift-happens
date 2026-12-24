use crate::{
    employees::{IdRequest, RevisionRequest, require_not_archived},
    error::{AppError, AppResult, CommandResult, ErrorCode, mutation_result},
    generation_snapshot::GenerationSettingsSnapshot,
    local_values::{LocalDate, LocalDateTime, LocalInterval},
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, parse_metadata_instant,
        validate_revision, verify_metadata,
    },
    schedule_write::SCHEDULE_WRITES,
    settings::{self, SettingValue},
    text::{
        canonical_notes, normalize_optional_notes, normalize_required_text, trimmed_required_text,
    },
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum ScheduleStatus {
    Draft,
    Final,
}
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Schedule {
    pub id: String,
    pub name: String,
    pub start_date: String,
    pub end_date: String,
    pub status: ScheduleStatus,
    pub notes: Option<String>,
    // Keep the validated generation inputs in storage. The desktop views
    // only need the schedule metadata, including on each assignment edit.
    #[serde(skip_serializing)]
    pub generation_settings_snapshot: String,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
    pub revision: i64,
    /// Set by finalization and kept after reopening, and read as set for any plan
    /// older than this database's migration 9. Once-final plans are records.
    pub finalized_once: bool,
    pub published_on: Option<String>,
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleFilter {
    #[default]
    NonArchived,
    Draft,
    Final,
    AllFinals,
    Archived,
    Current,
    All,
}
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListSchedulesRequest {
    #[serde(default)]
    pub filter: ScheduleFilter,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateScheduleRequest {
    pub id: String,
    pub expected_revision: i64,
    pub name: String,
    pub notes: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReopenScheduleRequest {
    pub id: String,
    pub expected_revision: i64,
    pub confirmed: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetCurrentScheduleRequest {
    pub schedule_id: String,
    pub expected_setting_revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClearCurrentScheduleRequest {
    pub expected_setting_revision: i64,
}
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CurrentSchedule {
    None {
        setting_revision: i64,
    },
    Current {
        setting_revision: i64,
        schedule: Box<Schedule>,
    },
    StaleSetting {
        setting_revision: i64,
        schedule_id: String,
    },
}
fn corrupt() -> AppError {
    AppError::new(
        ErrorCode::ConfigurationInvalid,
        "The stored schedule is invalid; it has not been changed.",
    )
}
pub fn verify_schedule(row: &Schedule) -> AppResult<()> {
    if let Some(date) = &row.published_on {
        LocalDate::parse(date)?;
    }
    let start = LocalDate::parse(&row.start_date)?;
    let end = LocalDate::parse(&row.end_date)?;
    if trimmed_required_text(&row.id)? != row.id
        || trimmed_required_text(&row.name)? != row.name
        || !canonical_notes(row.notes.as_deref())?
        || start > end
    {
        return Err(corrupt());
    }
    let snapshot = GenerationSettingsSnapshot::parse(&row.generation_settings_snapshot)
        .map_err(|_| corrupt())?;
    if snapshot.selected_coverage_by_date.len() as i64 != end.days_since(start) + 1
        || snapshot
            .selected_coverage_by_date
            .keys()
            .any(|date| date < &row.start_date || date > &row.end_date)
    {
        return Err(corrupt());
    }
    verify_metadata(
        &row.created_at,
        &row.updated_at,
        &row.archived_at,
        row.revision,
    )
}
pub fn require_draft(row: &Schedule) -> AppResult<()> {
    require_not_archived(&row.archived_at)?;
    if row.status != ScheduleStatus::Draft {
        return Err(AppError::new(
            ErrorCode::ScheduleReadOnly,
            "Reopen this final schedule before editing it.",
        ));
    }
    Ok(())
}
/// Migration 9 began recording finalization. A schedule created before this
/// database applied it may have been finalized and reopened without any record,
/// so it reads as once-final: kept as a record, never deleted.
macro_rules! finalized_once_sql {
    () => {
        concat!(
            "(schedules.finalized_once = 1 OR coalesce(julianday(schedules.created_at) < (SELECT ",
            "julianday(installed_on) FROM _sqlx_migrations WHERE version = 9), 1))"
        )
    };
}

// Historical rosters keep labels without a live employee foreign key. A
// reassignment can remove the last live link while either roster still exists.
pub(crate) async fn retains_employee(
    tx: &mut Transaction<'_, Sqlite>,
    employee_id: &str,
) -> AppResult<bool> {
    Ok(sqlx::query_scalar(concat!(
        "SELECT EXISTS(
            SELECT 1 FROM schedule_assignments a JOIN schedules ON schedules.id=a.schedule_id
            WHERE a.assigned_employee_id=?1 AND (schedules.status<>'draft' OR ",
        finalized_once_sql!(),
        ")
            UNION ALL SELECT 1 FROM reopened_roster WHERE employee_id=?1
            UNION ALL SELECT 1 FROM published_slots WHERE employee_id=?1
        )"
    ))
    .bind(employee_id)
    .fetch_one(&mut **tx)
    .await?)
}

/// `SELECT … FROM schedules` followed by `$tail`, as one static statement.
macro_rules! select_schedules {
    ($tail:literal) => {
        concat!(
            "SELECT id, name, start_date, end_date, status, notes, ",
            "generation_settings_snapshot, created_at, updated_at, archived_at, revision, ",
            finalized_once_sql!(),
            " AS finalized_once, CASE WHEN status='final' THEN ",
            "(SELECT published_on FROM roster_publication WHERE schedule_id=schedules.id) ",
            "END AS published_on FROM schedules ",
            $tail
        )
    };
}

pub async fn read_schedule(tx: &mut Transaction<'_, Sqlite>, id: &str) -> AppResult<Schedule> {
    trimmed_required_text(id)?;
    let row = sqlx::query_as::<_, Schedule>(select_schedules!("WHERE id=?"))
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "The schedule could not be found."))?;
    verify_schedule(&row).map_err(|_| corrupt())?;
    Ok(row)
}
/// Load each selected schedule once. The history reports check the original
/// selection order, including duplicate selections and stale revisions.
pub(crate) async fn read_history_schedules(
    tx: &mut Transaction<'_, Sqlite>,
    selections: &[RevisionRequest],
) -> AppResult<std::collections::BTreeMap<String, Schedule>> {
    for selection in selections {
        trimmed_required_text(&selection.id)?;
    }
    let ids = crate::schedule_sources::json_ids(selections.iter().map(|s| s.id.as_str()))?;
    let rows = sqlx::query_as::<_, Schedule>(select_schedules!(
        "WHERE id IN (SELECT value FROM json_each(?))"
    ))
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?;
    let mut by_id = std::collections::BTreeMap::new();
    for row in rows {
        verify_schedule(&row).map_err(|_| corrupt())?;
        by_id.insert(row.id.clone(), row);
    }
    Ok(by_id)
}
pub async fn get_schedule(pool: &SqlitePool, request: IdRequest) -> AppResult<Schedule> {
    let mut tx = pool.begin().await?;
    let row = read_schedule(&mut tx, &request.id).await?;
    tx.rollback().await?;
    Ok(row)
}
async fn current_setting(tx: &mut Transaction<'_, Sqlite>) -> AppResult<(Option<String>, i64)> {
    let setting = settings::read_in_transaction(tx)
        .await?
        .into_iter()
        .find(|s| s.key == "current_schedule_id")
        .ok_or_else(corrupt)?;
    let id = match setting.value {
        None => None,
        Some(SettingValue::ScheduleId(id)) => Some(id),
        _ => return Err(corrupt()),
    };
    Ok((id, setting.revision))
}
pub async fn read_current(tx: &mut Transaction<'_, Sqlite>) -> AppResult<CurrentSchedule> {
    let (id, setting_revision) = current_setting(tx).await?;
    let Some(schedule_id) = id else {
        return Ok(CurrentSchedule::None { setting_revision });
    };
    let row = sqlx::query_as::<_, Schedule>(select_schedules!("WHERE id=?"))
        .bind(&schedule_id)
        .fetch_optional(&mut **tx)
        .await?;
    match row {
        Some(schedule) if schedule.archived_at.is_none() => {
            verify_schedule(&schedule).map_err(|_| corrupt())?;
            Ok(CurrentSchedule::Current {
                setting_revision,
                schedule: Box::new(schedule),
            })
        }
        _ => Ok(CurrentSchedule::StaleSetting {
            setting_revision,
            schedule_id,
        }),
    }
}
pub async fn get_current(pool: &SqlitePool) -> AppResult<CurrentSchedule> {
    let mut tx = pool.begin().await?;
    let current = read_current(&mut tx).await?;
    tx.rollback().await?;
    Ok(current)
}
pub async fn list_schedules(
    pool: &SqlitePool,
    request: ListSchedulesRequest,
) -> AppResult<Vec<Schedule>> {
    let mut tx = pool.begin().await?;
    let rows = list_in_transaction(&mut tx, request.filter).await?;
    tx.rollback().await?;
    Ok(rows)
}

async fn list_in_transaction(
    tx: &mut Transaction<'_, Sqlite>,
    filter: ScheduleFilter,
) -> AppResult<Vec<Schedule>> {
    // Direct predicates let SQLite use schedules_visibility_order or the primary key.
    let sql = match filter {
        ScheduleFilter::NonArchived => select_schedules!("WHERE archived_at IS NULL"),
        ScheduleFilter::Draft => select_schedules!("WHERE archived_at IS NULL AND status='draft'"),
        ScheduleFilter::Final => select_schedules!("WHERE archived_at IS NULL AND status='final'"),
        ScheduleFilter::AllFinals => select_schedules!("WHERE status='final'"),
        ScheduleFilter::Archived => select_schedules!("WHERE archived_at IS NOT NULL"),
        ScheduleFilter::Current => select_schedules!("WHERE archived_at IS NULL AND id=?"),
        ScheduleFilter::All => select_schedules!(""),
    };
    let mut query = sqlx::query_as::<_, Schedule>(sql);
    if matches!(filter, ScheduleFilter::Current) {
        query = query.bind(current_setting(tx).await?.0);
    }
    // No SQL order: the sort below is total (ties end at the unique id), and every
    // row is verified whatever its position, with the same error for any row.
    let rows = query.fetch_all(&mut **tx).await?;
    // Parse once, before sorting. Older RFC3339 precisions do not sort as text.
    let mut keyed = Vec::with_capacity(rows.len());
    for row in rows {
        verify_schedule(&row).map_err(|_| corrupt())?;
        keyed.push((parse_metadata_instant(&row.updated_at)?, row));
    }
    keyed.sort_by(|a, b| {
        b.1.end_date
            .cmp(&a.1.end_date)
            .then_with(|| b.1.start_date.cmp(&a.1.start_date))
            .then_with(|| b.0.cmp(&a.0))
            .then_with(|| a.1.id.cmp(&b.1.id))
    });
    Ok(keyed.into_iter().map(|(_, row)| row).collect())
}

#[derive(Clone, Serialize)]
pub struct ScheduleSummary {
    pub schedule: Schedule,
    pub open_shift_count: i64,
}
#[derive(Serialize)]
pub struct ScheduleDashboard {
    /// Only needed by the workspace when the active picker is empty.
    pub archived_count: Option<i64>,
    pub current: CurrentSchedule,
    pub shown: Option<ScheduleSummary>,
    pub recent: Vec<ScheduleSummary>,
    pub older: Vec<Schedule>,
    pub employee_minutes: Option<std::collections::BTreeMap<String, i64>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShiftCountsRequest {
    pub schedule_ids: Vec<String>,
}
#[derive(Serialize)]
pub struct ShiftCount {
    pub schedule_id: String,
    pub open: i64,
    pub total: i64,
}
/// For pages that show only the counts. A schedule that no longer exists is left out.
pub async fn shift_counts(
    pool: &SqlitePool,
    request: ShiftCountsRequest,
) -> AppResult<Vec<ShiftCount>> {
    let mut tx = pool.begin().await?;
    let counts = count_shifts(&mut tx, request.schedule_ids.iter().map(String::as_str)).await?;
    tx.rollback().await?;
    Ok(counts)
}
/// Count all slots minus filled slots. The slot index and the partial
/// schedule_assigned_staff index cover both counts without reading snapshots.
async fn count_shifts(
    tx: &mut Transaction<'_, Sqlite>,
    ids: impl Iterator<Item = &str>,
) -> AppResult<Vec<ShiftCount>> {
    let rows = sqlx::query_as::<_, (String, i64, i64)>(
        "SELECT schedules.id,
            (SELECT count(*) FROM schedule_assignments AS filled
             WHERE filled.schedule_id=schedules.id AND filled.open_shift=0),
            (SELECT count(*) FROM schedule_assignments AS slots
             WHERE slots.schedule_id=schedules.id)
         FROM schedules WHERE schedules.id IN (SELECT value FROM json_each(?))",
    )
    .bind(crate::schedule_sources::json_ids(ids)?)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(schedule_id, filled, total)| ShiftCount {
            schedule_id,
            open: total - filled,
            total,
        })
        .collect())
}
fn summary(counts: &[ShiftCount], schedule: Schedule) -> ScheduleSummary {
    let open_shift_count = counts
        .iter()
        .find(|count| count.schedule_id == schedule.id)
        .map_or(0, |count| count.open);
    ScheduleSummary {
        schedule,
        open_shift_count,
    }
}
/// A single read-only view; fallback never repairs the explicit current setting.
pub async fn dashboard(
    pool: &SqlitePool,
    include_older: bool,
    include_employee_minutes: bool,
) -> AppResult<ScheduleDashboard> {
    let mut tx = pool.begin().await?;
    let (selected, setting_revision) = current_setting(&mut tx).await?;
    let mut rows = list_in_transaction(&mut tx, ScheduleFilter::NonArchived).await?;
    let archived_count = if include_older && rows.is_empty() {
        Some(
            sqlx::query_scalar("SELECT count(*) FROM schedules WHERE archived_at IS NOT NULL")
                .fetch_one(&mut *tx)
                .await?,
        )
    } else {
        None
    };
    // The picker has already loaded and verified every active schedule in
    // this transaction. Resolve the pointer before trimming the recent list.
    let current = match selected {
        None => CurrentSchedule::None { setting_revision },
        Some(schedule_id) => match rows.iter().find(|row| row.id == schedule_id) {
            Some(row) => CurrentSchedule::Current {
                setting_revision,
                schedule: Box::new(row.clone()),
            },
            None => CurrentSchedule::StaleSetting {
                setting_revision,
                schedule_id,
            },
        },
    };
    // The workspace picker needs the remaining schedules in the same read
    // view. Employee details only need the dashboard summaries.
    let older = if include_older && rows.len() > 5 {
        rows.split_off(5)
    } else {
        rows.truncate(5);
        Vec::new()
    };
    let current_schedule = match &current {
        CurrentSchedule::Current { schedule, .. } => Some(schedule.as_ref()),
        _ => None,
    };
    let counted = rows.iter().chain(current_schedule);
    let counts = count_shifts(&mut tx, counted.map(|schedule| schedule.id.as_str())).await?;
    let shown = current_schedule.map(|schedule| summary(&counts, schedule.clone()));
    let recent: Vec<_> = rows
        .into_iter()
        .map(|schedule| summary(&counts, schedule))
        .collect();
    let shown = shown.or_else(|| recent.first().cloned());
    // The employee list needs totals for the same revision as the heading,
    // without transferring every slot, snapshot and note to the webview.
    let employee_minutes = if include_employee_minutes && let Some(plan) = &shown {
        let rows = sqlx::query_as::<_, (String, String, String, i64)>(
            "SELECT assigned_employee_id, actual_start_datetime, actual_end_datetime,
             shift_paid_minutes_snapshot FROM schedule_assignments WHERE schedule_id=?
             AND open_shift=0 AND assigned_employee_id IS NOT NULL",
        )
        .bind(&plan.schedule.id)
        .fetch_all(&mut *tx)
        .await?;
        // Time an employee's shifts share, as in a double shift, is paid
        // once. A row without readable times keeps its own paid minutes.
        let mut totals = std::collections::BTreeMap::<String, i64>::new();
        let mut shifts = std::collections::BTreeMap::<String, Vec<(LocalInterval, i64)>>::new();
        for (id, start, end, paid) in rows {
            let interval = LocalDateTime::parse(&start)
                .and_then(|s| LocalInterval::new(s, LocalDateTime::parse(&end)?));
            match interval {
                Ok(interval) => shifts.entry(id).or_default().push((interval, paid)),
                Err(_) => *totals.entry(id).or_default() += paid,
            }
        }
        for (id, list) in shifts {
            *totals.entry(id).or_default() +=
                crate::shift_time::paid_once(&list).iter().sum::<i64>();
        }
        Some(totals)
    } else {
        None
    };
    tx.rollback().await?;
    Ok(ScheduleDashboard {
        archived_count,
        current,
        shown,
        recent,
        older,
        employee_minutes,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinalizeScheduleRequest {
    pub schedule_id: String,
    pub expected_revision: i64,
    #[serde(deserialize_with = "required_acknowledgement")]
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
fn required_acknowledgement<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<String>>, D::Error> {
    Option::<Vec<String>>::deserialize(deserializer)
}
#[derive(Serialize)]
pub struct FinalizationOutcome {
    pub schedule: Schedule,
    /// None only for an exact-revision already-final no_change response.
    pub validation: Option<crate::validation::ValidationResult>,
    pub open_shift_count: i64,
}
/// The only finalization owner. Validation and authorization share this write view.
pub async fn finalize_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: FinalizeScheduleRequest,
) -> CommandResult<FinalizationOutcome> {
    async fn finalize(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: FinalizeScheduleRequest,
    ) -> AppResult<CommandResult<FinalizationOutcome>> {
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_schedule(&mut tx, &request.schedule_id).await?;
        require_not_archived(&schedule.archived_at)?;
        check_revision(&schedule.id, schedule.revision, request.expected_revision)?;
        let ids = crate::schedule_editor::acknowledgement(
            request.acknowledged_warning_ids,
            crate::validation::VALIDATION_OUTPUT_LIMIT,
        )?;
        let open_shift_count = count_shifts(&mut tx, std::iter::once(schedule.id.as_str()))
            .await?
            .first()
            .map_or(0, |count| count.open);
        if schedule.status == ScheduleStatus::Final {
            tx.rollback().await?;
            return Ok(CommandResult::NoChange {
                data: FinalizationOutcome {
                    schedule,
                    validation: None,
                    open_shift_count,
                },
            });
        }
        require_draft(&schedule)?;
        let snapshot = crate::validation::load_validation_snapshot(
            &mut tx,
            &schedule.id,
            crate::validation::ValidationLimits::default(),
        )
        .await?;
        // The owned evaluator is identical to public validation. The transaction
        // deliberately stays open because its result authorizes this mutation.
        let validation = tauri::async_runtime::spawn_blocking(move || {
            crate::validation::validate_snapshot(snapshot)
        })
        .await
        .map_err(|_| corrupt())??;
        if validation.error_count > 0 || !validation.complete || validation.truncated {
            let mut error = AppError::new(
                ErrorCode::FinalizationBlocked,
                "Finalization is blocked. Resolve the errors and run validation again; errors cannot be overridden.",
            );
            error.context.id = Some(schedule.id);
            error.context.diagnostics =
                Some(serde_json::to_value(validation).map_err(|_| corrupt())?);
            tx.rollback().await?;
            return Ok(CommandResult::Blocked { error });
        }
        let mut required: Vec<_> = validation
            .findings
            .iter()
            .filter(|f| f.severity == crate::validation::Severity::Warning)
            .map(|f| f.id.clone())
            .collect();
        required.sort();
        if ids != required {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: FinalizationOutcome {
                    schedule,
                    validation: Some(validation),
                    open_shift_count,
                },
            });
        }
        schedule.status = ScheduleStatus::Final;
        schedule.finalized_once = true;
        advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
        save_lifecycle(&mut tx, &schedule, request.expected_revision).await?;
        crate::accepted_findings::keep_only(&mut tx, &schedule.id, &required).await?;
        let warnings = commit_lifecycle(tx, &schedule.id).await?;
        Ok(CommandResult::Success {
            data: FinalizationOutcome {
                schedule,
                validation: Some(validation),
                open_shift_count,
            },
            warnings,
        })
    }
    match finalize(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(error).into(),
    }
}
/// The caller still holds the schedule write guard. Only a committed
/// lifecycle change invalidates undo history, and failure to clear history
/// must never make a successful database write look retryable.
async fn commit_lifecycle(tx: Transaction<'_, Sqlite>, id: &str) -> AppResult<Vec<AppError>> {
    tx.commit().await?;
    Ok(crate::editor_history::invalidate_after_commit(id)
        .into_iter()
        .collect())
}

async fn save_lifecycle(
    tx: &mut Transaction<'_, Sqlite>,
    row: &Schedule,
    expected: i64,
) -> AppResult<()> {
    let result = sqlx::query("UPDATE schedules SET name=?,notes=?,status=?,archived_at=?,updated_at=?,revision=?,finalized_once=? WHERE id=? AND revision=?")
        .bind(&row.name).bind(&row.notes).bind(row.status).bind(&row.archived_at).bind(&row.updated_at)
        .bind(row.revision).bind(row.finalized_once).bind(&row.id).bind(expected).execute(&mut **tx).await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload this schedule before saving.",
        ));
    }
    Ok(())
}
pub async fn update_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdateScheduleRequest,
) -> CommandResult<Schedule> {
    lifecycle_result(
        async {
            let name = normalize_required_text(&request.name)?;
            let notes = normalize_optional_notes(request.notes)?;
            let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
            let mut row = read_schedule(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            require_draft(&row)?;
            if name == row.name && notes == row.notes {
                tx.rollback().await?;
                return Ok((row, false, Vec::new()));
            }
            row.name = name;
            row.notes = notes;
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            save_lifecycle(&mut tx, &row, request.expected_revision).await?;
            let warnings = commit_lifecycle(tx, &row.id).await?;
            Ok((row, true, warnings))
        }
        .await,
    )
}
pub async fn reopen_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: ReopenScheduleRequest,
) -> CommandResult<Schedule> {
    lifecycle_result(
        async {
            let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
            let mut row = read_schedule(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            require_not_archived(&row.archived_at)?;
            if row.status == ScheduleStatus::Draft {
                tx.rollback().await?;
                return Ok((row, false, Vec::new()));
            }
            if !request.confirmed {
                return Err(AppError::new(
                    ErrorCode::ReopenConfirmationRequired,
                    "Confirm reopening this final schedule to draft.",
                ));
            }
            // Capture the baseline in the same locked transaction as reopening.
            // A failed status change must leave the previous baseline intact.
            sqlx::query("DELETE FROM reopened_roster WHERE schedule_id=?")
                .bind(&row.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "INSERT INTO reopened_roster
                (schedule_id,assignment_id,final_revision,employee_id,employee_name,
                 actual_start_datetime,actual_end_datetime,position)
                SELECT schedule_id,id,?,assigned_employee_id,employee_display_name_snapshot,
                 actual_start_datetime,actual_end_datetime,
                 coalesce(position_display_snapshot,position_name_snapshot)
                FROM schedule_assignments WHERE schedule_id=?",
            )
            .bind(row.revision)
            .bind(&row.id)
            .execute(&mut *tx)
            .await?;
            row.status = ScheduleStatus::Draft;
            // Match clear_publication_on_reopen in the returned schedule too.
            row.published_on = None;
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            save_lifecycle(&mut tx, &row, request.expected_revision).await?;
            let warnings = commit_lifecycle(tx, &row.id).await?;
            Ok((row, true, warnings))
        }
        .await,
    )
}
/// Caller transaction only: generator/current/archive share this setting owner.
pub async fn change_current_in_transaction(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    target: Option<&str>,
    expected_revision: i64,
) -> AppResult<bool> {
    validate_revision(expected_revision)?;
    if let Some(id) = target {
        let schedule = read_schedule(tx, id).await?;
        require_not_archived(&schedule.archived_at)?;
    }
    let (current, revision) = current_setting(tx).await?;
    check_revision("current_schedule_id", revision, expected_revision)?;
    if current.as_deref() == target {
        return Ok(false);
    }
    let next_revision = crate::metadata::next_revision(revision)?;
    let timestamp = crate::metadata::clock_timestamp(clock)?;
    let result = sqlx::query("UPDATE app_settings SET value=?,updated_at=?,revision=? WHERE key='current_schedule_id' AND revision=?")
        .bind(target).bind(timestamp).bind(next_revision).bind(revision).execute(&mut **tx).await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the current schedule selection.",
        ));
    }
    Ok(true)
}
async fn change_current(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    target: Option<&str>,
    revision: i64,
) -> CommandResult<CurrentSchedule> {
    mutation_result(
        async {
            let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
            let changed = change_current_in_transaction(&mut tx, clock, target, revision).await?;
            let result = read_current(&mut tx).await?;
            if changed {
                tx.commit().await?;
            } else {
                tx.rollback().await?;
            }
            Ok((result, changed))
        }
        .await,
    )
}
pub async fn set_current(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SetCurrentScheduleRequest,
) -> CommandResult<CurrentSchedule> {
    change_current(
        pool,
        clock,
        Some(&request.schedule_id),
        request.expected_setting_revision,
    )
    .await
}
pub async fn clear_current(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: ClearCurrentScheduleRequest,
) -> CommandResult<CurrentSchedule> {
    change_current(pool, clock, None, request.expected_setting_revision).await
}
pub async fn archive_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<Schedule> {
    lifecycle_result(
        async {
            let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
            let mut row = read_schedule(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            if row.archived_at.is_some() {
                tx.rollback().await?;
                return Ok((row, false, Vec::new()));
            }
            let (current, revision) = current_setting(&mut tx).await?;
            if current.as_deref() == Some(&row.id) {
                change_current_in_transaction(&mut tx, clock, None, revision).await?;
            }
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            row.archived_at = Some(row.updated_at.clone());
            save_lifecycle(&mut tx, &row, request.expected_revision).await?;
            let warnings = commit_lifecycle(tx, &row.id).await?;
            Ok((row, true, warnings))
        }
        .await,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeleteScheduleRequest {
    pub id: String,
    pub expected_revision: i64,
    pub confirmed: bool,
}
/// The preview (`requires_confirmation`) and the committed deletion share one shape.
/// `cleared_current` is true only when a committed deletion cleared the selection.
#[derive(Serialize)]
pub struct ScheduleDeletion {
    pub id: String,
    pub name: String,
    pub assignment_count: i64,
    pub is_current: bool,
    pub cleared_current: bool,
}
fn retained_record() -> AppError {
    AppError::new(
        ErrorCode::FinalizedScheduleRetained,
        "Schedules that were finalized are kept as records. Archive it instead.",
    )
}
/// Only a draft that was never finalized can be deleted. Final plans, and drafts
/// reopened after finalization, are kept as payroll/hours records; archive them.
pub async fn delete_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: DeleteScheduleRequest,
) -> CommandResult<ScheduleDeletion> {
    async fn delete(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: DeleteScheduleRequest,
    ) -> AppResult<CommandResult<ScheduleDeletion>> {
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut row = read_schedule(&mut tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        if row.status != ScheduleStatus::Draft || row.finalized_once {
            return Err(retained_record());
        }
        let assignment_count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
                .bind(&row.id)
                .fetch_one(&mut *tx)
                .await?;
        let (current, setting_revision) = current_setting(&mut tx).await?;
        let is_current = current.as_deref() == Some(row.id.as_str());
        if !request.confirmed {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: ScheduleDeletion {
                    id: row.id,
                    name: row.name,
                    assignment_count,
                    is_current,
                    cleared_current: false,
                },
            });
        }
        if is_current {
            change_current_in_transaction(&mut tx, clock, None, setting_revision).await?;
        }
        // Storage permits deletion only for archived never-final drafts, so an
        // active draft is archived first inside this same transaction.
        if row.archived_at.is_none() {
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            row.archived_at = Some(row.updated_at.clone());
            save_lifecycle(&mut tx, &row, request.expected_revision).await?;
        }
        let slots = sqlx::query("DELETE FROM schedule_assignments WHERE schedule_id=?")
            .bind(&row.id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if i64::try_from(slots).ok() != Some(assignment_count) {
            return Err(corrupt());
        }
        let deleted = sqlx::query("DELETE FROM schedules WHERE id=? AND revision=? AND status='draft' AND finalized_once=0")
            .bind(&row.id)
            .bind(row.revision)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if deleted != 1 {
            return Err(AppError::new(
                ErrorCode::StaleRevision,
                "Reload this schedule before deleting it.",
            ));
        }
        let remaining: i64 = sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM schedules WHERE id=?1) + (SELECT count(*) FROM schedule_assignments WHERE schedule_id=?1)",
        )
        .bind(&row.id)
        .fetch_one(&mut *tx)
        .await?;
        if remaining != 0 {
            return Err(corrupt());
        }
        let warnings = commit_lifecycle(tx, &row.id).await?;
        Ok(CommandResult::Success {
            data: ScheduleDeletion {
                id: row.id,
                name: row.name,
                assignment_count,
                is_current,
                cleared_current: is_current,
            },
            warnings,
        })
    }
    match delete(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(error).into(),
    }
}

fn lifecycle_result(result: AppResult<(Schedule, bool, Vec<AppError>)>) -> CommandResult<Schedule> {
    match result {
        Ok((data, true, warnings)) => CommandResult::Success { data, warnings },
        Ok((data, false, _)) => CommandResult::NoChange { data },
        Err(error) => Err(error).into(),
    }
}
