//! Coverage-derived schedule storage only (no IPC commands registered here).
//! Schedule generation supplies an eligible slot plan; the manual editor
//! authorizes individual edits and undo/redo replay.
use crate::{
    coverage::{self, DayType},
    employees::{self, ActiveStatus, TimeOfDay},
    error::{AppError, AppResult, ErrorCode},
    generation_snapshot::{ASSIGNMENT_LIMIT, GenerationSettingsSnapshot},
    holidays::{self, CoverageBehavior, HolidaySet},
    local_values::{LocalDate, LocalInterval},
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, clock_timestamp, next_revision,
        validate_sort_order, verify_metadata,
    },
    positions,
    schedules::{self, Schedule},
    shift_templates,
    shift_time::normalize_color,
    text::{
        canonical_notes, normalize_optional_notes, normalize_required_text, trimmed_required_text,
    },
};
use futures_util::TryStreamExt;
use serde::Serialize;
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum AssignmentSource {
    Generated,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, FromRow)]
pub struct AssignmentStructure {
    pub schedule_date: String,
    pub actual_start_datetime: String,
    pub actual_end_datetime: String,
    pub coverage_template_id: String,
    /// None for an extra shift: one a manager put on a day that no coverage
    /// line calls for. It is a single slot with no coverage line snapshots.
    pub coverage_item_id: Option<String>,
    pub shift_position_id: String,
    pub shift_template_id: String,
    pub coverage_template_seed_key_snapshot: Option<String>,
    pub coverage_template_name_snapshot: String,
    pub coverage_day_type_snapshot: DayType,
    pub coverage_item_seed_key_snapshot: Option<String>,
    pub coverage_item_display_snapshot: Option<String>,
    pub coverage_sort_order_snapshot: i64,
    pub coverage_required_count_snapshot: i64,
    pub coverage_slot_index_snapshot: i64,
    pub coverage_start_offset_snapshot: i64,
    pub coverage_end_offset_snapshot: i64,
    pub position_seed_key_snapshot: Option<String>,
    pub position_name_snapshot: String,
    pub position_display_snapshot: Option<String>,
    pub shift_seed_key_snapshot: Option<String>,
    pub shift_name_snapshot: String,
    pub shift_display_snapshot: Option<String>,
    pub shift_start_snapshot: String,
    pub shift_end_snapshot: String,
    pub shift_category_snapshot: TimeOfDay,
    pub shift_color_snapshot: Option<String>,
    pub shift_lunch_minutes_snapshot: i64,
    pub shift_paid_minutes_snapshot: i64,
    pub shift_recovery_snapshot: bool,
    pub shift_night_snapshot: bool,
    pub holiday_id: Option<String>,
    pub holiday_seed_key_snapshot: Option<String>,
    pub holiday_name_snapshot: Option<String>,
    pub holiday_set_snapshot: Option<HolidaySet>,
    pub holiday_coverage_behavior_snapshot: Option<CoverageBehavior>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, FromRow)]
pub struct AssignmentEditable {
    pub assigned_employee_id: Option<String>,
    pub employee_first_name_snapshot: Option<String>,
    pub employee_last_name_snapshot: Option<String>,
    pub employee_display_name_snapshot: Option<String>,
    pub locked: bool,
    pub open_shift: bool,
    pub manually_edited: bool,
    pub assignment_source: AssignmentSource,
    pub notes: Option<String>,
}
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Assignment {
    pub id: String,
    pub schedule_id: String,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub structure: AssignmentStructure,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub editable: AssignmentEditable,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}
#[derive(Debug, Serialize)]
pub struct AssignmentView {
    #[serde(flatten)]
    pub assignment: Assignment,
    pub operational_day_label: &'static str,
}
fn invalid() -> AppError {
    AppError::new(
        ErrorCode::InvalidAssignment,
        "The assignment's stored slot, interval, or snapshots are invalid; no data was changed.",
    )
}
fn stored_invalid() -> AppError {
    AppError::new(
        ErrorCode::ConfigurationInvalid,
        "A stored assignment has missing or corrupt structural data; it has not been repaired.",
    )
}
fn exact_text(value: &str) -> AppResult<()> {
    if trimmed_required_text(value)? != value {
        return Err(invalid());
    }
    Ok(())
}
fn exact_optional(value: &Option<String>) -> AppResult<()> {
    if let Some(value) = value {
        if value.trim().is_empty() {
            return Err(invalid());
        }
        exact_text(value)?;
    }
    Ok(())
}
impl AssignmentStructure {
    /// The position's name as the board and the exports show it.
    pub(crate) fn position_label(&self) -> &str {
        let seed_key = self.position_seed_key_snapshot.as_deref();
        self.position_display_snapshot
            .as_deref()
            .or_else(|| positions::built_in_code(seed_key?, &self.position_name_snapshot))
            .unwrap_or(&self.position_name_snapshot)
    }
    fn verified_times(&self, schedule: &Schedule) -> AppResult<(LocalDate, LocalInterval)> {
        let date = LocalDate::parse(&self.schedule_date)?;
        // The schedule read (or generation) already validated both bounds.
        // Canonical YYYY-MM-DD dates sort in calendar order.
        if self.schedule_date < schedule.start_date
            || self.schedule_date > schedule.end_date
            || !(1..=100).contains(&self.coverage_required_count_snapshot)
            || !(1..=self.coverage_required_count_snapshot)
                .contains(&self.coverage_slot_index_snapshot)
            || (self.coverage_item_id.is_none()
                && (self.coverage_required_count_snapshot != 1
                    || self.coverage_slot_index_snapshot != 1
                    || self.coverage_item_seed_key_snapshot.is_some()
                    || self.coverage_item_display_snapshot.is_some()))
        {
            return Err(invalid());
        }
        for value in [
            &self.coverage_template_id,
            &self.shift_position_id,
            &self.shift_template_id,
            &self.coverage_template_name_snapshot,
            &self.position_name_snapshot,
            &self.shift_name_snapshot,
        ] {
            exact_text(value)?;
        }
        for value in [
            &self.coverage_item_id,
            &self.coverage_template_seed_key_snapshot,
            &self.coverage_item_seed_key_snapshot,
            &self.coverage_item_display_snapshot,
            &self.position_seed_key_snapshot,
            &self.position_display_snapshot,
            &self.shift_seed_key_snapshot,
            &self.shift_display_snapshot,
            &self.holiday_seed_key_snapshot,
            &self.holiday_name_snapshot,
        ] {
            exact_optional(value)?;
        }
        validate_sort_order(self.coverage_sort_order_snapshot)?;
        if normalize_color(self.shift_color_snapshot.clone())? != self.shift_color_snapshot {
            return Err(invalid());
        }
        let (interval, calculated) = coverage::shift_interval(
            date,
            &self.shift_start_snapshot,
            &self.shift_end_snapshot,
            self.coverage_start_offset_snapshot,
            self.coverage_end_offset_snapshot,
        )?;
        if interval.start().format() != self.actual_start_datetime
            || interval.end().format() != self.actual_end_datetime
            || calculated.unpaid_lunch_minutes != self.shift_lunch_minutes_snapshot
            || calculated.paid_minutes != self.shift_paid_minutes_snapshot
        {
            return Err(invalid());
        }
        match &self.holiday_id {
            None if self.holiday_seed_key_snapshot.is_none()
                && self.holiday_name_snapshot.is_none()
                && self.holiday_set_snapshot.is_none()
                && self.holiday_coverage_behavior_snapshot.is_none() => {}
            Some(id)
                if self.holiday_name_snapshot.is_some()
                    && self.holiday_set_snapshot.is_some()
                    && self.holiday_coverage_behavior_snapshot.is_some() =>
            {
                exact_text(id)?;
            }
            _ => return Err(invalid()),
        }
        let custom = self.holiday_coverage_behavior_snapshot == Some(CoverageBehavior::Custom);
        if (custom && self.coverage_day_type_snapshot != DayType::HolidayCustom)
            || (!custom && self.coverage_day_type_snapshot.as_str() != date.weekday().as_str())
        {
            return Err(invalid());
        }
        Ok((date, interval))
    }
}
impl AssignmentEditable {
    fn verify(&self) -> AppResult<()> {
        let names = [
            &self.employee_first_name_snapshot,
            &self.employee_last_name_snapshot,
            &self.employee_display_name_snapshot,
        ];
        if self.open_shift {
            if self.assigned_employee_id.is_some() || names.iter().any(|n| n.is_some()) {
                return Err(invalid());
            }
        } else {
            exact_text(self.assigned_employee_id.as_deref().ok_or_else(invalid)?)?;
            for name in names {
                exact_text(name.as_deref().ok_or_else(invalid)?)?;
            }
        }
        if !canonical_notes(self.notes.as_deref())? {
            return Err(invalid());
        }
        Ok(())
    }
}
pub fn verify_assignment(row: &Assignment, schedule: &Schedule) -> AppResult<()> {
    verified_assignment_times(row, schedule).map(|_| ())
}
fn verified_assignment_times(
    row: &Assignment,
    schedule: &Schedule,
) -> AppResult<(LocalDate, LocalInterval)> {
    exact_text(&row.id)?;
    if row.schedule_id != schedule.id {
        return Err(invalid());
    }
    let times = row.structure.verified_times(schedule)?;
    row.editable.verify()?;
    verify_metadata(&row.created_at, &row.updated_at, &None, row.revision)?;
    Ok(times)
}
async fn verify_retained_links(
    tx: &mut Transaction<'_, Sqlite>,
    row: &Assignment,
) -> AppResult<()> {
    let s = &row.structure;
    // Source identities are retained, but their current names, clocks, links and
    // active state are not historical authority. All relationships inside this
    // slot are checked against its immutable snapshots, not today's configuration.
    let complete: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM coverage_templates WHERE id=?1) AND (?2 IS NULL OR EXISTS(SELECT 1 FROM coverage_template_items WHERE id=?2)) AND EXISTS(SELECT 1 FROM shift_positions WHERE id=?3) AND EXISTS(SELECT 1 FROM shift_templates WHERE id=?4) AND (?5 IS NULL OR EXISTS(SELECT 1 FROM holidays WHERE id=?5)) AND (?6 IS NULL OR EXISTS(SELECT 1 FROM employees WHERE id=?6))")
        .bind(&s.coverage_template_id).bind(&s.coverage_item_id).bind(&s.shift_position_id).bind(&s.shift_template_id)
        .bind(&s.holiday_id).bind(&row.editable.assigned_employee_id).fetch_one(&mut **tx).await?;
    if !complete {
        return Err(invalid());
    }
    Ok(())
}
pub async fn read_assignment(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    id: &str,
) -> AppResult<Assignment> {
    exact_text(id)?;
    let row = sqlx::query_as::<_, Assignment>(
        "SELECT * FROM schedule_assignments WHERE schedule_id=? AND id=?",
    )
    .bind(&schedule.id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| {
        AppError::new(
            ErrorCode::NotFound,
            "The schedule assignment could not be found.",
        )
    })?;
    verify_assignment(&row, schedule).map_err(|_| stored_invalid())?;
    verify_retained_links(tx, &row)
        .await
        .map_err(|_| stored_invalid())?;
    Ok(row)
}
/// These shifts of one schedule, in the order asked for.
pub(crate) async fn read_assignments(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    ids: &[&str],
) -> AppResult<Vec<Assignment>> {
    let rows = sqlx::query_as::<_, Assignment>(
        "SELECT a.* FROM json_each(?) ids CROSS JOIN schedule_assignments a
         WHERE a.id = ids.value AND a.schedule_id = ?",
    )
    .bind(crate::schedule_sources::json_ids(ids.iter().copied())?)
    .bind(&schedule.id)
    .fetch_all(&mut **tx)
    .await?;
    let mut rows: std::collections::BTreeMap<_, _> =
        rows.into_iter().map(|row| (row.id.clone(), row)).collect();
    ids.iter()
        .map(|id| {
            let row = rows.remove(*id).ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotFound,
                    "The schedule assignment could not be found.",
                )
            })?;
            verify_assignment(&row, schedule).map_err(|_| stored_invalid())?;
            Ok(row)
        })
        .collect()
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AssignmentListRequest {
    id: String,
    carry_in_date: Option<String>,
    employee_id: Option<String>,
    expected_revision: Option<i64>,
}

pub async fn list_assignments(
    pool: &SqlitePool,
    request: AssignmentListRequest,
) -> AppResult<Vec<AssignmentView>> {
    let mut tx = pool.begin().await?;
    let schedule = schedules::read_schedule(&mut tx, &request.id).await?;
    if let Some(expected) = request.expected_revision {
        check_revision(&schedule.id, schedule.revision, expected)?;
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
            .bind(&schedule.id)
            .fetch_one(&mut *tx)
            .await?;
    if count > ASSIGNMENT_LIMIT as i64 {
        return Err(crate::local_values::input_limit_error(
            "assignments",
            ASSIGNMENT_LIMIT,
            count as usize,
        ));
    }
    // Only the full board has a known result size. Stream each assignment
    // into its view without retaining a second roster-sized allocation.
    let mut views = if request.employee_id.is_none() && request.carry_in_date.is_none() {
        Vec::with_capacity(count as usize)
    } else {
        Vec::new()
    };
    let query = if let Some(employee) = request.employee_id {
        if request.carry_in_date.is_some() {
            return Err(invalid());
        }
        exact_text(&employee)?;
        sqlx::query_as::<_, Assignment>(
            "SELECT * FROM schedule_assignments
             WHERE schedule_id=? AND assigned_employee_id=? AND open_shift=0
             ORDER BY actual_start_datetime, schedule_date, coverage_sort_order_snapshot,
                      coverage_slot_index_snapshot, id",
        )
        .bind(&schedule.id)
        .bind(employee)
    } else if let Some(date) = request.carry_in_date {
        // Coverage offsets are at most one day. Include unfilled positions
        // and shifts starting after midnight, excluding exact midnight ends.
        if LocalDate::parse(&date)?.subtract_days(1)?.format() != schedule.end_date
            || schedule.status != schedules::ScheduleStatus::Final
            || schedule.archived_at.is_some()
        {
            return Err(AppError::new(
                ErrorCode::StaleRevision,
                "Choose an adjacent final schedule.",
            ));
        }
        sqlx::query_as::<_,Assignment>(
            "SELECT * FROM schedule_assignments
             WHERE schedule_id=? AND schedule_date=? AND actual_end_datetime>?
             ORDER BY coverage_sort_order_snapshot,coverage_slot_index_snapshot,actual_start_datetime,id")
            .bind(&schedule.id).bind(&schedule.end_date).bind(format!("{date}T00:00:00"))
    } else {
        sqlx::query_as::<_,Assignment>(
            "SELECT * FROM schedule_assignments WHERE schedule_id=?
             ORDER BY schedule_date,coverage_sort_order_snapshot,coverage_slot_index_snapshot,actual_start_datetime,id")
            .bind(&schedule.id)
    };
    let mut rows = query.fetch(&mut *tx);
    while let Some(row) = rows.try_next().await? {
        let (date, _) = verified_assignment_times(&row, &schedule).map_err(|_| stored_invalid())?;
        views.push(AssignmentView {
            operational_day_label: date.weekday().english_label(),
            assignment: row,
        });
    }
    drop(rows);
    tx.rollback().await?;
    Ok(views)
}

/// Mutable facts needed alongside an immutable slot during replacement review.
pub(crate) struct ReviewAssignment {
    pub id: String,
    pub assigned_employee_id: Option<String>,
    pub locked: bool,
}

/// Cannot be constructed from IPC or a raw snapshot. Sources are loaded and
/// validated in the caller's consistent transaction before a slot is trusted.
#[derive(Clone)]
pub struct ValidatedCoverageSlot {
    structure: AssignmentStructure,
    coverage_revision: i64,
}
impl ValidatedCoverageSlot {
    /// Retained structural snapshots are authoritative after generation. Current
    /// source activity, clocks and labels cannot rewrite an existing slot.
    pub(crate) fn from_assignment(
        row: Assignment,
        schedule: &Schedule,
    ) -> AppResult<(Self, LocalDate, LocalInterval, ReviewAssignment)> {
        let (date, interval) = verified_assignment_times(&row, schedule)?;
        Ok((
            Self {
                structure: row.structure,
                coverage_revision: 0,
            },
            date,
            interval,
            ReviewAssignment {
                id: row.id,
                assigned_employee_id: row.editable.assigned_employee_id,
                locked: row.editable.locked,
            },
        ))
    }
    /// Validate one dated coverage line. Its headcount shares all structural
    /// facts except the one-based slot index.
    pub(crate) fn from_sources(
        operational_date: LocalDate,
        item: &coverage::CoverageItem,
        coverage: &coverage::CoverageTemplate,
        position: &positions::Position,
        shift: &shift_templates::ShiftTemplate,
        holiday: Option<&holidays::Holiday>,
    ) -> AppResult<(Self, LocalInterval)> {
        coverage::verify_item(item)?;
        coverage::verify_template(coverage)?;
        positions::verify_position(position)?;
        shift_templates::verify_template(shift)?;
        for (active, archived) in [
            (item.data.active_status, &item.archived_at),
            (coverage.data.active_status, &coverage.archived_at),
            (position.data.active_status, &position.archived_at),
            (shift.data.active_status, &shift.archived_at),
        ] {
            if active != ActiveStatus::Active || archived.is_some() {
                return Err(invalid());
            }
        }
        if item.data.coverage_template_id != coverage.id
            || item.data.shift_position_id != position.id
            || item.data.shift_template_id != shift.id
        {
            return Err(invalid());
        }
        if let Some(h) = holiday {
            holidays::verify_holiday(h)?;
        }
        let custom = holiday.is_some_and(|h| h.data.coverage_behavior == CoverageBehavior::Custom);
        if (custom && coverage.data.day_type != DayType::HolidayCustom)
            || (!custom
                && (coverage.data.day_type.as_str() != operational_date.weekday().as_str()
                    || !coverage.is_default))
        {
            return Err(invalid());
        }
        if let Some(h) = holiday
            && (h.archived_at.is_some()
                || h.data.active_status != ActiveStatus::Active
                || holidays::resolve_date(&h.data, operational_date.year())?
                    != Some(operational_date)
                || (h.data.coverage_behavior == CoverageBehavior::Custom
                    && h.data.custom_coverage_template_id.as_deref() != Some(&coverage.id)))
        {
            return Err(invalid());
        }
        let (interval, _) = coverage::shift_interval(
            operational_date,
            &shift.data.start_time,
            &shift.data.end_time,
            item.data.actual_start_day_offset,
            item.data.actual_end_day_offset,
        )?;
        let structure = AssignmentStructure {
            schedule_date: operational_date.format(),
            actual_start_datetime: interval.start().format(),
            actual_end_datetime: interval.end().format(),
            coverage_template_id: coverage.id.clone(),
            coverage_item_id: Some(item.id.clone()),
            shift_position_id: position.id.clone(),
            shift_template_id: shift.id.clone(),
            coverage_template_seed_key_snapshot: coverage.seed_key.clone(),
            coverage_template_name_snapshot: coverage.data.name.clone(),
            coverage_day_type_snapshot: coverage.data.day_type,
            coverage_item_seed_key_snapshot: item.seed_key.clone(),
            coverage_item_display_snapshot: item.data.display_label.clone(),
            coverage_sort_order_snapshot: item.data.sort_order,
            coverage_required_count_snapshot: item.data.required_count,
            coverage_slot_index_snapshot: 1,
            coverage_start_offset_snapshot: item.data.actual_start_day_offset,
            coverage_end_offset_snapshot: item.data.actual_end_day_offset,
            position_seed_key_snapshot: position.seed_key.clone(),
            position_name_snapshot: position.data.name.clone(),
            position_display_snapshot: position.data.display_label.clone(),
            shift_seed_key_snapshot: shift.seed_key.clone(),
            shift_name_snapshot: shift.data.name.clone(),
            shift_display_snapshot: shift.data.display_label.clone(),
            shift_start_snapshot: shift.data.start_time.clone(),
            shift_end_snapshot: shift.data.end_time.clone(),
            shift_category_snapshot: shift.data.time_of_day,
            shift_color_snapshot: shift.data.color_hex.clone(),
            shift_lunch_minutes_snapshot: shift.unpaid_lunch_minutes,
            shift_paid_minutes_snapshot: shift.paid_minutes,
            shift_recovery_snapshot: shift.data.requires_recovery_after_shift,
            shift_night_snapshot: shift.data.is_night_shift,
            holiday_id: holiday.as_ref().map(|h| h.id.clone()),
            holiday_seed_key_snapshot: holiday.as_ref().and_then(|h| h.seed_key.clone()),
            holiday_name_snapshot: holiday.as_ref().map(|h| h.data.name.clone()),
            holiday_set_snapshot: holiday.as_ref().map(|h| h.data.holiday_set),
            holiday_coverage_behavior_snapshot: holiday.as_ref().map(|h| h.data.coverage_behavior),
        };
        Ok((
            Self {
                structure,
                coverage_revision: coverage.revision,
            },
            interval,
        ))
    }
    pub(crate) fn next_slot(&self) -> Option<Self> {
        let s = &self.structure;
        (s.coverage_slot_index_snapshot < s.coverage_required_count_snapshot).then(|| {
            let mut structure = s.clone();
            structure.coverage_slot_index_snapshot += 1;
            Self {
                structure,
                coverage_revision: self.coverage_revision,
            }
        })
    }
    /// An extra shift on the same day as `base`, a slot of that day's
    /// coverage. It keeps the day's coverage and holiday facts and takes its
    /// position and clocks from current active sources. A start offset of 1
    /// puts the whole shift on the next day. With 0, an end at or before the
    /// start finishes the next morning.
    pub(crate) fn extra(
        base: &Self,
        position: &positions::Position,
        shift: &shift_templates::ShiftTemplate,
        start_offset: i64,
    ) -> AppResult<(Self, LocalInterval)> {
        positions::verify_position(position)?;
        shift_templates::verify_template(shift)?;
        if [
            (position.data.active_status, &position.archived_at),
            (shift.data.active_status, &shift.archived_at),
        ]
        .iter()
        .any(|(active, archived)| *active != ActiveStatus::Active || archived.is_some())
        {
            return Err(invalid());
        }
        let b = &base.structure;
        let date = LocalDate::parse(&b.schedule_date)?;
        let (start, end) = (&shift.data.start_time, &shift.data.end_time);
        let timed =
            |end_offset| coverage::shift_interval(date, start, end, start_offset, end_offset);
        let (end_offset, (interval, _)) = match timed(start_offset) {
            Ok(found) => (start_offset, found),
            Err(_) => (1, timed(1)?),
        };
        let structure = AssignmentStructure {
            schedule_date: b.schedule_date.clone(),
            actual_start_datetime: interval.start().format(),
            actual_end_datetime: interval.end().format(),
            coverage_template_id: b.coverage_template_id.clone(),
            coverage_item_id: None,
            shift_position_id: position.id.clone(),
            shift_template_id: shift.id.clone(),
            coverage_template_seed_key_snapshot: b.coverage_template_seed_key_snapshot.clone(),
            coverage_template_name_snapshot: b.coverage_template_name_snapshot.clone(),
            coverage_day_type_snapshot: b.coverage_day_type_snapshot,
            coverage_item_seed_key_snapshot: None,
            coverage_item_display_snapshot: None,
            coverage_sort_order_snapshot: EXTRA_SORT_ORDER,
            coverage_required_count_snapshot: 1,
            coverage_slot_index_snapshot: 1,
            coverage_start_offset_snapshot: start_offset,
            coverage_end_offset_snapshot: end_offset,
            position_seed_key_snapshot: position.seed_key.clone(),
            position_name_snapshot: position.data.name.clone(),
            position_display_snapshot: position.data.display_label.clone(),
            shift_seed_key_snapshot: shift.seed_key.clone(),
            shift_name_snapshot: shift.data.name.clone(),
            shift_display_snapshot: shift.data.display_label.clone(),
            shift_start_snapshot: shift.data.start_time.clone(),
            shift_end_snapshot: shift.data.end_time.clone(),
            shift_category_snapshot: shift.data.time_of_day,
            shift_color_snapshot: shift.data.color_hex.clone(),
            shift_lunch_minutes_snapshot: shift.unpaid_lunch_minutes,
            shift_paid_minutes_snapshot: shift.paid_minutes,
            shift_recovery_snapshot: shift.data.requires_recovery_after_shift,
            shift_night_snapshot: shift.data.is_night_shift,
            holiday_id: b.holiday_id.clone(),
            holiday_seed_key_snapshot: b.holiday_seed_key_snapshot.clone(),
            holiday_name_snapshot: b.holiday_name_snapshot.clone(),
            holiday_set_snapshot: b.holiday_set_snapshot,
            holiday_coverage_behavior_snapshot: b.holiday_coverage_behavior_snapshot,
        };
        Ok((
            Self {
                structure,
                coverage_revision: base.coverage_revision,
            },
            interval,
        ))
    }
    pub fn structure(&self) -> &AssignmentStructure {
        &self.structure
    }
}
/// Extra shifts list after every coverage line of their day.
pub const EXTRA_SORT_ORDER: i64 = 1_000_000;
pub struct GeneratedEmployee {
    id: String,
    first_name: String,
    last_name: String,
    display_name: String,
}
impl GeneratedEmployee {
    pub(crate) fn from_employee(employee: &employees::Employee) -> AppResult<Self> {
        employees::verify_employee(employee)?;
        if employee.data.active_status != ActiveStatus::Active || employee.archived_at.is_some() {
            return Err(invalid());
        }
        Ok(Self {
            id: employee.id.clone(),
            first_name: employee.data.first_name.clone(),
            last_name: employee.data.last_name.clone(),
            display_name: employee.data.display_name.clone(),
        })
    }
}
pub(crate) enum EmployeeTarget {
    Open,
    Assign(String),
}
pub(crate) enum EditableTarget {
    Employee(EmployeeTarget),
    Note(Option<String>),
    Lock(bool),
}
impl EditableTarget {
    /// Analysis and persistence must agree on no-ops, even for a locked row.
    pub(crate) fn changes(&self, current: &AssignmentEditable) -> AppResult<bool> {
        let changed = match self {
            Self::Employee(EmployeeTarget::Open) => !current.open_shift,
            Self::Employee(EmployeeTarget::Assign(id)) => {
                current.assigned_employee_id.as_ref() != Some(id)
            }
            Self::Note(notes) => current.notes != *notes,
            Self::Lock(locked) => current.locked != *locked,
        };
        if changed && current.locked && !matches!(self, Self::Lock(false)) {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock this assignment before changing it.",
            ));
        }
        Ok(changed)
    }
}
/// Private backend-captured state, bound to the row from which history was read.
/// Later history authorization owns whether this capture may be replayed.
#[derive(Clone)]
pub(crate) struct EditableAssignmentState {
    schedule_id: String,
    assignment_id: String,
    state: AssignmentEditable,
}
impl EditableAssignmentState {
    pub(crate) fn capture(row: &Assignment) -> Self {
        Self {
            schedule_id: row.schedule_id.clone(),
            assignment_id: row.id.clone(),
            state: row.editable.clone(),
        }
    }
    pub(crate) fn state(&self) -> &AssignmentEditable {
        &self.state
    }
    /// The same shift without its person.
    pub(crate) fn open(&mut self) {
        let row = &mut self.state;
        row.assigned_employee_id = None;
        row.employee_first_name_snapshot = None;
        row.employee_last_name_snapshot = None;
        row.employee_display_name_snapshot = None;
        row.open_shift = true;
        row.manually_edited = true;
        row.assignment_source = AssignmentSource::Manual;
    }
}
impl Assignment {
    /// Give the shift to the person a rebuild chose. Its note stays with the
    /// shift, as it does when a manager reassigns it.
    pub(crate) fn rebuild_for(&mut self, employee: &employees::Employee) -> AppResult<()> {
        if self.editable.locked {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock this assignment before changing it.",
            ));
        }
        let employee = GeneratedEmployee::from_employee(employee)?;
        let row = &mut self.editable;
        row.assigned_employee_id = Some(employee.id);
        row.employee_first_name_snapshot = Some(employee.first_name);
        row.employee_last_name_snapshot = Some(employee.last_name);
        row.employee_display_name_snapshot = Some(employee.display_name);
        row.open_shift = false;
        row.assignment_source = AssignmentSource::Generated;
        row.manually_edited = row.notes.is_some();
        Ok(())
    }
    /// Put back exactly what history captured for this shift.
    pub(crate) fn restore(&mut self, captured: &EditableAssignmentState) -> AppResult<()> {
        if captured.schedule_id != self.schedule_id || captured.assignment_id != self.id {
            return Err(invalid());
        }
        self.editable = captured.state.clone();
        Ok(())
    }
}
pub(crate) enum AssignmentWriteIntent<'a> {
    Edit {
        schedule_id: &'a str,
        assignment_id: &'a str,
        expected_schedule_revision: i64,
        expected_assignment_revision: i64,
        target: EditableTarget,
    },
    Replay {
        schedule_id: &'a str,
        assignment_id: &'a str,
        expected_schedule_revision: i64,
        expected_assignment_revision: i64,
        captured: &'a EditableAssignmentState,
        lock_transition: bool,
    },
}
pub(crate) async fn employee_state(
    tx: &mut Transaction<'_, Sqlite>,
    target: EmployeeTarget,
    state: &mut AssignmentEditable,
) -> AppResult<()> {
    match target {
        EmployeeTarget::Open => {
            state.assigned_employee_id = None;
            state.employee_first_name_snapshot = None;
            state.employee_last_name_snapshot = None;
            state.employee_display_name_snapshot = None;
            state.open_shift = true;
        }
        EmployeeTarget::Assign(id) => {
            let employee = employees::read_employee(tx, &id).await?;
            if employee.archived_at.is_some() || employee.data.active_status != ActiveStatus::Active
            {
                return Err(AppError::new(
                    ErrorCode::InvalidEmployee,
                    "Choose an active, non-archived employee.",
                ));
            }
            state.assigned_employee_id = Some(employee.id);
            state.employee_first_name_snapshot = Some(employee.data.first_name);
            state.employee_last_name_snapshot = Some(employee.data.last_name);
            state.employee_display_name_snapshot = Some(employee.data.display_name);
            state.open_shift = false;
        }
    }
    Ok(())
}
/// Edits and replay use the caller's transaction and coordinator. Structural
/// columns are written only when storing a complete generated plan.
pub(crate) async fn write_assignment(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    intent: AssignmentWriteIntent<'_>,
) -> AppResult<(Assignment, bool)> {
    match intent {
        AssignmentWriteIntent::Edit {
            schedule_id,
            assignment_id,
            expected_schedule_revision,
            expected_assignment_revision,
            target,
        } => {
            let (mut schedule, mut row) = editable_assignment(
                tx,
                schedule_id,
                assignment_id,
                expected_schedule_revision,
                expected_assignment_revision,
            )
            .await?;
            if !target.changes(&row.editable)? {
                return Ok((row, false));
            }
            match target {
                EditableTarget::Employee(employee) => {
                    employee_state(tx, employee, &mut row.editable).await?;
                    row.editable.assignment_source = AssignmentSource::Manual;
                }
                EditableTarget::Note(notes) => row.editable.notes = notes,
                EditableTarget::Lock(locked) => row.editable.locked = locked,
            }
            row.editable.manually_edited = true;
            persist_edits(tx, clock, &mut schedule, [&mut row]).await?;
            Ok((row, true))
        }
        AssignmentWriteIntent::Replay {
            schedule_id,
            assignment_id,
            expected_schedule_revision,
            expected_assignment_revision,
            captured,
            lock_transition,
        } => {
            let (mut schedule, mut row) = editable_assignment(
                tx,
                schedule_id,
                assignment_id,
                expected_schedule_revision,
                expected_assignment_revision,
            )
            .await?;
            if captured.schedule_id != schedule_id || captured.assignment_id != assignment_id {
                return Err(invalid());
            }
            if row.editable == captured.state {
                return Ok((row, false));
            }
            if row.editable.locked && !lock_transition {
                return Err(AppError::new(
                    ErrorCode::AssignmentLocked,
                    "Unlock this assignment before replaying this action.",
                ));
            }
            if lock_transition
                && (row.editable.assigned_employee_id != captured.state.assigned_employee_id
                    || row.editable.open_shift != captured.state.open_shift
                    || row.editable.notes != captured.state.notes)
            {
                return Err(invalid());
            }
            row.editable = captured.state.clone();
            persist_edits(tx, clock, &mut schedule, [&mut row]).await?;
            Ok((row, true))
        }
    }
}
async fn editable_assignment(
    tx: &mut Transaction<'_, Sqlite>,
    schedule_id: &str,
    assignment_id: &str,
    expected_schedule_revision: i64,
    expected_assignment_revision: i64,
) -> AppResult<(Schedule, Assignment)> {
    let schedule = schedules::read_schedule(tx, schedule_id).await?;
    check_revision(&schedule.id, schedule.revision, expected_schedule_revision)?;
    schedules::require_draft(&schedule)?;
    let row = read_assignment(tx, &schedule, assignment_id).await?;
    check_revision(&row.id, row.revision, expected_assignment_revision)?;
    Ok((schedule, row))
}
// One transaction, timestamp and schedule revision for a single edit, a swap or
// a rebuild.
async fn persist_edits<'a>(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    rows: impl IntoIterator<Item = &'a mut Assignment, IntoIter: Send> + Send,
) -> AppResult<()> {
    let previous_schedule = schedule.revision;
    advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
    for row in rows {
        row.editable.verify()?;
        verify_retained_links(tx, row).await?;
        let previous_assignment = row.revision;
        row.revision = next_revision(previous_assignment)?;
        row.updated_at.clone_from(&schedule.updated_at);
        let e = &row.editable;
        let result = sqlx::query(
            "UPDATE schedule_assignments SET assigned_employee_id=?,employee_first_name_snapshot=?,
             employee_last_name_snapshot=?,employee_display_name_snapshot=?,locked=?,open_shift=?,
             manually_edited=?,assignment_source=?,notes=?,updated_at=?,revision=?
             WHERE id=? AND schedule_id=? AND revision=?",
        )
        .bind(&e.assigned_employee_id)
        .bind(&e.employee_first_name_snapshot)
        .bind(&e.employee_last_name_snapshot)
        .bind(&e.employee_display_name_snapshot)
        .bind(e.locked)
        .bind(e.open_shift)
        .bind(e.manually_edited)
        .bind(e.assignment_source)
        .bind(&e.notes)
        .bind(&row.updated_at)
        .bind(row.revision)
        .bind(&row.id)
        .bind(&schedule.id)
        .bind(previous_assignment)
        .execute(&mut **tx)
        .await?;
        if result.rows_affected() != 1 {
            return Err(AppError::new(
                ErrorCode::StaleRevision,
                "Reload the assignment before editing.",
            ));
        }
        if !row.editable.open_shift {
            crate::accepted_findings::filled(tx, row).await?;
        }
    }
    touch_schedule(tx, schedule, previous_schedule).await
}
/// Write the rows of one rebuild, or of a step through it. The caller read them
/// in this transaction, holds the coordinator, and checked the schedule.
pub(crate) async fn write_rows(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    rows: &mut [Assignment],
) -> AppResult<()> {
    persist_edits(tx, clock, schedule, rows).await
}
// Store the schedule's advanced revision, only if no other write moved it.
async fn touch_schedule(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    previous_revision: i64,
) -> AppResult<()> {
    let result = sqlx::query(
        "UPDATE schedules SET updated_at=?,revision=?
         WHERE id=? AND revision=? AND status='draft' AND archived_at IS NULL",
    )
    .bind(&schedule.updated_at)
    .bind(schedule.revision)
    .bind(&schedule.id)
    .bind(previous_revision)
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the schedule before editing.",
        ));
    }
    Ok(())
}
/// Add one open extra shift to a draft whose revision the caller checked,
/// inside the caller's coordinator and transaction.
pub(crate) async fn insert_extra(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    id: String,
    slot: ValidatedCoverageSlot,
) -> AppResult<Assignment> {
    if slot.structure.coverage_item_id.is_some() {
        return Err(invalid());
    }
    let previous = schedule.revision;
    advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
    let row = Assignment {
        id,
        schedule_id: schedule.id.clone(),
        structure: slot.structure,
        editable: AssignmentEditable {
            assigned_employee_id: None,
            employee_first_name_snapshot: None,
            employee_last_name_snapshot: None,
            employee_display_name_snapshot: None,
            locked: false,
            open_shift: true,
            manually_edited: true,
            assignment_source: AssignmentSource::Manual,
            notes: None,
        },
        created_at: schedule.updated_at.clone(),
        updated_at: schedule.updated_at.clone(),
        revision: 1,
    };
    verify_assignment(&row, schedule)?;
    insert_assignments(tx, std::slice::from_ref(&row)).await?;
    touch_schedule(tx, schedule, previous).await?;
    Ok(row)
}
/// Remove one extra shift from a draft whose revision the caller checked.
/// Coverage slots are the schedule's structure and are never removed.
pub(crate) async fn delete_extra(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    row: &Assignment,
) -> AppResult<()> {
    if row.structure.coverage_item_id.is_some() {
        return Err(AppError::new(
            ErrorCode::InvalidAssignment,
            "Only an added shift can be removed.",
        ));
    }
    if row.editable.locked {
        return Err(AppError::new(
            ErrorCode::AssignmentLocked,
            "Unlock this shift before removing it.",
        ));
    }
    let previous = schedule.revision;
    advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
    let result = sqlx::query(
        "DELETE FROM schedule_assignments
         WHERE id=? AND schedule_id=? AND revision=? AND coverage_item_id IS NULL",
    )
    .bind(&row.id)
    .bind(&schedule.id)
    .bind(row.revision)
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the assignment before editing.",
        ));
    }
    touch_schedule(tx, schedule, previous).await
}

pub(crate) struct PairWriteContext<'a> {
    pub schedule_id: &'a str,
    pub first_assignment_id: &'a str,
    pub second_assignment_id: &'a str,
    pub expected_schedule_revision: i64,
    pub expected_first_revision: i64,
    pub expected_second_revision: i64,
}

async fn editable_pair(
    tx: &mut Transaction<'_, Sqlite>,
    ctx: PairWriteContext<'_>,
) -> AppResult<(Schedule, Assignment, Assignment)> {
    if ctx.first_assignment_id == ctx.second_assignment_id {
        return Err(invalid());
    }
    let schedule = schedules::read_schedule(tx, ctx.schedule_id).await?;
    check_revision(
        &schedule.id,
        schedule.revision,
        ctx.expected_schedule_revision,
    )?;
    schedules::require_draft(&schedule)?;
    let first = read_assignment(tx, &schedule, ctx.first_assignment_id).await?;
    check_revision(&first.id, first.revision, ctx.expected_first_revision)?;
    let second = read_assignment(tx, &schedule, ctx.second_assignment_id).await?;
    check_revision(&second.id, second.revision, ctx.expected_second_revision)?;

    Ok((schedule, first, second))
}

/// What a paired write puts on each shift.
pub(crate) enum PairTargets<'a> {
    /// Each shift takes the other's employee, or becomes open.
    Swap,
    /// Each shift takes the named employee.
    Assign { first: &'a str, second: &'a str },
}

/// Writes both shifts with one schedule revision in the caller's transaction.
pub(crate) async fn write_pair_assignments(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    ctx: PairWriteContext<'_>,
    targets: PairTargets<'_>,
) -> AppResult<(Assignment, Assignment, bool)> {
    let (mut schedule, mut first, mut second) = editable_pair(tx, ctx).await?;

    // A shift is open exactly when it has no employee, so comparing the
    // employee IDs also compares the open flags.
    let (first_target, second_target) = match targets {
        PairTargets::Swap => (
            second.editable.assigned_employee_id.clone(),
            first.editable.assigned_employee_id.clone(),
        ),
        PairTargets::Assign { first, second } => (Some(first.to_owned()), Some(second.to_owned())),
    };
    if first.editable.assigned_employee_id == first_target
        && second.editable.assigned_employee_id == second_target
    {
        return Ok((first, second, false));
    }
    if first.editable.locked || second.editable.locked {
        return Err(AppError::new(
            ErrorCode::AssignmentLocked,
            "Unlock both assignments before changing them.",
        ));
    }

    for (row, target) in [(&mut first, first_target), (&mut second, second_target)] {
        let target = target.map_or(EmployeeTarget::Open, EmployeeTarget::Assign);
        employee_state(tx, target, &mut row.editable).await?;
        row.editable.assignment_source = AssignmentSource::Manual;
        row.editable.manually_edited = true;
    }

    persist_edits(tx, clock, &mut schedule, [&mut first, &mut second]).await?;
    Ok((first, second, true))
}

pub(crate) async fn write_replay_pair(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    ctx: PairWriteContext<'_>,
    captured_first: &EditableAssignmentState,
    captured_second: &EditableAssignmentState,
) -> AppResult<(Assignment, Assignment, bool)> {
    if captured_first.schedule_id != ctx.schedule_id
        || captured_first.assignment_id != ctx.first_assignment_id
        || captured_second.schedule_id != ctx.schedule_id
        || captured_second.assignment_id != ctx.second_assignment_id
    {
        return Err(invalid());
    }
    let (mut schedule, mut first, mut second) = editable_pair(tx, ctx).await?;

    if first.editable == captured_first.state && second.editable == captured_second.state {
        return Ok((first, second, false));
    }
    if first.editable.locked || second.editable.locked {
        return Err(AppError::new(
            ErrorCode::AssignmentLocked,
            "Unlock both assignments before replaying this change.",
        ));
    }
    first.editable = captured_first.state.clone();
    second.editable = captured_second.state.clone();

    persist_edits(tx, clock, &mut schedule, [&mut first, &mut second]).await?;
    Ok((first, second, true))
}

fn generated_row(
    schedule: &Schedule,
    assignment: PlannedAssignment,
    source: AssignmentSource,
) -> AppResult<Assignment> {
    let PlannedAssignment { slot, employee } = assignment;
    let mut state = AssignmentEditable {
        assigned_employee_id: None,
        employee_first_name_snapshot: None,
        employee_last_name_snapshot: None,
        employee_display_name_snapshot: None,
        locked: false,
        open_shift: true,
        manually_edited: false,
        assignment_source: AssignmentSource::Generated,
        notes: None,
    };
    if let Some(employee) = employee {
        state.assigned_employee_id = Some(employee.id);
        state.employee_first_name_snapshot = Some(employee.first_name);
        state.employee_last_name_snapshot = Some(employee.last_name);
        state.employee_display_name_snapshot = Some(employee.display_name);
        state.open_shift = false;
        state.assignment_source = source;
    }
    let row = Assignment {
        id: uuid::Uuid::new_v4().to_string(),
        schedule_id: schedule.id.clone(),
        structure: slot.structure,
        editable: state,
        created_at: schedule.created_at.clone(),
        updated_at: schedule.created_at.clone(),
        revision: 1,
    };
    verify_assignment(&row, schedule)?;
    Ok(row)
}

// 50 parameters per assignment. Keep even a full batch below 999 binds,
// while avoiding a round trip to the SQLite worker for every shift.
const INSERT_BATCH: usize = 16;
async fn insert_assignments(
    tx: &mut Transaction<'_, Sqlite>,
    rows: &[Assignment],
) -> AppResult<()> {
    let mut query = sqlx::QueryBuilder::<Sqlite>::new(
        "INSERT INTO schedule_assignments (id,schedule_id,schedule_date,actual_start_datetime,actual_end_datetime,coverage_template_id,coverage_item_id,shift_position_id,shift_template_id,coverage_template_seed_key_snapshot,coverage_template_name_snapshot,coverage_day_type_snapshot,coverage_item_seed_key_snapshot,coverage_item_display_snapshot,coverage_sort_order_snapshot,coverage_required_count_snapshot,coverage_slot_index_snapshot,coverage_start_offset_snapshot,coverage_end_offset_snapshot,position_seed_key_snapshot,position_name_snapshot,position_display_snapshot,shift_seed_key_snapshot,shift_name_snapshot,shift_display_snapshot,shift_start_snapshot,shift_end_snapshot,shift_category_snapshot,shift_color_snapshot,shift_lunch_minutes_snapshot,shift_paid_minutes_snapshot,shift_recovery_snapshot,shift_night_snapshot,holiday_id,holiday_seed_key_snapshot,holiday_name_snapshot,holiday_set_snapshot,holiday_coverage_behavior_snapshot,assigned_employee_id,employee_first_name_snapshot,employee_last_name_snapshot,employee_display_name_snapshot,locked,open_shift,manually_edited,assignment_source,notes,created_at,updated_at,revision) ",
    );
    query.push_values(rows, |mut values, row| {
        values
            .push_bind(&row.id)
            .push_bind(&row.schedule_id)
            .push_bind(&row.structure.schedule_date)
            .push_bind(&row.structure.actual_start_datetime)
            .push_bind(&row.structure.actual_end_datetime)
            .push_bind(&row.structure.coverage_template_id)
            .push_bind(&row.structure.coverage_item_id)
            .push_bind(&row.structure.shift_position_id)
            .push_bind(&row.structure.shift_template_id)
            .push_bind(&row.structure.coverage_template_seed_key_snapshot)
            .push_bind(&row.structure.coverage_template_name_snapshot)
            .push_bind(row.structure.coverage_day_type_snapshot)
            .push_bind(&row.structure.coverage_item_seed_key_snapshot)
            .push_bind(&row.structure.coverage_item_display_snapshot)
            .push_bind(row.structure.coverage_sort_order_snapshot)
            .push_bind(row.structure.coverage_required_count_snapshot)
            .push_bind(row.structure.coverage_slot_index_snapshot)
            .push_bind(row.structure.coverage_start_offset_snapshot)
            .push_bind(row.structure.coverage_end_offset_snapshot)
            .push_bind(&row.structure.position_seed_key_snapshot)
            .push_bind(&row.structure.position_name_snapshot)
            .push_bind(&row.structure.position_display_snapshot)
            .push_bind(&row.structure.shift_seed_key_snapshot)
            .push_bind(&row.structure.shift_name_snapshot)
            .push_bind(&row.structure.shift_display_snapshot)
            .push_bind(&row.structure.shift_start_snapshot)
            .push_bind(&row.structure.shift_end_snapshot)
            .push_bind(row.structure.shift_category_snapshot)
            .push_bind(&row.structure.shift_color_snapshot)
            .push_bind(row.structure.shift_lunch_minutes_snapshot)
            .push_bind(row.structure.shift_paid_minutes_snapshot)
            .push_bind(row.structure.shift_recovery_snapshot)
            .push_bind(row.structure.shift_night_snapshot)
            .push_bind(&row.structure.holiday_id)
            .push_bind(&row.structure.holiday_seed_key_snapshot)
            .push_bind(&row.structure.holiday_name_snapshot)
            .push_bind(row.structure.holiday_set_snapshot)
            .push_bind(row.structure.holiday_coverage_behavior_snapshot)
            .push_bind(&row.editable.assigned_employee_id)
            .push_bind(&row.editable.employee_first_name_snapshot)
            .push_bind(&row.editable.employee_last_name_snapshot)
            .push_bind(&row.editable.employee_display_name_snapshot)
            .push_bind(row.editable.locked)
            .push_bind(row.editable.open_shift)
            .push_bind(row.editable.manually_edited)
            .push_bind(row.editable.assignment_source)
            .push_bind(&row.editable.notes)
            .push_bind(&row.created_at)
            .push_bind(&row.updated_at)
            .push_bind(row.revision);
    });
    query.build().execute(&mut **tx).await?;
    Ok(())
}

pub struct PlannedAssignment {
    pub slot: ValidatedCoverageSlot,
    pub employee: Option<GeneratedEmployee>,
}
pub struct GeneratedSchedulePlan {
    pub name: String,
    pub start_date: String,
    pub end_date: String,
    pub notes: Option<String>,
    pub snapshot: GenerationSettingsSnapshot,
    pub assignments: Vec<PlannedAssignment>,
    /// Extra shifts beyond the coverage plan, such as imported Project days.
    pub extras: Vec<PlannedAssignment>,
}
/// Internal storage seam for schedule generation (not a public empty-schedule creator).
/// The caller holds the process gate and immediate transaction. Persist the whole
/// preflighted plan, verify count, and leave the single commit to that caller.
pub async fn store_generated_plan(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    plan: GeneratedSchedulePlan,
) -> AppResult<Schedule> {
    store_plan(tx, clock, plan, AssignmentSource::Generated).await
}

/// The import checks its shifts as manual edits, so filled shifts are stored
/// as manual. Open slots stay generated.
pub(crate) async fn store_imported_plan(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    plan: GeneratedSchedulePlan,
) -> AppResult<Schedule> {
    store_plan(tx, clock, plan, AssignmentSource::Manual).await
}

async fn store_plan(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    plan: GeneratedSchedulePlan,
    source: AssignmentSource,
) -> AppResult<Schedule> {
    let name = normalize_required_text(&plan.name)?;
    let notes = normalize_optional_notes(plan.notes)?;
    let start = LocalDate::parse(&plan.start_date)?;
    let end = LocalDate::parse(&plan.end_date)?;
    if start > end
        || end.days_since(start) >= crate::local_values::SCHEDULE_DAY_LIMIT as i64
        || plan.assignments.is_empty()
        || plan.assignments.len() + plan.extras.len() > ASSIGNMENT_LIMIT
        || plan.assignments.len() != plan.snapshot.expected_assignment_count as usize
    {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "A schedule requires a complete nonempty coverage plan matching its captured slot count and at most 370 days.",
        ));
    }
    let timestamp = clock_timestamp(clock)?;
    let schedule = Schedule {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        start_date: start.format(),
        end_date: end.format(),
        status: schedules::ScheduleStatus::Draft,
        notes,
        generation_settings_snapshot: plan.snapshot.canonical_json()?,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        archived_at: None,
        revision: 1,
        finalized_once: false,
        published_on: None,
    };
    let mut dates = BTreeSet::new();
    let mut groups = std::collections::BTreeMap::<(&str, &str), (i64, BTreeSet<i64>)>::new();
    for assignment in plan.assignments.iter().chain(&plan.extras) {
        let s = &assignment.slot.structure;
        let selected = plan
            .snapshot
            .selected_coverage_by_date
            .get(&s.schedule_date)
            .ok_or_else(invalid)?;
        if selected.id != s.coverage_template_id
            || selected.seed_key != s.coverage_template_seed_key_snapshot
            || selected.revision != assignment.slot.coverage_revision
        {
            return Err(invalid());
        }
        let Some(item) = &s.coverage_item_id else {
            continue;
        };
        dates.insert(s.schedule_date.as_str());
        let group = groups
            .entry((&s.schedule_date, item))
            .or_insert((s.coverage_required_count_snapshot, BTreeSet::new()));
        if group.0 != s.coverage_required_count_snapshot
            || !group.1.insert(s.coverage_slot_index_snapshot)
        {
            return Err(invalid());
        }
    }
    if dates.len() as i64 != end.days_since(start) + 1
        || plan.snapshot.selected_coverage_by_date.len() != dates.len()
        || plan
            .assignments
            .iter()
            .any(|a| a.slot.structure.coverage_item_id.is_none())
        || plan
            .extras
            .iter()
            .any(|a| a.slot.structure.coverage_item_id.is_some())
        || groups
            .values()
            .any(|(count, slots)| slots.len() as i64 != *count)
    {
        return Err(invalid());
    }
    sqlx::query("INSERT INTO schedules (id,name,start_date,end_date,status,notes,generation_settings_snapshot,created_at,updated_at,revision) VALUES (?,?,?,?,'draft',?,?,?,?,1)")
        .bind(&schedule.id).bind(&schedule.name).bind(&schedule.start_date).bind(&schedule.end_date).bind(&schedule.notes)
        .bind(&schedule.generation_settings_snapshot).bind(&schedule.created_at).bind(&schedule.updated_at).execute(&mut **tx).await?;
    // generated_row validates every complete row before its batch is written.
    // A failure in any batch rolls back the schedule with the caller's transaction.
    let expected = plan.assignments.len() + plan.extras.len();
    let mut batch = Vec::with_capacity(INSERT_BATCH);
    for assignment in plan.assignments.into_iter().chain(plan.extras) {
        batch.push(generated_row(&schedule, assignment, source)?);
        if batch.len() == INSERT_BATCH {
            insert_assignments(tx, &batch).await?;
            batch.clear();
        }
    }
    if !batch.is_empty() {
        insert_assignments(tx, &batch).await?;
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
            .bind(&schedule.id)
            .fetch_one(&mut **tx)
            .await?;
    if count != expected as i64 {
        return Err(invalid());
    }
    Ok(schedule)
}
