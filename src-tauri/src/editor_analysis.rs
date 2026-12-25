//! One bounded replacement view for candidate reads, edits and assignment replay.
use crate::{
    employees::{ActiveStatus, Employee, RulePeriod},
    entry_intervals::touched_days,
    error::{AppError, AppResult, DIAGNOSTIC_LIMIT, ErrorCode},
    generation::{self, ExclusionReason, Workload},
    generation_inputs::{PlannedSlot, Policy, RuleInputs, add, arithmetic_error},
    generation_snapshot::ASSIGNMENT_LIMIT,
    holidays::{self, HolidaySet},
    local_values::{
        ExpandedIntervalBudget, LocalDate, LocalDateTime, LocalInterval, SourceRowBudget,
        input_limit_error,
    },
    schedule_assignments::{Assignment, ReviewAssignment, ValidatedCoverageSlot},
    schedule_sources::{self, RuleSourceIds, json_ids},
    schedules::Schedule,
    scheduling_rules::RuleSources,
    settings::{self, SettingView},
};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{FromRow, Sqlite, Transaction};
use std::collections::BTreeMap;

mod findings;
use findings::{import_warning_codes, needs_confirmation};

pub(crate) fn editor_error(mut e: AppError) -> AppError {
    if matches!(e.code, ErrorCode::InputLimitExceeded) {
        e.code = ErrorCode::CandidateInputLimitExceeded;
    }
    e
}
pub(crate) fn output_limit(observed: usize) -> AppError {
    let mut e = input_limit_error("diagnostics", DIAGNOSTIC_LIMIT, observed);
    e.code = ErrorCode::EditorOutputLimitExceeded;
    e
}
/// The reason's serialized snake_case name, used as its finding code.
fn reason_code(reason: ExclusionReason) -> AppResult<String> {
    Ok(serde_json::to_value(reason)
        .map_err(|_| arithmetic_error())?
        .as_str()
        .ok_or_else(arithmetic_error)?
        .to_string())
}
#[derive(Clone, Serialize)]
pub struct Finding {
    pub code: String,
    pub warning_id: String,
    pub context: Value,
    pub source_ids: Vec<String>,
    pub omitted_source_id_count: usize,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateStatus {
    #[default]
    Eligible,
    Blocked,
    RequiresConfirmation,
}
#[derive(Clone, Serialize)]
pub struct Projection {
    pub employee_id: String,
    pub metric: &'static str,
    pub period_start: String,
    pub period_end_exclusive: String,
    pub complete: bool,
    pub before: i64,
    pub after: i64,
    pub required: Option<i64>,
    pub shortfall_before: i64,
    pub shortfall_after: i64,
}
impl Projection {
    fn worsens_minimum(&self) -> bool {
        self.complete && self.shortfall_after > self.shortfall_before
    }
}

// Edits build workloads without the slot. PTO previews reuse the intact
// workload across all affected shifts, considering each removal separately.
// Each names slots by index, so paid minutes can leave out the slot itself.
enum MinimumChange {
    Assign,
    RemoveVacated { replacement: Option<usize> },
    RemoveIncluded,
}

#[derive(Clone, Default, Serialize)]
pub struct Analysis {
    pub status: CandidateStatus,
    pub blockers: Vec<Finding>,
    pub warnings: Vec<Finding>,
    pub projected_paid_minutes: i64,
    pub projected_assignment_count: i64,
    pub weekly_paid_minutes: i64,
    pub weekly_overtime_minutes: i64,
    /// Paid minutes the shift adds to the person's workweek, after time it
    /// shares with their other shifts. The sheet subtracts it from
    /// `weekly_paid_minutes` to show the week before the change.
    pub added_paid_minutes: i64,
    pub workweek_start: Option<String>,
    pub workweek_end_exclusive: Option<String>,
    pub workweek_complete: bool,
    pub source_paid_minutes: Option<i64>,
    pub source_assignment_count: Option<i64>,
    pub minimum: Option<Projection>,
    pub source_minimum: Option<Projection>,
}
impl Analysis {
    fn finish(mut self) -> AppResult<Self> {
        let count = add(self.blockers.len() as i64, self.warnings.len() as i64)?;
        if count > DIAGNOSTIC_LIMIT as i64 {
            return Err(output_limit(count as usize));
        }
        self.blockers
            .sort_by(|a, b| (&a.code, &a.warning_id).cmp(&(&b.code, &b.warning_id)));
        self.warnings
            .sort_by(|a, b| (&a.code, &a.warning_id).cmp(&(&b.code, &b.warning_id)));
        self.status = if !self.blockers.is_empty() {
            CandidateStatus::Blocked
        } else if !self.warnings.is_empty() {
            CandidateStatus::RequiresConfirmation
        } else {
            CandidateStatus::Eligible
        };
        Ok(self)
    }
}
const SOURCE_MINIMUM: &str = "source_employee_minimum_shortfall_worsened";

// Owned physical sources. Candidate reads release their transaction before build/evaluate.
pub(crate) struct Sources {
    rows: Vec<Assignment>,
    targets: Vec<usize>,
    employees: Vec<Employee>,
    settings: Vec<SettingView>,
    rule_sources: RuleSources,
    source_count: usize,
    sql_read_count: i64,
}
/// Every shift of a draft with everyone who may take one, for a rebuild.
pub(crate) struct Roster {
    pub rules: RuleInputs,
    pub rows: Vec<ReviewAssignment>,
    pub source_count: usize,
    pub sql_read_count: i64,
    pub expanded_count: usize,
}
pub(crate) async fn load_roster(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
) -> AppResult<Sources> {
    let sources = load(tx, schedule, |rows| Ok((0..rows.len()).collect())).await?;
    if sources.rows.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "This schedule has no shifts to rebuild.",
        ));
    }
    Ok(sources)
}
pub(crate) async fn load_change(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    first: &str,
    partner: Option<&str>,
) -> AppResult<Sources> {
    // Retain the requested order even if the swap partner occurs earlier.
    load(tx, schedule, |rows| {
        std::iter::once(first)
            .chain(partner)
            .map(|id| {
                rows.iter().position(|row| row.id == id).ok_or_else(|| {
                    AppError::new(
                        ErrorCode::NotFound,
                        "Select an assignment in this schedule.",
                    )
                })
            })
            .collect()
    })
    .await
}

pub(crate) async fn load_pto(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    slots: &std::collections::BTreeSet<String>,
) -> AppResult<Sources> {
    load(tx, schedule, |rows| {
        Ok(rows
            .iter()
            .enumerate()
            .filter_map(|(i, row)| slots.contains(&row.id).then_some(i))
            .collect())
    })
    .await
}

/// Every staffed shift, for reviewing a schedule that was just imported.
pub(crate) async fn load_assigned(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
) -> AppResult<Sources> {
    load(tx, schedule, |rows| {
        Ok(rows
            .iter()
            .enumerate()
            .filter_map(|(i, row)| row.editable.assigned_employee_id.is_some().then_some(i))
            .collect())
    })
    .await
}

async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    select: impl FnOnce(&[Assignment]) -> AppResult<Vec<usize>>,
) -> AppResult<Sources> {
    let start = LocalDate::parse(&schedule.start_date)?;
    let end = LocalDate::parse(&schedule.end_date)?;
    let days = end.days_since(start) + 1;
    if days > crate::local_values::SCHEDULE_DAY_LIMIT as i64 {
        return Err(input_limit_error(
            "schedule_days",
            crate::local_values::SCHEDULE_DAY_LIMIT,
            days as usize,
        ));
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
            .bind(&schedule.id)
            .fetch_one(&mut **tx)
            .await?;
    if count > ASSIGNMENT_LIMIT as i64 {
        return Err(input_limit_error(
            "assignments",
            ASSIGNMENT_LIMIT,
            count as usize,
        ));
    }
    // Extra shifts can share a day, slot and start. An import is checked in this
    // order twice and must give one result, so the random row id comes last.
    let rows = sqlx::query_as::<_, Assignment>("SELECT * FROM schedule_assignments WHERE schedule_id=? ORDER BY schedule_date,coverage_sort_order_snapshot,coverage_slot_index_snapshot,actual_start_datetime,shift_position_id,shift_template_id,coverage_item_id,assigned_employee_id,id").bind(&schedule.id).fetch_all(&mut **tx).await?;
    // Check each distinct retained ID once using the rows already loaded for
    // analysis. Archived or subsequently edited sources are still valid.
    let shift_ids = json_ids(rows.iter().map(|r| r.structure.shift_template_id.as_str()))?;
    let position_ids = json_ids(rows.iter().map(|r| r.structure.shift_position_id.as_str()))?;
    let missing: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM json_each(?) j LEFT JOIN coverage_templates t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN coverage_template_items t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN shift_positions t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN shift_templates t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN holidays t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN employees t ON t.id=j.value WHERE t.id IS NULL
        )",
    )
    .bind(json_ids(rows.iter().map(|r| r.structure.coverage_template_id.as_str()))?)
    .bind(json_ids(rows.iter().filter_map(|r| r.structure.coverage_item_id.as_deref()))?)
    .bind(&position_ids)
    .bind(&shift_ids)
    .bind(json_ids(rows.iter().filter_map(|r| r.structure.holiday_id.as_deref()))?)
    .bind(json_ids(rows.iter().filter_map(|r| r.editable.assigned_employee_id.as_deref()))?)
    .fetch_one(&mut **tx)
    .await?;
    if missing {
        return Err(AppError::new(
            ErrorCode::InvalidAssignment,
            "An assignment's retained source is missing.",
        ));
    }
    let employee_rows = schedule_sources::analysis_employee_rows(tx, Some(&schedule.id)).await?;
    let employees = employee_rows
        .iter()
        .map(Employee::from_row)
        .collect::<Result<Vec<_>, _>>()?;
    // Corrupt active rule data cannot produce an eligibility claim. Inactive sources
    // can be safely removed and do not contribute source-minimum warnings.
    for (e, row) in employees.iter().zip(&employee_rows) {
        if active(e) {
            schedule_sources::verify_employee_row(e, row)?;
        }
    }
    let settings = settings::read_in_transaction(tx).await?;
    // Verify all retained records above and keep the full workload. Only the
    // selected shifts consume rule rows and interval expansion budget.
    let targets = select(&rows)?;
    let mut sources = Sources {
        rows,
        targets,
        employees,
        settings,
        rule_sources: RuleSources::default(),
        source_count: 0,
        sql_read_count: 0,
    };
    if sources.targets.is_empty() {
        return Ok(sources);
    }
    let selected = || sources.targets.iter().map(|&i| &sources.rows[i].structure);
    let first = selected()
        .map(|r| &r.actual_start_datetime)
        .min()
        .ok_or_else(arithmetic_error)?;
    let last = selected()
        .map(|r| &r.actual_end_datetime)
        .max()
        .ok_or_else(arithmetic_error)?;
    let (first, last) = touched_days(LocalInterval::new(
        LocalDateTime::parse(first)?,
        LocalDateTime::parse(last)?,
    )?)?;
    // A recurring restriction or leave starting the previous night can carry in.
    let first = first.subtract_days(1)?;
    let shift_ids = json_ids(selected().map(|r| r.shift_template_id.as_str()))?;
    let position_ids = json_ids(selected().map(|r| r.shift_position_id.as_str()))?;
    let ids = json_ids(
        sources
            .employees
            .iter()
            .filter(|e| active(e))
            .map(|e| e.id.as_str()),
    )?;
    let mut budget = SourceRowBudget::default();
    // The count, shifts, retained links, employees and settings above.
    let mut reads = 5;
    sources.rule_sources = schedule_sources::load_rule_sources(
        tx,
        &mut budget,
        &mut reads,
        first,
        last,
        RuleSourceIds {
            employees: &ids,
            templates: &shift_ids,
            positions: &position_ids,
        },
    )
    .await?;
    sources.source_count = budget.count;
    sources.sql_read_count = reads;
    Ok(sources)
}
/// One imported shift's rule review: hard-rule codes that keep it off the
/// schedule, or warning codes for a shift that stays.
pub(crate) struct ImportCheck {
    pub id: String,
    pub blocked: Vec<String>,
    pub warnings: Vec<&'static str>,
}
pub(crate) fn active(e: &Employee) -> bool {
    e.archived_at.is_none() && e.data.active_status == ActiveStatus::Active
}
pub(crate) struct Replacement {
    pub rules: RuleInputs,
    schedule_id: String,
    rows: Vec<ReviewAssignment>,
    pub settings_revisions: BTreeMap<String, i64>,
    workloads: BTreeMap<String, Workload>,
    targets: Vec<usize>,
    index: usize,
    start: LocalDate,
    end: LocalDate,
    expanded_count: usize,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShortfallRequest {
    schedule_id: String,
    expected_revision: i64,
    employee_ids: std::collections::BTreeSet<String>,
    period_start: String,
    period_end_exclusive: String,
    offset: usize,
}

#[derive(Serialize)]
pub struct Opening {
    employee_id: String,
    assignment_id: String,
    status: CandidateStatus,
    remaining: i64,
}

#[derive(Serialize)]
pub struct ShortfallPage {
    total: usize,
    checked: usize,
    matches: Vec<Opening>,
}

/// No slot in this review has an incumbent. All can share one workload,
/// restriction index and availability expansion, without simulating a save.
pub async fn shortfall_matches(
    pool: &sqlx::SqlitePool,
    request: ShortfallRequest,
) -> AppResult<ShortfallPage> {
    let first = LocalDate::parse(&request.period_start)?;
    let until = LocalDate::parse(&request.period_end_exclusive)?;
    let count = request.employee_ids.len();
    if count == 0 || count > DIAGNOSTIC_LIMIT || !matches!(until.days_since(first), 7 | 14) {
        return Err(AppError::new(
            ErrorCode::InvalidInterval,
            "Choose a minimum period from the current rule check.",
        ));
    }
    let mut tx = pool.begin().await?;
    let schedule = crate::schedules::read_schedule(&mut tx, &request.schedule_id).await?;
    crate::schedules::require_draft(&schedule)?;
    crate::metadata::check_revision(&schedule.id, schedule.revision, request.expected_revision)?;
    let page_size = (DIAGNOSTIC_LIMIT / count).min(32);
    let mut total = 0;
    let sources = load(&mut tx, &schedule, |rows| {
        let mut targets = Vec::with_capacity(page_size);
        for (index, a) in rows.iter().enumerate() {
            if a.editable.open_shift
                && a.editable.assigned_employee_id.is_none()
                && !a.editable.locked
                && a.structure.schedule_date >= request.period_start
                && a.structure.schedule_date < request.period_end_exclusive
            {
                if total >= request.offset && targets.len() < page_size {
                    targets.push(index);
                }
                total += 1;
            }
        }
        Ok(targets)
    })
    .await
    .map_err(editor_error)?;
    tx.rollback().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut page = ShortfallPage {
            total,
            checked: 0,
            matches: Vec::new(),
        };
        if sources.targets.is_empty() {
            return Ok(page);
        }
        let review = sources.build_review(&schedule, false)?;
        let staff: Vec<_> = request
            .employee_ids
            .iter()
            .filter_map(|id| review.employee_index(id))
            .collect();
        let empty = Workload::default();
        for &index in &review.targets {
            page.checked += 1;
            for &employee_index in &staff {
                let employee = &review.rules.employees[employee_index];
                let Some(p) = review.minimum(employee, index, MinimumChange::Assign)? else {
                    continue;
                };
                if !p.complete
                    || p.period_start != request.period_start
                    || p.period_end_exclusive != request.period_end_exclusive
                    || p.shortfall_after >= p.shortfall_before
                {
                    continue;
                }
                let state = review.workloads.get(&employee.id).unwrap_or(&empty);
                let candidate = match generation::evaluate(
                    &review.rules,
                    state,
                    index,
                    employee_index,
                    review.start,
                    review.end,
                    generation::EvaluationMode::Manual,
                ) {
                    Err(e) if matches!(e.code, ErrorCode::TwoWeekAnchorRequired) => continue,
                    Err(e) => return Err(e),
                    Ok(Err(_)) => return Err(arithmetic_error()),
                    Ok(Ok(candidate)) => candidate,
                };
                if !candidate.exclusions.is_empty() {
                    continue;
                }
                page.matches.push(Opening {
                    employee_id: employee.id.clone(),
                    assignment_id: review.rows[index].id.clone(),
                    status: if needs_confirmation(&candidate) {
                        CandidateStatus::RequiresConfirmation
                    } else {
                        CandidateStatus::Eligible
                    },
                    remaining: p.shortfall_after,
                });
            }
        }
        Ok(page)
    })
    .await
    .map_err(|_| {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Open shift review could not complete.",
        )
    })?
    .map_err(editor_error)
}
type PtoOptions = BTreeMap<String, Vec<(std::sync::Arc<str>, bool)>>;
impl Sources {
    pub(crate) fn active_staff_count(&self) -> usize {
        self.employees.iter().filter(|e| active(e)).count()
    }

    pub(crate) fn pto_cost(&self) -> usize {
        self.employees.len().saturating_mul(self.targets.len())
    }

    /// Each affected slot belongs to the same absent person. Keeping that
    /// person's workload intact cannot affect any other employee's eligibility.
    /// Reuse the editor's indexes once per roster, including for read-only finals.
    pub(crate) fn pto_options(
        mut self,
        schedule: &Schedule,
        edited_id: Option<&str>,
    ) -> AppResult<PtoOptions> {
        // Moving leave to another person frees the original employee. The
        // proposed employee is already excluded as the owner of each target.
        if let Some(id) = edited_id {
            self.rule_sources.pto.retain(|entry| entry.id != id);
        }
        if self.targets.is_empty() {
            return Ok(BTreeMap::new());
        }
        let review = self.build_review(schedule, false)?;
        let staff: Vec<_> = review
            .rules
            .employees
            .iter()
            .enumerate()
            .filter(|(_, e)| active(e))
            .map(|(index, e)| (index, std::sync::Arc::<str>::from(e.id.as_str())))
            .collect();
        let mut result = BTreeMap::new();
        let empty = Workload::default();
        for &index in &review.targets {
            let row = &review.rows[index];
            let source_review = match row
                .assigned_employee_id
                .as_deref()
                .and_then(|id| review.employee_index(id))
            {
                Some(source) => review
                    .minimum(
                        &review.rules.employees[source],
                        index,
                        MinimumChange::RemoveIncluded,
                    )?
                    .is_some_and(|p| p.worsens_minimum()),
                None => false,
            };
            let mut options = Vec::new();
            for (employee, id) in &staff {
                if row.assigned_employee_id.as_deref() == Some(id.as_ref()) {
                    continue;
                }
                let state = review.workloads.get(id.as_ref()).unwrap_or(&empty);
                let Ok(candidate) = generation::evaluate(
                    &review.rules,
                    state,
                    index,
                    *employee,
                    review.start,
                    review.end,
                    generation::EvaluationMode::Manual,
                )?
                else {
                    continue;
                };
                // Cover a call-off excludes overlaps even when the general
                // editor would allow the manager to acknowledge one.
                if !candidate.exclusions.is_empty()
                    || candidate
                        .overrides
                        .contains(&ExclusionReason::EmployeeAssignmentOverlap)
                {
                    continue;
                }
                options.push((id.clone(), needs_confirmation(&candidate)));
            }
            if source_review {
                // Keep candidates without additional warnings first in the short preview.
                options.sort_by_key(|(_, review)| *review);
                for (_, review_needed) in &mut options {
                    *review_needed = true;
                }
            }
            result.insert(row.id.clone(), options);
        }
        Ok(result)
    }

    pub fn build(self, schedule: &Schedule) -> AppResult<Replacement> {
        self.build_review(schedule, true)
    }
    pub(crate) fn build_roster(self, schedule: &Schedule) -> AppResult<Roster> {
        let (source_count, sql_read_count) = (self.source_count, self.sql_read_count);
        let review = self.build(schedule)?;
        Ok(Roster {
            rules: review.rules,
            rows: review.rows,
            source_count,
            sql_read_count,
            expanded_count: review.expanded_count,
        })
    }

    /// Apply the same manual eligibility checks as individual edits, without
    /// reloading the roster for each shift. Skipped shifts keep their holder
    /// and lock. Openings release their workload before replacements are tried.
    pub(crate) fn plan_snapshot(
        self,
        schedule: &Schedule,
        mut wanted: BTreeMap<String, Option<String>>,
    ) -> AppResult<BTreeMap<String, Option<String>>> {
        let mut review = self.build_review(schedule, false)?;
        let mut targets = std::mem::take(&mut review.targets);
        targets.retain(|&i| wanted.contains_key(&review.rows[i].id));
        if targets.len() != wanted.len() {
            return Err(AppError::new(
                ErrorCode::NotFound,
                "A snapshot shift is no longer in this draft.",
            ));
        }
        targets.sort_by_key(|&i| wanted[&review.rows[i].id].is_some());
        for index in targets {
            let row = &mut review.rows[index];
            let id = row.id.clone();
            let target = wanted[&id].as_deref();
            if row.assigned_employee_id.as_deref() == target {
                wanted.remove(&id);
                continue;
            }
            let previous = row.assigned_employee_id.clone();
            // The restore dialog explicitly confirms unlocking changed rows.
            row.locked = false;
            review.index = index;
            let slot = &review.rules.slots[index];
            if let Some(person) = &previous {
                review
                    .workloads
                    .get_mut(person)
                    .ok_or_else(arithmetic_error)?
                    .unselect(slot, index)?;
            }
            let analysis = review.evaluate(target, "replace_assignment")?;
            let accepted = !matches!(analysis.status, CandidateStatus::Blocked);
            if let Some(person) = if accepted {
                target
            } else {
                previous.as_deref()
            } {
                review
                    .workloads
                    .entry(person.to_owned())
                    .or_default()
                    .select(slot, index)?;
            }
            if !accepted {
                wanted.remove(&id);
            }
        }
        Ok(wanted)
    }

    /// Check imported shifts one at a time in schedule order, as if a manager
    /// had entered each one. A shift a hard rule blocks is not counted towards
    /// the person's later shifts.
    pub(crate) fn review_import(self, schedule: &Schedule) -> AppResult<Vec<ImportCheck>> {
        if self.targets.is_empty() {
            return Ok(Vec::new());
        }
        let mut review = self.build_review(schedule, true)?;
        let targets = std::mem::take(&mut review.targets);
        let mut checks = Vec::with_capacity(targets.len());
        for index in targets {
            let row = &review.rows[index];
            let mut check = ImportCheck {
                id: row.id.clone(),
                blocked: Vec::new(),
                warnings: Vec::new(),
            };
            let Some(target) = row.assigned_employee_id.clone() else {
                continue;
            };
            let Some(employee) = review
                .employee_index(&target)
                .filter(|&i| active(&review.rules.employees[i]))
            else {
                check.blocked.push("employee_ineligible".to_string());
                checks.push(check);
                continue;
            };
            let state = review.workloads.entry(target).or_default();
            match generation::evaluate(
                &review.rules,
                state,
                index,
                employee,
                review.start,
                review.end,
                generation::EvaluationMode::Manual,
            ) {
                Err(e) if matches!(e.code, ErrorCode::TwoWeekAnchorRequired) => check
                    .blocked
                    .push("candidate_eligibility_data_incomplete".to_string()),
                Err(e) => return Err(e),
                Ok(Err(_)) => return Err(arithmetic_error()),
                Ok(Ok(candidate)) if !candidate.exclusions.is_empty() => {
                    for &reason in &candidate.exclusions {
                        check.blocked.push(reason_code(reason)?);
                    }
                }
                Ok(Ok(candidate)) => {
                    check.warnings = import_warning_codes(&candidate);
                    state.select(&review.rules.slots[index], index)?;
                }
            }
            checks.push(check);
        }
        Ok(checks)
    }

    fn build_review(self, schedule: &Schedule, vacate_targets: bool) -> AppResult<Replacement> {
        let targets = &self.targets;
        let index = *targets.first().ok_or_else(arithmetic_error)?;
        let policy = Policy::from_settings(&self.settings)?;
        let start = LocalDate::parse(&schedule.start_date)?;
        let end = LocalDate::parse(&schedule.end_date)?;
        let mut slots = Vec::with_capacity(self.rows.len());
        let mut periods = BTreeMap::new();
        // Keep the assignment and its slot at the same index. Move the large
        // structural snapshot once and release notes, names and metadata.
        let mut rows = Vec::with_capacity(self.rows.len());
        for row in self.rows {
            let (slot, date, interval, assignment) =
                ValidatedCoverageSlot::from_assignment(row, schedule)?;
            rows.push(assignment);
            let (week, two_week) = match periods.entry(date) {
                std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
                std::collections::btree_map::Entry::Vacant(entry) => *entry.insert((
                    policy.period(date, RulePeriod::Week)?,
                    policy
                        .anchor
                        .map(|_| policy.period(date, RulePeriod::TwoWeek))
                        .transpose()?,
                )),
            };
            let holiday_group = match slot.structure().holiday_set_snapshot {
                None | Some(HolidaySet::None) => None,
                // Both years are already validated (LocalDate, settings), so this
                // cannot fail; it only reuses the canonical parity mapping.
                Some(set) => holidays::rotation_for_year(date.year(), policy.holiday_year)?
                    .required_group(set),
            };
            slots.push(PlannedSlot {
                slot,
                date,
                interval,
                week,
                two_week,
                holiday_group,
            });
        }
        // Rest, minimums and workload need the full roster. Only the shifts
        // being evaluated need recurring restrictions, availability and PTO.
        // The indexes include the previous night for each such interval.
        let mut windows: Vec<_> = targets.iter().map(|&i| slots[i].interval).collect();
        // Adjacent slots of the same shift have identical analysis windows.
        windows.dedup_by_key(|i| (i.start(), i.end()));
        let mut expanded = ExpandedIntervalBudget::default();
        let mut indexes = self.rule_sources.into_indexes(&windows, &mut expanded)?;
        indexes.set_shifts.plan(&slots);
        let mut vacated = vec![false; rows.len()];
        if vacate_targets {
            for &i in targets {
                vacated[i] = true;
            }
        }
        let mut workloads = BTreeMap::<String, Workload>::new();
        for (i, row) in rows.iter().enumerate() {
            if !vacated[i]
                && let Some(id) = &row.assigned_employee_id
            {
                workloads
                    .entry(id.clone())
                    .or_default()
                    .select(&slots[i], i)?;
            }
        }
        Ok(Replacement {
            rules: RuleInputs {
                employees: self.employees,
                slots,
                policy,
                indexes,
            },
            schedule_id: schedule.id.clone(),
            rows,
            targets: self.targets,
            settings_revisions: self
                .settings
                .into_iter()
                .filter(|s| crate::generation_snapshot::SNAPSHOT_SETTINGS.contains(&s.key))
                .map(|s| (s.key.to_string(), s.revision))
                .collect(),
            workloads,
            index,
            start,
            end,
            expanded_count: expanded.count,
        })
    }
}
impl Replacement {
    // load() reads all retained employees in binary ID order.
    fn employee_index(&self, id: &str) -> Option<usize> {
        self.rules
            .employees
            .binary_search_by(|e| e.id.as_str().cmp(id))
            .ok()
    }

    fn minimum(
        &self,
        employee: &Employee,
        index: usize,
        change: MinimumChange,
    ) -> AppResult<Option<Projection>> {
        let slot = &self.rules.slots[index];
        let e = &employee.data;
        if !active(employee) || e.minimum_period == RulePeriod::None {
            return Ok(None);
        }
        if e.minimum_period == RulePeriod::TwoWeek && self.rules.policy.anchor.is_none() {
            return Ok(None);
        }
        let period = slot.period(e.minimum_period)?;
        let empty = Workload::default();
        let state = self.workloads.get(&employee.id).unwrap_or(&empty);
        let total = state.total(slot, e.minimum_period)?;
        let (metric, amount, delta, required) = if let Some(required) = e.minimum_paid_minutes {
            (
                "paid_minutes",
                total.paid,
                state.paid(slot, index)?.of(e.minimum_period),
                required,
            )
        } else {
            (
                "assignment_count",
                total.assignments,
                1,
                e.minimum_assignment_count.ok_or_else(arithmetic_error)?,
            )
        };
        let (before, after) = match change {
            MinimumChange::Assign => (amount, add(amount, delta)?),
            MinimumChange::RemoveVacated { replacement } => {
                // Swap workloads omit both slots. Credit the gained shift only
                // when it contributes to the same weekly or two-week minimum.
                let after = if let Some(other) = replacement
                    && self.rules.slots[other].period(e.minimum_period)?.start == period.start
                {
                    let credit = if e.minimum_paid_minutes.is_some() {
                        state
                            .paid(&self.rules.slots[other], other)?
                            .of(e.minimum_period)
                    } else {
                        1
                    };
                    add(amount, credit)?
                } else {
                    amount
                };
                (add(amount, delta)?, after)
            }
            MinimumChange::RemoveIncluded => (
                amount,
                amount.checked_sub(delta).ok_or_else(arithmetic_error)?,
            ),
        };
        Ok(Some(Projection {
            employee_id: employee.id.clone(),
            metric,
            period_start: period.start.format(),
            period_end_exclusive: period.end_exclusive.format(),
            complete: period.complete_in(self.start, self.end),
            before,
            after,
            required: Some(required),
            shortfall_before: required
                .checked_sub(before)
                .ok_or_else(arithmetic_error)?
                .max(0),
            shortfall_after: required
                .checked_sub(after)
                .ok_or_else(arithmetic_error)?
                .max(0),
        }))
    }
    pub fn evaluate(&self, target: Option<&str>, operation: &str) -> AppResult<Analysis> {
        let row = &self.rows[self.index];
        let mut result = Analysis::default();
        let same = row.assigned_employee_id.as_deref() == target;
        if row.locked && !same {
            result.blockers.push(self.finding(
                operation,
                "assignment_locked",
                target,
                json!({"assignment_id": row.id}),
                None,
            )?);
        }
        if !same
            && let Some(source) = row
                .assigned_employee_id
                .as_ref()
                .and_then(|id| self.employee_index(id).map(|i| &self.rules.employees[i]))
        {
            let empty = Workload::default();
            let state = self.workloads.get(&source.id).unwrap_or(&empty);
            result.source_paid_minutes = Some(state.whole.paid);
            result.source_assignment_count = Some(state.whole.assignments);
            result.source_minimum = self.minimum(
                source,
                self.index,
                MinimumChange::RemoveVacated { replacement: None },
            )?;
            if let Some(p) = &result.source_minimum
                && p.worsens_minimum()
            {
                result.warnings.push(self.finding(
                    operation,
                    SOURCE_MINIMUM,
                    target,
                    serde_json::to_value(p).map_err(|_| arithmetic_error())?,
                    None,
                )?);
            }
        }
        if let Some(target) = target {
            self.evaluate_target(target, operation, same, None, &mut result)?;
        }
        result.finish()
    }

    /// Paid minutes the person has in the slot's period before the change. The
    /// workloads leave out a shift they give up for this one.
    fn paid_before(
        &self,
        state: &Workload,
        gives_up: Option<usize>,
        period: RulePeriod,
    ) -> AppResult<i64> {
        let slot = &self.rules.slots[self.index];
        let paid = state.total(slot, period)?.paid;
        if let Some(index) = gives_up {
            let lost = &self.rules.slots[index];
            if lost.period(period)?.start == slot.period(period)?.start {
                return add(paid, state.paid(lost, index)?.of(period));
            }
        }
        Ok(paid)
    }

    fn evaluate_target(
        &self,
        target: &str,
        operation: &str,
        same: bool,
        gives_up: Option<usize>,
        result: &mut Analysis,
    ) -> AppResult<()> {
        let Some(employee_index) = self
            .employee_index(target)
            .filter(|&i| active(&self.rules.employees[i]))
        else {
            result.blockers.push(self.finding(
                operation,
                "employee_ineligible",
                Some(target),
                json!({"employee_id":target}),
                None,
            )?);
            return Ok(());
        };
        let slot = &self.rules.slots[self.index];
        let employee = &self.rules.employees[employee_index];
        let empty = Workload::default();
        let state = self.workloads.get(target).unwrap_or(&empty);
        // Time shared with another of the person's shifts is paid once.
        let added = state.paid(slot, self.index)?;
        let whole = state.whole.projected(added.whole)?;
        let week = state.total(slot, RulePeriod::Week)?.projected(added.week)?;
        result.projected_paid_minutes = whole.paid;
        result.projected_assignment_count = whole.assignments;
        result.weekly_paid_minutes = week.paid;
        result.added_paid_minutes = added.week;
        result.workweek_start = Some(slot.week.start.format());
        result.workweek_end_exclusive = Some(slot.week.end_exclusive.format());
        result.workweek_complete = slot.week.complete_in(self.start, self.end);
        result.weekly_overtime_minutes = week
            .paid
            .checked_sub(self.rules.policy.overtime)
            .ok_or_else(arithmetic_error)?
            .max(0);
        result.minimum = self.minimum(employee, self.index, MinimumChange::Assign)?;
        if same {
            if let Some(minimum) = &mut result.minimum {
                minimum.before = minimum.after;
                minimum.shortfall_before = minimum.shortfall_after;
            }
            return Ok(());
        }
        match generation::evaluate(
            &self.rules,
            state,
            self.index,
            employee_index,
            self.start,
            self.end,
            generation::EvaluationMode::Manual,
        ) {
            Err(e) if matches!(e.code, ErrorCode::TwoWeekAnchorRequired) => {
                result.blockers.push(self.finding(
                    operation,
                    "candidate_eligibility_data_incomplete",
                    Some(target),
                    json!({"missing_fact":"two_week_anchor"}),
                    None,
                )?)
            }
            Err(e) => return Err(e),
            Ok(Err(_)) => return Err(arithmetic_error()),
            Ok(Ok(candidate)) => {
                self.add_findings(operation, state, candidate, gives_up, result)?
            }
        }
        Ok(())
    }

    pub fn evaluate_pair_targets(
        mut self,
        target_first: Option<&str>,
        target_second: Option<&str>,
        operation: &str,
    ) -> AppResult<Analysis> {
        let first_index = self.index;
        let second_index = *self.targets.get(1).ok_or_else(arithmetic_error)?;
        let legs = [(first_index, target_first), (second_index, target_second)];
        let mut combined = Analysis::default();
        if first_index == second_index
            || legs
                .iter()
                .all(|&(i, target)| self.rows[i].assigned_employee_id.as_deref() == target)
        {
            return Ok(combined);
        }

        // Both shifts are already absent from the workloads. Evaluate just
        // the incoming employees here, then check net losses below.
        for ((index, target), (other, _)) in [(legs[0], legs[1]), (legs[1], legs[0])] {
            self.index = index;
            let row = &self.rows[index];
            if row.locked && row.assigned_employee_id.as_deref() != target {
                combined.blockers.push(self.finding(
                    operation,
                    "assignment_locked",
                    target,
                    json!({"assignment_id":row.id}),
                    None,
                )?);
            }
            let Some(target) = target else { continue };
            let gives_up =
                (self.rows[other].assigned_employee_id.as_deref() == Some(target)).then_some(other);
            let mut leg = Analysis::default();
            self.evaluate_target(target, operation, false, gives_up, &mut leg)?;
            let mut leg = leg.finish()?;
            // Two people can be involved, so each finding says whose it is.
            for finding in leg.blockers.iter_mut().chain(&mut leg.warnings) {
                if let Some(context) = finding.context.as_object_mut() {
                    context.insert("employee_id".into(), json!(target));
                }
            }
            combined.blockers.extend(leg.blockers);
            combined.warnings.extend(leg.warnings);
            // The sheet displays projections for the first non-open target.
            if index == first_index || target_first.is_none() {
                combined.projected_paid_minutes = leg.projected_paid_minutes;
                combined.projected_assignment_count = leg.projected_assignment_count;
                combined.weekly_paid_minutes = leg.weekly_paid_minutes;
                combined.weekly_overtime_minutes = leg.weekly_overtime_minutes;
                combined.added_paid_minutes = leg.added_paid_minutes;
                combined.workweek_start = leg.workweek_start;
                combined.workweek_end_exclusive = leg.workweek_end_exclusive;
                combined.workweek_complete = leg.workweek_complete;
                combined.minimum = leg.minimum;
            }
        }

        for ((lost, target), (other, other_target)) in [(legs[0], legs[1]), (legs[1], legs[0])] {
            let Some(id) = self.rows[lost].assigned_employee_id.as_deref() else {
                continue;
            };
            if target == Some(id) {
                continue;
            }
            let Some(employee) = self.employee_index(id) else {
                continue;
            };
            let replacement = (other_target == Some(id)).then_some(other);
            if let Some(p) = self.minimum(
                &self.rules.employees[employee],
                lost,
                MinimumChange::RemoveVacated { replacement },
            )? && p.worsens_minimum()
            {
                self.index = lost;
                combined.warnings.push(self.finding(
                    operation,
                    SOURCE_MINIMUM,
                    target,
                    serde_json::to_value(&p).map_err(|_| arithmetic_error())?,
                    None,
                )?);
                combined.source_minimum.get_or_insert(p);
            }
        }

        // Deduplicate by warning_id and sort deterministically.
        let mut seen_blockers = std::collections::BTreeSet::new();
        combined
            .blockers
            .retain(|f| seen_blockers.insert(f.warning_id.clone()));
        let mut seen_warnings = std::collections::BTreeSet::new();
        combined
            .warnings
            .retain(|f| seen_warnings.insert(f.warning_id.clone()));

        combined.finish()
    }
}
