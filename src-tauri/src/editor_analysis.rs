//! One bounded replacement view for candidate reads, edits and assignment replay.
use crate::{
    availability_rules::RuleCode,
    employees::{ActiveStatus, Employee, RulePeriod},
    error::{AppError, AppResult, DIAGNOSTIC_LIMIT, ErrorCode},
    generation::{
        self, ExclusionReason, RANK_AVAILABILITY_PREFERENCE, RANK_CONSECUTIVE,
        RANK_MINIMUM_INCOMPLETE, RANK_OVERTIME, RANK_REQUESTED_PTO, RANK_TIME_PREFERENCE, Workload,
    },
    generation_inputs::{
        self, PlannedSlot, Policy, RuleInputs, RuleSourceIds, add, arithmetic_error, json_ids,
    },
    generation_snapshot::ASSIGNMENT_LIMIT,
    holidays::{self, HolidaySet},
    local_values::{
        ANALYSIS_EMPLOYEE_LIMIT, ExpandedIntervalBudget, LocalDate, LocalDateTime, SourceRowBudget,
        input_limit_error, wall_clock_minutes,
    },
    rule_facts::MaterialFacts,
    schedule_assignments::{Assignment, ValidatedCoverageSlot},
    schedules::Schedule,
    scheduling_rules::RuleSources,
    settings::{self, SettingView},
};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{FromRow, QueryBuilder, Sqlite, Transaction};
use std::collections::BTreeMap;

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
#[derive(Clone, Serialize)]
pub struct Finding {
    pub code: String,
    pub warning_id: String,
    pub context: Value,
    pub source_ids: Vec<String>,
    pub omitted_source_id_count: usize,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateStatus {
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
enum MinimumChange {
    Assign,
    RemoveVacated,
    RemoveIncluded,
}

#[derive(Clone, Serialize)]
pub struct Analysis {
    pub status: CandidateStatus,
    pub blockers: Vec<Finding>,
    pub warnings: Vec<Finding>,
    pub projected_paid_minutes: i64,
    pub projected_assignment_count: i64,
    pub weekly_paid_minutes: i64,
    pub weekly_overtime_minutes: i64,
    pub workweek_start: Option<String>,
    pub workweek_end_exclusive: Option<String>,
    pub workweek_complete: bool,
    pub source_paid_minutes: Option<i64>,
    pub source_assignment_count: Option<i64>,
    pub minimum: Option<Projection>,
    pub source_minimum: Option<Projection>,
}
impl Default for Analysis {
    fn default() -> Self {
        Self {
            status: CandidateStatus::Eligible,
            blockers: Vec::new(),
            warnings: Vec::new(),
            projected_paid_minutes: 0,
            projected_assignment_count: 0,
            weekly_paid_minutes: 0,
            weekly_overtime_minutes: 0,
            workweek_start: None,
            workweek_end_exclusive: None,
            workweek_complete: false,
            source_paid_minutes: None,
            source_assignment_count: None,
            minimum: None,
            source_minimum: None,
        }
    }
}
// Serialized code strings are shared with generation when the rule is shared.
#[derive(Clone, Copy)]
enum WarningCode {
    RequestedPto,
    PreferredAvailability,
    PreferredTime,
    SameDay,
    Consecutive,
    Overtime,
    Maximum,
    SourceMinimum,
    Incomplete,
}
impl WarningCode {
    fn as_str(self) -> &'static str {
        match self {
            Self::RequestedPto => RuleCode::RequestedPtoOverlap.as_str(),
            Self::PreferredAvailability => RuleCode::PreferredAvailabilityNotMet.as_str(),
            Self::PreferredTime => {
                crate::validation::ValidationCode::PreferredTimeMismatch.as_str()
            }
            Self::SameDay => crate::validation::ValidationCode::MultipleShiftsSameDay.as_str(),
            Self::Consecutive => "max_consecutive_workdays",
            Self::Incomplete => crate::validation::ValidationCode::IncompleteData.as_str(),
            Self::Overtime => "projected_overtime",
            Self::Maximum => crate::validation::ValidationCode::MaximumPaidMinutesExceeded.as_str(),
            Self::SourceMinimum => "source_employee_minimum_shortfall_worsened",
        }
    }
}
// Owned physical sources. Candidate reads release their transaction before build/evaluate.
pub(crate) struct Sources {
    pub rows: Vec<Assignment>,
    employees: Vec<Employee>,
    settings: Vec<SettingView>,
    rule_sources: RuleSources,
}
pub(crate) async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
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
    let rows = sqlx::query_as::<_, Assignment>("SELECT * FROM schedule_assignments WHERE schedule_id=? ORDER BY schedule_date,coverage_sort_order_snapshot,coverage_slot_index_snapshot,actual_start_datetime,id").bind(&schedule.id).fetch_all(&mut **tx).await?;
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
    .bind(json_ids(rows.iter().map(|r| r.structure.coverage_item_id.as_str()))?)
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
    let employee_filter = generation_inputs::SCHEDULE_EMPLOYEE_FILTER;
    let count: i64 = QueryBuilder::<Sqlite>::new("SELECT count(*) FROM employees WHERE ")
        .push(employee_filter)
        .build_query_scalar()
        .bind(&schedule.id)
        .fetch_one(&mut **tx)
        .await?;
    if count > ANALYSIS_EMPLOYEE_LIMIT as i64 {
        return Err(input_limit_error(
            "employee_rows",
            ANALYSIS_EMPLOYEE_LIMIT,
            count as usize,
        ));
    }
    let mut query = QueryBuilder::<Sqlite>::new("SELECT ");
    query
        .push(generation_inputs::EMPLOYEE_COLUMNS)
        .push(",")
        .push(generation_inputs::numeric_valid("employees"))
        .push(" AS numeric_valid FROM employees WHERE ")
        .push(employee_filter)
        .push(" ORDER BY id");
    let employee_rows = query
        .build()
        .bind(&schedule.id)
        .fetch_all(&mut **tx)
        .await?;
    let employees = employee_rows
        .iter()
        .map(Employee::from_row)
        .collect::<Result<Vec<_>, _>>()?;
    // Corrupt active rule data cannot produce an eligibility claim. Inactive sources
    // can be safely removed and do not contribute source-minimum warnings.
    for (e, row) in employees.iter().zip(&employee_rows) {
        if active(e) {
            generation_inputs::verify_employee_row(e, row)?;
        }
    }
    let settings = settings::read_in_transaction(tx).await?;
    let first = rows
        .iter()
        .map(|r| &r.structure.actual_start_datetime)
        .min()
        .ok_or_else(arithmetic_error)?;
    let last = rows
        .iter()
        .map(|r| &r.structure.actual_end_datetime)
        .max()
        .ok_or_else(arithmetic_error)?;
    let first = LocalDateTime::parse(first)?.date().subtract_days(1)?;
    let last = LocalDateTime::parse(last)?.date();
    let ids = json_ids(
        employees
            .iter()
            .filter(|e| active(e))
            .map(|e| e.id.as_str()),
    )?;
    let mut budget = SourceRowBudget::default();
    let mut reads = 0;
    let rule_sources = generation_inputs::load_rule_sources(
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
    Ok(Sources {
        rows,
        employees,
        settings,
        rule_sources,
    })
}
pub(crate) fn active(e: &Employee) -> bool {
    e.archived_at.is_none() && e.data.active_status == ActiveStatus::Active
}
pub(crate) struct Replacement {
    pub rules: RuleInputs,
    pub rows: Vec<Assignment>,
    pub settings_revisions: BTreeMap<String, i64>,
    workloads: BTreeMap<String, Workload>,
    index: usize,
    start: LocalDate,
    end: LocalDate,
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
    crate::employees::check_revision(&schedule.id, schedule.revision, request.expected_revision)?;
    let sources = load(&mut tx, &schedule).await.map_err(editor_error)?;
    tx.rollback().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let openings: Vec<_> = sources
            .rows
            .iter()
            .enumerate()
            .filter_map(|(index, a)| {
                (a.editable.open_shift
                    && a.editable.assigned_employee_id.is_none()
                    && !a.editable.locked
                    && a.structure.schedule_date >= request.period_start
                    && a.structure.schedule_date < request.period_end_exclusive)
                    .then_some(index)
            })
            .collect();
        let page_size = (DIAGNOSTIC_LIMIT / count).min(32);
        let mut page = ShortfallPage {
            total: openings.len(),
            checked: 0,
            matches: Vec::new(),
        };
        let Some(&start) = openings.get(request.offset) else {
            return Ok(page);
        };
        let mut review = sources.build_with_vacated(&schedule, start, &[])?;
        for &index in openings.iter().skip(request.offset).take(page_size) {
            review.index = index;
            page.checked += 1;
            for id in &request.employee_ids {
                let analysis = review.evaluate(Some(id), "replace_assignment")?;
                if !matches!(analysis.status, CandidateStatus::Blocked)
                    && let Some(p) = analysis.minimum
                    && p.complete
                    && p.period_start == request.period_start
                    && p.period_end_exclusive == request.period_end_exclusive
                    && p.shortfall_after < p.shortfall_before
                {
                    page.matches.push(Opening {
                        employee_id: id.clone(),
                        assignment_id: review.rows[index].id.clone(),
                        status: analysis.status,
                        remaining: p.shortfall_after,
                    });
                }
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
    pub(crate) fn pto_cost(&self, slots: usize) -> usize {
        self.employees.len().saturating_mul(slots)
    }

    /// Each affected slot belongs to the same absent person. Keeping that
    /// person's workload intact cannot affect any other employee's eligibility.
    /// Reuse the editor's indexes once per roster, including for read-only finals.
    pub(crate) fn pto_options(
        mut self,
        schedule: &Schedule,
        targets: &std::collections::BTreeSet<String>,
        edited_id: Option<&str>,
    ) -> AppResult<PtoOptions> {
        // Moving leave to another person frees the original employee. The
        // proposed employee is already excluded as the owner of each target.
        if let Some(id) = edited_id {
            self.rule_sources.pto.retain(|entry| entry.id != id);
        }
        let review = self.build_with_vacated(schedule, 0, &[])?;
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
        for (index, row) in review.rows.iter().enumerate() {
            if !targets.contains(&row.id) {
                continue;
            }
            let source_review = match row
                .editable
                .assigned_employee_id
                .as_deref()
                .and_then(|id| review.employee_index(id))
            {
                Some(source) => review
                    .minimum(
                        &review.rules.employees[source],
                        &review.rules.slots[index],
                        MinimumChange::RemoveIncluded,
                    )?
                    .is_some_and(|p| p.worsens_minimum()),
                None => false,
            };
            let mut options = Vec::new();
            for (employee, id) in &staff {
                if row.editable.assigned_employee_id.as_deref() == Some(id.as_ref()) {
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
                    true,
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
                let review_needed = !candidate.overrides.is_empty()
                    || !candidate.same_day.is_empty()
                    || candidate.rank[..=RANK_OVERTIME]
                        .iter()
                        .any(|&value| value > 0)
                    || candidate.rank[RANK_MINIMUM_INCOMPLETE] > 0
                    || candidate.rank[RANK_AVAILABILITY_PREFERENCE] == 2
                    || candidate.rank[RANK_TIME_PREFERENCE] == 2;
                options.push((id.clone(), review_needed));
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

    pub fn build(self, schedule: &Schedule, assignment_id: &str) -> AppResult<Replacement> {
        let index = self
            .rows
            .iter()
            .position(|r| r.id == assignment_id)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotFound,
                    "Select an assignment in this schedule.",
                )
            })?;
        self.build_with_vacated(schedule, index, &[index])
    }
    pub fn build_swap(
        self,
        schedule: &Schedule,
        first_id: &str,
        second_id: &str,
    ) -> AppResult<(Replacement, usize)> {
        let first_index = self
            .rows
            .iter()
            .position(|r| r.id == first_id)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotFound,
                    "Select an assignment in this schedule.",
                )
            })?;
        let second_index = self
            .rows
            .iter()
            .position(|r| r.id == second_id)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotFound,
                    "Select an assignment in this schedule.",
                )
            })?;
        let replacement =
            self.build_with_vacated(schedule, first_index, &[first_index, second_index])?;
        Ok((replacement, second_index))
    }
    fn build_with_vacated(
        self,
        schedule: &Schedule,
        index: usize,
        vacated: &[usize],
    ) -> AppResult<Replacement> {
        let policy = Policy::from_settings(&self.settings)?;
        let start = LocalDate::parse(&schedule.start_date)?;
        let end = LocalDate::parse(&schedule.end_date)?;
        let mut slots = Vec::with_capacity(self.rows.len());
        let mut periods = BTreeMap::new();
        for row in &self.rows {
            let (slot, date, interval) = ValidatedCoverageSlot::from_assignment(row, schedule)?;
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
            let holiday_group = match row.structure.holiday_set_snapshot {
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
        let mut windows: Vec<_> = slots.iter().map(|s| s.interval).collect();
        // Adjacent slots of the same shift have identical analysis windows.
        windows.dedup_by_key(|i| (i.start(), i.end()));
        let mut expanded = ExpandedIntervalBudget::default();
        let indexes = self.rule_sources.into_indexes(&windows, &mut expanded)?;
        let mut workloads = BTreeMap::<String, Workload>::new();
        for (i, row) in self.rows.iter().enumerate() {
            if !vacated.contains(&i)
                && let Some(id) = &row.editable.assigned_employee_id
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
            rows: self.rows,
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

    fn finding(
        &self,
        operation: &str,
        code: &str,
        target: Option<&str>,
        context: Value,
        rule: Option<RuleCode>,
    ) -> AppResult<Finding> {
        let row = &self.rows[self.index];
        let slot = &self.rules.slots[self.index];
        let mut facts = MaterialFacts::new(operation, code);
        facts.text(&row.schedule_id);
        facts.text(&row.id);
        facts.text(target.unwrap_or("open"));
        facts.interval(slot.interval);
        facts.text(&serde_json::to_string(&context).map_err(|_| arithmetic_error())?);
        let (source_ids, omitted_source_id_count) = if let (Some(rule), Some(id)) = (rule, target) {
            self.rules
                .indexes
                .availability
                .material_sources(id, slot.interval, rule, &mut facts)?
        } else {
            (Vec::new(), 0)
        };
        let mut context = context;
        if let (Some(rule), Some(id)) = (rule, target)
            && let Some(object) = context.as_object_mut()
        {
            object.insert(
                "intervals".to_string(),
                self.rules
                    .indexes
                    .availability
                    .display_material(id, slot.interval, rule)?,
            );
        }
        Ok(Finding {
            code: code.to_string(),
            warning_id: facts.finish(),
            context,
            source_ids,
            omitted_source_id_count,
        })
    }
    fn blocker(
        &self,
        operation: &str,
        target: &str,
        employee: &Employee,
        reason: ExclusionReason,
    ) -> AppResult<Finding> {
        let row = &self.rows[self.index];
        let slot = &self.rules.slots[self.index];
        let code = serde_json::to_value(reason)
            .map_err(|_| arithmetic_error())?
            .as_str()
            .ok_or_else(arithmetic_error)?
            .to_string();
        let mut context = json!({"employee_id":target,"assignment_id":row.id,"actual_start":slot.interval.start().format(),"actual_end":slot.interval.end().format()});
        let mut sources = Vec::new();
        let mut omitted = 0;
        let mut facts = MaterialFacts::new(operation, &code);
        facts.text(&row.schedule_id);
        facts.text(&row.id);
        facts.text(target);
        facts.interval(slot.interval);
        match reason {
            ExclusionReason::CandidateEligibilityDataIncomplete => {
                context = json!({"missing_fact": if self.rules.policy.anchor.is_none() && employee.data.maximum_period == RulePeriod::TwoWeek {"two_week_anchor"} else {"positive_availability"}, "hard_safety_unevaluable":true});
            }
            ExclusionReason::EmployeeRestriction => {
                let ids = self.rules.indexes.restrictions.evaluate(
                    target,
                    row.structure.shift_category_snapshot,
                    slot.interval,
                )?;
                for id in ids {
                    if sources.len() < crate::error::DIAGNOSTIC_SOURCE_ID_LIMIT {
                        sources.push(id.to_string());
                    } else {
                        omitted += 1;
                    }
                }
                self.rules.indexes.restrictions.append_hard_material(
                    target,
                    row.structure.shift_category_snapshot,
                    slot.interval,
                    &mut facts,
                )?;
            }
            ExclusionReason::ShiftTemplateRestriction | ExclusionReason::PositionRestriction => {
                let (blocks, key) = if reason == ExclusionReason::PositionRestriction {
                    (
                        &self.rules.indexes.position_blocks,
                        &row.structure.shift_position_id,
                    )
                } else {
                    (
                        &self.rules.indexes.template_blocks,
                        &row.structure.shift_template_id,
                    )
                };
                if let Some(ids) = blocks.get(target).and_then(|b| b.get(key)) {
                    for id in ids {
                        facts.text(id);
                        facts.text(key);
                        if sources.len() < crate::error::DIAGNOSTIC_SOURCE_ID_LIMIT {
                            sources.push(id.clone());
                        } else {
                            omitted += 1;
                        }
                    }
                }
            }
            ExclusionReason::ApprovedPtoConflict
            | ExclusionReason::AvailabilityHardConflict
            | ExclusionReason::ExplicitAvailabilityMissing => {
                let rule = match reason {
                    ExclusionReason::ApprovedPtoConflict => RuleCode::ApprovedPtoConflict,
                    ExclusionReason::AvailabilityHardConflict => RuleCode::AvailabilityHardConflict,
                    _ => RuleCode::ExplicitAvailabilityMissing,
                };
                context = self.rules.indexes.availability.display_material(
                    target,
                    slot.interval,
                    rule,
                )?;
                self.rules.indexes.availability.append_hard_material(
                    target,
                    slot.interval,
                    employee.data.requires_explicit_availability,
                    &mut facts,
                )?;
            }
            _ => {}
        }
        facts.text(&serde_json::to_string(&context).map_err(|_| arithmetic_error())?);
        Ok(Finding {
            code,
            warning_id: facts.finish(),
            context,
            source_ids: sources,
            omitted_source_id_count: omitted,
        })
    }
    fn minimum(
        &self,
        employee: &Employee,
        slot: &PlannedSlot,
        change: MinimumChange,
    ) -> AppResult<Option<Projection>> {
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
                slot.slot.structure().shift_paid_minutes_snapshot,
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
            MinimumChange::RemoveVacated => (add(amount, delta)?, amount),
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
            complete: period.start >= self.start && period.end_exclusive.days_since(self.end) <= 1,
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
        let slot = &self.rules.slots[self.index];
        let mut result = Analysis::default();
        let same = row.editable.assigned_employee_id.as_deref() == target;
        if row.editable.locked && !same {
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
                .editable
                .assigned_employee_id
                .as_ref()
                .and_then(|id| self.employee_index(id).map(|i| &self.rules.employees[i]))
        {
            let empty = Workload::default();
            let state = self.workloads.get(&source.id).unwrap_or(&empty);
            result.source_paid_minutes = Some(state.whole.paid);
            result.source_assignment_count = Some(state.whole.assignments);
            result.source_minimum = self.minimum(source, slot, MinimumChange::RemoveVacated)?;
            if let Some(p) = &result.source_minimum
                && p.worsens_minimum()
            {
                result.warnings.push(self.finding(
                    operation,
                    WarningCode::SourceMinimum.as_str(),
                    target,
                    serde_json::to_value(p).map_err(|_| arithmetic_error())?,
                    None,
                )?);
            }
        }
        if let Some(target) = target {
            let employee_index = self
                .employee_index(target)
                .filter(|&i| active(&self.rules.employees[i]));
            if let Some(employee_index) = employee_index {
                let employee = &self.rules.employees[employee_index];
                let empty = Workload::default();
                let state = self.workloads.get(target).unwrap_or(&empty);
                let whole = state
                    .whole
                    .projected(slot.slot.structure().shift_paid_minutes_snapshot)?;
                let before_week = state.total(slot, RulePeriod::Week)?;
                let week =
                    before_week.projected(slot.slot.structure().shift_paid_minutes_snapshot)?;
                result.projected_paid_minutes = whole.paid;
                result.projected_assignment_count = whole.assignments;
                result.weekly_paid_minutes = week.paid;
                result.workweek_start = Some(slot.week.start.format());
                result.workweek_end_exclusive = Some(slot.week.end_exclusive.format());
                result.workweek_complete = slot.week.start >= self.start
                    && slot.week.end_exclusive.days_since(self.end) <= 1;
                result.weekly_overtime_minutes = week
                    .paid
                    .checked_sub(self.rules.policy.overtime)
                    .ok_or_else(arithmetic_error)?
                    .max(0);
                result.minimum = self.minimum(employee, slot, MinimumChange::Assign)?;
                if same {
                    if let Some(minimum) = &mut result.minimum {
                        minimum.before = minimum.after;
                        minimum.shortfall_before = minimum.shortfall_after;
                    }
                    return Ok(result);
                }
                match generation::evaluate(
                    &self.rules,
                    state,
                    self.index,
                    employee_index,
                    self.start,
                    self.end,
                    true,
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
                        for reason in &candidate.exclusions {
                            result
                                .blockers
                                .push(self.blocker(operation, target, employee, *reason)?);
                        }

                        for reason in candidate.overrides {
                            let (code, context) = match reason {
                                ExclusionReason::WeekendOffRotation => (
                                    "weekend_off_rotation",
                                    json!({"date": slot.date.format(), "pattern": employee.data.weekend_rotation_pattern, "anchor": employee.data.weekend_rotation_anchor_date}),
                                ),
                                ExclusionReason::HolidayGroupMismatch => (
                                    "holiday_group_mismatch",
                                    json!({"date": slot.date.format(), "holiday_set": row.structure.holiday_set_snapshot, "required_group": slot.holiday_group, "employee_group": employee.data.holiday_group}),
                                ),
                                ExclusionReason::WeekdayAvailabilityMissing => (
                                    "weekday_availability_missing",
                                    json!({"date": slot.date.format(), "full_coverage": false}),
                                ),
                                ExclusionReason::MaximumPaidMinutesExceeded => {
                                    let period = self
                                        .rules
                                        .policy
                                        .period(slot.date, employee.data.maximum_period)?;
                                    let before =
                                        state.total(slot, employee.data.maximum_period)?.paid;
                                    (
                                        WarningCode::Maximum.as_str(),
                                        json!({"period_start":period.start.format(),"period_end_exclusive":period.end_exclusive.format(),"maximum_paid_minutes":employee.data.maximum_paid_minutes,"before_paid_minutes":before,"after_paid_minutes":add(before,row.structure.shift_paid_minutes_snapshot)?}),
                                    )
                                }
                                // A double shift, for example: staying on after a
                                // shift to cover one that overlaps it.
                                ExclusionReason::EmployeeAssignmentOverlap => {
                                    let mut others = Vec::new();
                                    for i in state.overlapping_slots(slot.interval) {
                                        let other = &self.rows[i];
                                        let interval = self.rules.slots[i].interval;
                                        let minutes = wall_clock_minutes(
                                            interval.start().max(slot.interval.start()),
                                            interval.end().min(slot.interval.end()),
                                        )?;
                                        others.push(json!({"assignment_id":other.id,"start":other.structure.actual_start_datetime,"end":other.structure.actual_end_datetime,"overlap_minutes":minutes}));
                                    }
                                    (
                                        "employee_assignment_overlap",
                                        json!({"other_assignments":others}),
                                    )
                                }
                                _ => return Err(arithmetic_error()),
                            };
                            let mut finding =
                                self.finding(operation, code, Some(target), context, None)?;
                            if reason == ExclusionReason::WeekdayAvailabilityMissing {
                                let mut facts = MaterialFacts::new(operation, code);
                                facts.text(&finding.warning_id);
                                let coverage = self.rules.indexes.availability.positive_material(
                                    target,
                                    slot.interval,
                                    &mut facts,
                                )?;
                                if let Some(context) = finding.context.as_object_mut() {
                                    context.insert("coverage".to_string(), coverage);
                                }
                                finding.warning_id = facts.finish();
                            }
                            result.warnings.push(finding);
                        }
                        if !candidate.same_day.is_empty() {
                            let mut others = candidate.same_day.clone();
                            others.sort_by_key(|&i| {
                                (
                                    &self.rows[i].structure.actual_start_datetime,
                                    &self.rows[i].id,
                                )
                            });
                            let others: Vec<_> = others.iter().map(|&i| json!({"assignment_id":self.rows[i].id,"start":self.rows[i].structure.actual_start_datetime,"end":self.rows[i].structure.actual_end_datetime})).collect();
                            result.warnings.push(self.finding(
                                operation,
                                WarningCode::SameDay.as_str(),
                                Some(target),
                                json!({"date":slot.date.format(),"other_assignments":others}),
                                None,
                            )?);
                        }
                        // Construct warning material only when the rule applies.
                        let mut warn = |code: WarningCode, context, rule| -> AppResult<()> {
                            result.warnings.push(self.finding(
                                operation,
                                code.as_str(),
                                Some(target),
                                context,
                                rule,
                            )?);
                            Ok(())
                        };
                        if candidate.rank[RANK_MINIMUM_INCOMPLETE] > 0 {
                            warn(
                                WarningCode::Incomplete,
                                json!({"missing_fact":"two_week_anchor","rule":"minimum"}),
                                None,
                            )?;
                        }
                        if candidate.rank[RANK_CONSECUTIVE] > 0 {
                            warn(
                                WarningCode::Consecutive,
                                json!({"run_start":candidate.run.0.format(),"run_end":candidate.run.1.format(),"limit":self.rules.policy.consecutive,"excess":candidate.rank[RANK_CONSECUTIVE]}),
                                None,
                            )?;
                        }
                        if candidate.rank[RANK_REQUESTED_PTO] > 0 {
                            warn(
                                WarningCode::RequestedPto,
                                json!({"requested_pto_overlap":true}),
                                Some(RuleCode::RequestedPtoOverlap),
                            )?;
                        }
                        if candidate.rank[RANK_OVERTIME] > 0 {
                            warn(
                                WarningCode::Overtime,
                                json!({"period_start":result.workweek_start,"period_end_exclusive":result.workweek_end_exclusive,"before_paid_minutes":before_week.paid,"after_paid_minutes":week.paid,"threshold_minutes":self.rules.policy.overtime,"excess_minutes":result.weekly_overtime_minutes}),
                                None,
                            )?;
                        }
                        if candidate.rank[RANK_AVAILABILITY_PREFERENCE] == 2 {
                            warn(
                                WarningCode::PreferredAvailability,
                                json!({"has_relevant_preferred_entries":true,"has_preferred_overlap":false}),
                                Some(RuleCode::PreferredAvailabilityNotMet),
                            )?;
                        }
                        if candidate.rank[RANK_TIME_PREFERENCE] == 2 {
                            warn(
                                WarningCode::PreferredTime,
                                json!({"preferred_category":employee.data.preferred_time_of_day,"assignment_category":row.structure.shift_category_snapshot}),
                                None,
                            )?;
                        }
                    }
                }
            } else {
                result.blockers.push(self.finding(
                    operation,
                    "employee_ineligible",
                    Some(target),
                    json!({"employee_id":target}),
                    None,
                )?);
            }
        }
        let count = add(result.blockers.len() as i64, result.warnings.len() as i64)?;
        if count > DIAGNOSTIC_LIMIT as i64 {
            return Err(output_limit(count as usize));
        }
        result
            .blockers
            .sort_by(|a, b| (&a.code, &a.warning_id).cmp(&(&b.code, &b.warning_id)));
        result
            .warnings
            .sort_by(|a, b| (&a.code, &a.warning_id).cmp(&(&b.code, &b.warning_id)));
        result.status = if !result.blockers.is_empty() {
            CandidateStatus::Blocked
        } else if !result.warnings.is_empty() {
            CandidateStatus::RequiresConfirmation
        } else {
            CandidateStatus::Eligible
        };
        Ok(result)
    }

    fn net_minimum_for_swap(
        &self,
        employee: &Employee,
        lost_index: usize,
        gained_index: Option<usize>,
    ) -> AppResult<Option<Projection>> {
        let e = &employee.data;
        if !active(employee) || e.minimum_period == RulePeriod::None {
            return Ok(None);
        }
        if e.minimum_period == RulePeriod::TwoWeek && self.rules.policy.anchor.is_none() {
            return Ok(None);
        }
        let lost_slot = &self.rules.slots[lost_index];
        let lost_period = self.rules.policy.period(lost_slot.date, e.minimum_period)?;
        let empty = Workload::default();
        let state = self.workloads.get(&employee.id).unwrap_or(&empty);
        let base = state.total(lost_slot, e.minimum_period)?;
        let before_total =
            base.projected(lost_slot.slot.structure().shift_paid_minutes_snapshot)?;
        let after_total = if let Some(gi) = gained_index {
            let gained_slot = &self.rules.slots[gi];
            let gained_period = self
                .rules
                .policy
                .period(gained_slot.date, e.minimum_period)?;
            if gained_period.start == lost_period.start
                && gained_period.end_exclusive == lost_period.end_exclusive
            {
                base.projected(gained_slot.slot.structure().shift_paid_minutes_snapshot)?
            } else {
                base
            }
        } else {
            base
        };
        let (metric, before, after, required) = if let Some(required) = e.minimum_paid_minutes {
            (
                "paid_minutes",
                before_total.paid,
                after_total.paid,
                required,
            )
        } else {
            (
                "assignment_count",
                before_total.assignments,
                after_total.assignments,
                e.minimum_assignment_count.ok_or_else(arithmetic_error)?,
            )
        };
        Ok(Some(Projection {
            employee_id: employee.id.clone(),
            metric,
            period_start: lost_period.start.format(),
            period_end_exclusive: lost_period.end_exclusive.format(),
            complete: lost_period.start >= self.start
                && lost_period.end_exclusive.days_since(self.end) <= 1,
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

    pub fn evaluate_pair_targets(
        mut self,
        second_index: usize,
        target_first: Option<&str>,
        target_second: Option<&str>,
        operation: &str,
    ) -> AppResult<Analysis> {
        let first_index = self.index;
        let orig_first_emp = self.rows[first_index].editable.assigned_employee_id.clone();
        let orig_second_emp = self.rows[second_index]
            .editable
            .assigned_employee_id
            .clone();
        let locked_first = self.rows[first_index].editable.locked;
        let locked_second = self.rows[second_index].editable.locked;
        let mut combined = Analysis::default();

        if first_index == second_index
            || (orig_first_emp.as_deref() == target_first
                && orig_second_emp.as_deref() == target_second)
        {
            return Ok(combined);
        }

        if locked_first && orig_first_emp.as_deref() != target_first {
            self.index = first_index;
            combined.blockers.push(self.finding(
                operation,
                "assignment_locked",
                target_first,
                json!({"assignment_id": self.rows[first_index].id}),
                None,
            )?);
        }
        if locked_second && orig_second_emp.as_deref() != target_second {
            self.index = second_index;
            combined.blockers.push(self.finding(
                operation,
                "assignment_locked",
                target_second,
                json!({"assignment_id": self.rows[second_index].id}),
                None,
            )?);
        }

        // Temporarily clear both vacated rows so per-leg evaluation does not emit
        // single-sided source-minimum warnings or bogus overlap against the partner slot.
        self.rows[first_index].editable.assigned_employee_id = None;
        self.rows[first_index].editable.open_shift = true;
        self.rows[first_index].editable.locked = false;
        self.rows[second_index].editable.assigned_employee_id = None;
        self.rows[second_index].editable.open_shift = true;
        self.rows[second_index].editable.locked = false;

        if let Some(target_a) = target_first {
            self.index = first_index;
            let leg_a = self.evaluate(Some(target_a), operation)?;
            combined.blockers.extend(leg_a.blockers);
            combined.warnings.extend(leg_a.warnings);
            combined.projected_paid_minutes = leg_a.projected_paid_minutes;
            combined.projected_assignment_count = leg_a.projected_assignment_count;
            combined.weekly_paid_minutes = leg_a.weekly_paid_minutes;
            combined.weekly_overtime_minutes = leg_a.weekly_overtime_minutes;
            combined.workweek_start = leg_a.workweek_start;
            combined.workweek_end_exclusive = leg_a.workweek_end_exclusive;
            combined.workweek_complete = leg_a.workweek_complete;
            combined.minimum = leg_a.minimum;
        }
        if let Some(target_b) = target_second {
            self.index = second_index;
            let leg_b = self.evaluate(Some(target_b), operation)?;
            combined.blockers.extend(leg_b.blockers);
            combined.warnings.extend(leg_b.warnings);
            if target_first.is_none() {
                combined.projected_paid_minutes = leg_b.projected_paid_minutes;
                combined.projected_assignment_count = leg_b.projected_assignment_count;
                combined.weekly_paid_minutes = leg_b.weekly_paid_minutes;
                combined.weekly_overtime_minutes = leg_b.weekly_overtime_minutes;
                combined.workweek_start = leg_b.workweek_start;
                combined.workweek_end_exclusive = leg_b.workweek_end_exclusive;
                combined.workweek_complete = leg_b.workweek_complete;
                combined.minimum = leg_b.minimum;
            }
        }

        // Net minimum shortfall check for each displaced employee (accounting for
        // the partner shift they gain if it falls in the same minimum period).
        for (orig_emp, lost_idx, gained_idx, new_target_on_lost) in [
            (
                orig_first_emp.as_deref(),
                first_index,
                if orig_first_emp.is_some() && orig_first_emp.as_deref() == target_second {
                    Some(second_index)
                } else {
                    None
                },
                target_first,
            ),
            (
                orig_second_emp.as_deref(),
                second_index,
                if orig_second_emp.is_some() && orig_second_emp.as_deref() == target_first {
                    Some(first_index)
                } else {
                    None
                },
                target_second,
            ),
        ] {
            if let Some(emp_id) = orig_emp
                && new_target_on_lost != Some(emp_id)
                && let Some(emp) = self
                    .employee_index(emp_id)
                    .map(|i| &self.rules.employees[i])
                && let Some(p) = self.net_minimum_for_swap(emp, lost_idx, gained_idx)?
                && p.worsens_minimum()
            {
                self.index = lost_idx;
                combined.warnings.push(self.finding(
                    operation,
                    WarningCode::SourceMinimum.as_str(),
                    new_target_on_lost,
                    serde_json::to_value(&p).map_err(|_| arithmetic_error())?,
                    None,
                )?);
                if combined.source_minimum.is_none() {
                    combined.source_minimum = Some(p);
                }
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

        let count = add(
            combined.blockers.len() as i64,
            combined.warnings.len() as i64,
        )?;
        if count > DIAGNOSTIC_LIMIT as i64 {
            return Err(output_limit(count as usize));
        }
        combined
            .blockers
            .sort_by(|a, b| (&a.code, &a.warning_id).cmp(&(&b.code, &b.warning_id)));
        combined
            .warnings
            .sort_by(|a, b| (&a.code, &a.warning_id).cmp(&(&b.code, &b.warning_id)));
        combined.status = if !combined.blockers.is_empty() {
            CandidateStatus::Blocked
        } else if !combined.warnings.is_empty() {
            CandidateStatus::RequiresConfirmation
        } else {
            CandidateStatus::Eligible
        };
        Ok(combined)
    }
}
