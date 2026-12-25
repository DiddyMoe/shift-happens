//! Explicit schedule actions; all eligibility authorization happens in the committing view.
use crate::{
    editor_analysis::{self, Analysis, CandidateStatus},
    editor_history::{self, Direction, HistoryState},
    error::{AppError, AppResult, CommandResult, DIAGNOSTIC_LIMIT, ErrorCode},
    generation::{RestoredProblem, restored_problems},
    metadata::{MetadataClock, check_revision},
    schedule_assignments::{
        self, Assignment, AssignmentWriteIntent, EditableAssignmentState, EditableTarget,
        EmployeeTarget, PairTargets, PairWriteContext,
    },
    schedule_write::SCHEDULE_WRITES,
    schedules::{self, Schedule},
    text::{optional_notes, stable_text_order_key, trimmed_required_text},
};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    Assign,
    Open,
    Note,
    Lock,
    Unlock,
    Swap,
    AssignPair,
    /// Everyone but the locked shifts, planned again in one step.
    Rebuild,
}
impl ActionKind {
    pub(crate) fn is_lock(self) -> bool {
        matches!(self, Self::Lock | Self::Unlock)
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum EditorAction {
    Assign { employee_id: String },
    Open,
    Note { notes: Option<String> },
    Lock,
    Unlock,
}
impl EditorAction {
    fn kind(&self) -> ActionKind {
        match self {
            Self::Assign { .. } => ActionKind::Assign,
            Self::Open => ActionKind::Open,
            Self::Note { .. } => ActionKind::Note,
            Self::Lock => ActionKind::Lock,
            Self::Unlock => ActionKind::Unlock,
        }
    }
    fn target(&self) -> AppResult<EditableTarget> {
        Ok(match self {
            Self::Assign { employee_id } => {
                require_employee_id(employee_id)?;
                EditableTarget::Employee(EmployeeTarget::Assign(employee_id.clone()))
            }
            Self::Open => EditableTarget::Employee(EmployeeTarget::Open),
            Self::Note { notes } => EditableTarget::Note(optional_notes(notes.as_deref())?),
            Self::Lock => EditableTarget::Lock(true),
            Self::Unlock => EditableTarget::Lock(false),
        })
    }
}
fn require_employee_id(employee_id: &str) -> AppResult<()> {
    if trimmed_required_text(employee_id)? != employee_id {
        return Err(AppError::new(
            ErrorCode::InvalidEmployee,
            "Choose an employee from the candidate list.",
        ));
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActionRequest {
    pub call_off: Option<crate::availability_pto::CallOff>,
    pub schedule_id: String,
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub action: EditorAction,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SwapRequest {
    pub schedule_id: String,
    pub first_assignment_id: String,
    pub second_assignment_id: String,
    pub expected_first_assignment_revision: i64,
    pub expected_second_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairLeg {
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub employee_id: String,
}
/// Assigns two shifts as one change, such as a domino chain: one employee
/// takes `first` and another takes the shift the first one leaves.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairRequest {
    pub call_off: Option<crate::availability_pto::CallOff>,
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
    pub first: PairLeg,
    pub second: PairLeg,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayRequest {
    pub schedule_id: String,
    pub assignment_id: String,
    pub entry_id: String,
    pub direction: Direction,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    #[serde(default)]
    pub secondary_assignment_id: Option<String>,
    #[serde(default)]
    pub expected_secondary_assignment_revision: Option<i64>,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CandidatesRequest {
    pub schedule_id: String,
    pub assignment_id: String,
    pub employee_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryRequest {
    pub schedule_id: String,
}
#[derive(Serialize)]
pub struct EditorSnapshot {
    pub schedule: Schedule,
    #[serde(flatten)]
    pub history: HistoryState,
}
#[derive(Serialize)]
pub struct Candidate {
    pub employee_id: String,
    pub display_name: String,
    pub details_deferred: bool,
    #[serde(flatten)]
    pub analysis: Analysis,
}
#[derive(Serialize)]
pub struct Candidates {
    pub schedule_id: String,
    pub assignment_id: String,
    pub assignment_revision: i64,
    pub schedule_revision: i64,
    pub setting_revisions: BTreeMap<String, i64>,
    pub candidates: Vec<Candidate>,
    pub open: Analysis,
}
#[derive(Serialize)]
pub struct EditorOutcome {
    pub schedule: Schedule,
    pub assignment: Assignment,
    pub secondary_assignment: Option<Assignment>,
    pub history: HistoryState,
    pub analysis: Analysis,
    pub action: Option<EditorAction>,
    pub replay: Option<ReplayContext>,
}
#[derive(Serialize)]
pub struct ReplayContext {
    pub entry_id: String,
    pub direction: Direction,
    pub target_employee_id: Option<String>,
    pub target_open: bool,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub secondary_assignment_id: Option<String>,
    pub expected_secondary_assignment_revision: Option<i64>,
    /// Only a step through a rebuild sets this.
    pub rebuild: Option<RebuildReplay>,
}
#[derive(Serialize)]
pub struct RebuildReplay {
    /// The other shifts put back, as saved.
    pub other_assignments: Vec<Assignment>,
    /// How many shifts are open because their person is archived or deleted.
    pub left_open_count: usize,
    pub problems: Vec<RestoredProblem>,
}
pub(crate) fn acknowledgement(ids: Option<Vec<String>>, limit: usize) -> AppResult<Vec<String>> {
    let mut ids = ids.unwrap_or_default();
    if ids.len() > limit
        || ids
            .iter()
            .any(|id| id.len() > crate::error::DIAGNOSTIC_SOURCE_ID_BYTES)
    {
        return Err(AppError::new(
            ErrorCode::InvalidAcknowledgement,
            "Supply the exact current warning IDs.",
        ));
    }
    ids.sort_unstable();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(AppError::new(
            ErrorCode::InvalidAcknowledgement,
            "Duplicate warning acknowledgements are invalid.",
        ));
    }
    Ok(ids)
}
fn confirmed(analysis: &Analysis, supplied: &[String]) -> AppResult<bool> {
    if matches!(analysis.status, CandidateStatus::Blocked) {
        return Err(blocked(analysis));
    }
    let mut required: Vec<_> = analysis
        .warnings
        .iter()
        .map(|w| w.warning_id.as_str())
        .collect();
    required.sort_unstable();
    Ok(required == supplied)
}
fn response(outcome: EditorOutcome, changed: bool) -> CommandResult<EditorOutcome> {
    if changed {
        let warnings = if outcome.history.unavailable {
            vec![editor_history::unavailable_warning()]
        } else {
            Vec::new()
        };
        CommandResult::Success {
            data: outcome,
            warnings,
        }
    } else {
        CommandResult::NoChange { data: outcome }
    }
}
fn blocked(analysis: &Analysis) -> AppError {
    let mut error = AppError::new(
        ErrorCode::EmployeeIneligible,
        "This assignment change is blocked.",
    );
    error.context.dependency_ids = Some(
        analysis
            .blockers
            .iter()
            .take(crate::error::DIAGNOSTIC_SOURCE_ID_LIMIT)
            .map(|f| f.code.clone())
            .collect(),
    );
    error.context.dependency_count = Some(analysis.blockers.len() as i64);
    error.context.diagnostics = serde_json::to_value(analysis).ok();
    error
}
pub async fn candidates(pool: &SqlitePool, request: CandidatesRequest) -> AppResult<Candidates> {
    let mut tx = pool.begin().await?;
    let schedule = schedules::read_schedule(&mut tx, &request.schedule_id).await?;
    schedules::require_draft(&schedule)?;
    let row =
        schedule_assignments::read_assignment(&mut tx, &schedule, &request.assignment_id).await?;
    let sources = editor_analysis::load_change(&mut tx, &schedule, &row.id, None)
        .await
        .map_err(editor_analysis::editor_error)?;
    // rollback consumes the pooled transaction and releases its connection. The
    // pure candidate loop and interval expansion own data only, on a blocking worker.
    tx.rollback().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let replacement = sources.build(&schedule)?;
        let mut candidates = Vec::new();
        let open = replacement.evaluate(None, "replace_assignment")?;
        let mut details_left = DIAGNOSTIC_LIMIT - open.blockers.len() - open.warnings.len();
        for e in replacement
            .rules
            .employees
            .iter()
            .filter(|e| editor_analysis::active(e))
            .filter(|e| request.employee_id.as_ref().is_none_or(|id| id == &e.id))
        {
            let mut analysis = replacement.evaluate(Some(&e.id), "replace_assignment")?;
            // A common rule can apply to hundreds of people. Keep every decision,
            // code and warning ID, but defer bulky evidence for whole candidates
            // once the list budget is spent. A single-person read gets all details.
            let count = analysis.blockers.len() + analysis.warnings.len();
            let details_deferred = request.employee_id.is_none() && count > details_left;
            if details_deferred {
                for finding in analysis.blockers.iter_mut().chain(&mut analysis.warnings) {
                    finding.context = serde_json::json!({});
                    finding.omitted_source_id_count += finding.source_ids.len();
                    finding.source_ids = Vec::new();
                }
            } else {
                details_left = details_left.saturating_sub(count);
            }
            candidates.push(Candidate {
                employee_id: e.id.clone(),
                display_name: e.data.display_name.clone(),
                details_deferred,
                analysis,
            });
        }
        // Stable sort preserves the query's ID order for identical names.
        candidates.sort_by_cached_key(|c| stable_text_order_key(&c.display_name));
        Ok(Candidates {
            schedule_id: schedule.id,
            assignment_id: row.id,
            assignment_revision: row.revision,
            schedule_revision: schedule.revision,
            setting_revisions: replacement.settings_revisions,
            candidates,
            open,
        })
    })
    .await
    .map_err(|_| {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Candidate analysis could not complete.",
        )
    })?
    .map_err(editor_analysis::editor_error)
}
pub async fn history(pool: &SqlitePool, request: HistoryRequest) -> AppResult<EditorSnapshot> {
    let _guard = SCHEDULE_WRITES.lock().await;
    let mut tx = pool.begin().await?;
    let schedule = schedules::read_schedule(&mut tx, &request.schedule_id).await?;
    editor_history::verify_live(&mut tx, &schedule).await?;
    let history = editor_history::state(&schedule.id);
    tx.rollback().await?;
    Ok(EditorSnapshot { schedule, history })
}
// Single and paired writes must evaluate the same targets when replayed.
// An absent partner is distinct from a second shift being made open.
async fn analyze_change(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    first: &Assignment,
    target: Option<&str>,
    partner: Option<(&Assignment, Option<&str>)>,
    operation: String,
) -> AppResult<Analysis> {
    let sources = editor_analysis::load_change(
        tx,
        schedule,
        &first.id,
        partner.map(|(row, _)| row.id.as_str()),
    )
    .await?;
    let schedule = schedule.clone();
    let target = target.map(str::to_owned);
    let partner = partner.map(|(_, employee)| employee.map(str::to_owned));
    tauri::async_runtime::spawn_blocking(move || {
        let replacement = sources.build(&schedule)?;
        if let Some(second_target) = partner {
            replacement.evaluate_pair_targets(
                target.as_deref(),
                second_target.as_deref(),
                &operation,
            )
        } else {
            replacement.evaluate(target.as_deref(), &operation)
        }
    })
    .await
    .map_err(|_| {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Assignment analysis could not complete.",
        )
    })?
}

fn pair_context<'a>(
    schedule: &'a Schedule,
    first: &'a Assignment,
    second: &'a Assignment,
) -> PairWriteContext<'a> {
    PairWriteContext {
        schedule_id: &schedule.id,
        first_assignment_id: &first.id,
        second_assignment_id: &second.id,
        expected_schedule_revision: schedule.revision,
        expected_first_revision: first.revision,
        expected_second_revision: second.revision,
    }
}

// The caller holds SCHEDULE_WRITES until this returns. The final reads are
// part of the write transaction. Only advance history after a durable commit.
// `before` holds the rows as they were. The next step back restores the people
// on them, and is not offered for someone who has since been archived.
async fn finish_write(
    mut tx: Transaction<'_, Sqlite>,
    mut outcome: EditorOutcome,
    changed: bool,
    before: &[&Assignment],
    record: impl FnOnce(&EditorOutcome),
) -> AppResult<CommandResult<EditorOutcome>> {
    outcome.schedule = schedules::read_schedule(&mut tx, &outcome.schedule.id).await?;
    if changed {
        let replaced = before
            .iter()
            .filter_map(|row| row.editable.assigned_employee_id.as_deref());
        let gone = editor_history::gone_employees(&mut tx, replaced).await?;
        tx.commit().await?;
        record(&outcome);
        editor_history::do_without(&outcome.schedule.id, &gone);
    } else {
        tx.rollback().await?;
    }
    outcome.history = editor_history::state(&outcome.schedule.id);
    Ok(response(outcome, changed))
}

pub(crate) async fn read_draft(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    expected_revision: i64,
) -> AppResult<Schedule> {
    let schedule = schedules::read_schedule(tx, id).await?;
    check_revision(&schedule.id, schedule.revision, expected_revision)?;
    schedules::require_draft(&schedule)?;
    Ok(schedule)
}

pub async fn edit(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: ActionRequest,
) -> CommandResult<EditorOutcome> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: ActionRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        let row = schedule_assignments::read_assignment(&mut tx, &schedule, &request.assignment_id)
            .await?;
        check_revision(&row.id, row.revision, request.expected_assignment_revision)?;
        editor_history::verify_live(&mut tx, &schedule).await?;
        let target = request.action.target()?;
        if !target.changes(&row.editable)? {
            tx.rollback().await?;
            return Ok(response(
                EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: row,
                    secondary_assignment: None,
                    analysis: Analysis::default(),
                    action: Some(request.action),
                    replay: None,
                },
                false,
            ));
        }
        let analysis = if let EditableTarget::Employee(employee) = &target {
            if let Some(absence) = request.call_off {
                absence.record(&mut tx, clock, &row).await?;
            }
            let replacement = match employee {
                EmployeeTarget::Assign(id) => Some(id.as_str()),
                EmployeeTarget::Open => None,
            };
            analyze_change(
                &mut tx,
                &schedule,
                &row,
                replacement,
                None,
                "replace_assignment".into(),
            )
            .await?
        } else {
            Analysis::default()
        };
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: row,
                    secondary_assignment: None,
                    analysis,
                    action: Some(request.action),
                    replay: None,
                },
            });
        }
        let (after, changed) = schedule_assignments::write_assignment(
            &mut tx,
            clock,
            AssignmentWriteIntent::Edit {
                schedule_id: &schedule.id,
                assignment_id: &row.id,
                expected_schedule_revision: schedule.revision,
                expected_assignment_revision: row.revision,
                target,
            },
        )
        .await?;
        let kind = request.action.kind();
        let outcome = EditorOutcome {
            schedule,
            assignment: after,
            secondary_assignment: None,
            history: HistoryState::default(),
            analysis,
            action: Some(request.action),
            replay: None,
        };
        finish_write(tx, outcome, changed, &[&row], |outcome| {
            editor_history::record_after_commit(
                &outcome.schedule,
                &row,
                &outcome.assignment,
                kind,
                None,
            )
        })
        .await
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
pub async fn swap(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SwapRequest,
) -> CommandResult<EditorOutcome> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: SwapRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        if request.first_assignment_id == request.second_assignment_id {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "Choose two different shifts to swap.",
            ));
        }
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        let first =
            schedule_assignments::read_assignment(&mut tx, &schedule, &request.first_assignment_id)
                .await?;
        check_revision(
            &first.id,
            first.revision,
            request.expected_first_assignment_revision,
        )?;
        let second = schedule_assignments::read_assignment(
            &mut tx,
            &schedule,
            &request.second_assignment_id,
        )
        .await?;
        check_revision(
            &second.id,
            second.revision,
            request.expected_second_assignment_revision,
        )?;
        editor_history::verify_live(&mut tx, &schedule).await?;

        if first.editable.assigned_employee_id == second.editable.assigned_employee_id
            && first.editable.open_shift == second.editable.open_shift
        {
            tx.rollback().await?;
            return Ok(response(
                EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: first,
                    secondary_assignment: Some(second),
                    analysis: Analysis::default(),
                    action: None,
                    replay: None,
                },
                false,
            ));
        }
        if first.editable.locked || second.editable.locked {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock both assignments before swapping them.",
            ));
        }

        let analysis = analyze_change(
            &mut tx,
            &schedule,
            &first,
            second.editable.assigned_employee_id.as_deref(),
            Some((&second, first.editable.assigned_employee_id.as_deref())),
            "swap_assignments".into(),
        )
        .await?;

        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: first,
                    secondary_assignment: Some(second),
                    analysis,
                    action: None,
                    replay: None,
                },
            });
        }

        let (after_first, after_second, changed) = schedule_assignments::write_pair_assignments(
            &mut tx,
            clock,
            pair_context(&schedule, &first, &second),
            PairTargets::Swap,
        )
        .await?;
        let outcome = EditorOutcome {
            schedule,
            assignment: after_first,
            secondary_assignment: Some(after_second),
            history: HistoryState::default(),
            analysis,
            action: None,
            replay: None,
        };
        finish_write(tx, outcome, changed, &[&first, &second], |outcome| {
            editor_history::record_after_commit(
                &outcome.schedule,
                &first,
                &outcome.assignment,
                ActionKind::Swap,
                outcome
                    .secondary_assignment
                    .as_ref()
                    .map(|after| (&second, after)),
            )
        })
        .await
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
/// Both assignments are analyzed, confirmed, written and recorded as one
/// change, so a domino chain never stops halfway and one undo reverts it.
pub async fn edit_pair(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: PairRequest,
) -> CommandResult<EditorOutcome> {
    async fn read_leg(
        tx: &mut Transaction<'_, Sqlite>,
        schedule: &Schedule,
        leg: &PairLeg,
    ) -> AppResult<Assignment> {
        let row = schedule_assignments::read_assignment(tx, schedule, &leg.assignment_id).await?;
        check_revision(&row.id, row.revision, leg.expected_assignment_revision)?;
        Ok(row)
    }
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: PairRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        let PairRequest {
            schedule_id,
            expected_schedule_revision,
            first: ref first_leg,
            second: ref second_leg,
            call_off,
            acknowledged_warning_ids,
        } = request;
        if first_leg.assignment_id == second_leg.assignment_id {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "Choose two different shifts.",
            ));
        }
        require_employee_id(&first_leg.employee_id)?;
        require_employee_id(&second_leg.employee_id)?;
        // Each shift is analyzed without the other one, so one employee on
        // both would hide any overlap between them.
        if first_leg.employee_id == second_leg.employee_id {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "Choose a different employee for each shift.",
            ));
        }
        let ids = acknowledgement(acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let schedule = read_draft(&mut tx, &schedule_id, expected_schedule_revision).await?;
        let first = read_leg(&mut tx, &schedule, first_leg).await?;
        let second = read_leg(&mut tx, &schedule, second_leg).await?;
        editor_history::verify_live(&mut tx, &schedule).await?;

        let holds = |row: &Assignment, leg: &PairLeg| {
            row.editable.assigned_employee_id.as_deref() == Some(leg.employee_id.as_str())
        };
        match (holds(&first, first_leg), holds(&second, second_leg)) {
            (true, true) => {
                tx.rollback().await?;
                return Ok(response(
                    EditorOutcome {
                        history: editor_history::state(&schedule.id),
                        schedule,
                        assignment: first,
                        secondary_assignment: Some(second),
                        analysis: Analysis::default(),
                        action: None,
                        replay: None,
                    },
                    false,
                ));
            }
            // One change belongs in its own history entry.
            (true, false) | (false, true) => {
                return Err(AppError::new(
                    ErrorCode::InvalidAssignment,
                    "One of these shifts already has that employee. Assign the other shift on its own.",
                ));
            }
            (false, false) => {}
        }
        if first.editable.locked || second.editable.locked {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock both assignments before changing them.",
            ));
        }

        if let Some(absence) = call_off {
            absence.record(&mut tx, clock, &first).await?;
        }
        let analysis = analyze_change(
            &mut tx,
            &schedule,
            &first,
            Some(first_leg.employee_id.as_str()),
            Some((&second, Some(second_leg.employee_id.as_str()))),
            "assign_pair".into(),
        )
        .await?;

        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: first,
                    secondary_assignment: Some(second),
                    analysis,
                    action: None,
                    replay: None,
                },
            });
        }

        let (after_first, after_second, changed) = schedule_assignments::write_pair_assignments(
            &mut tx,
            clock,
            pair_context(&schedule, &first, &second),
            PairTargets::Assign {
                first: &first_leg.employee_id,
                second: &second_leg.employee_id,
            },
        )
        .await?;
        let outcome = EditorOutcome {
            schedule,
            assignment: after_first,
            secondary_assignment: Some(after_second),
            history: HistoryState::default(),
            analysis,
            action: None,
            replay: None,
        };
        finish_write(tx, outcome, changed, &[&first, &second], |outcome| {
            editor_history::record_after_commit(
                &outcome.schedule,
                &first,
                &outcome.assignment,
                ActionKind::AssignPair,
                outcome
                    .secondary_assignment
                    .as_ref()
                    .map(|after| (&second, after)),
            )
        })
        .await
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
fn stale_head() -> AppError {
    AppError::new(ErrorCode::HistoryStale, "Reload the current history head.")
}

async fn replay_target<'a>(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    change: &'a editor_history::Change,
    direction: Direction,
    expected_revision: i64,
) -> AppResult<(Assignment, &'a EditableAssignmentState)> {
    let row = schedule_assignments::read_assignment(tx, schedule, &change.assignment_id).await?;
    check_revision(&row.id, row.revision, expected_revision)?;
    let (expected, target) = match direction {
        Direction::Undo => (&change.after, &change.before),
        Direction::Redo => (&change.before, &change.after),
    };
    if &row.editable != expected.state() {
        editor_history::invalidate_after_commit(&schedule.id);
        return Err(AppError::new(
            ErrorCode::HistoryStale,
            "The current editable state differs from this history. Undo and redo were cleared.",
        ));
    }
    Ok((row, target))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SnapshotRequest {
    schedule_id: String,
    expected_schedule_revision: i64,
    assignments: BTreeMap<String, Option<String>>,
}

#[derive(Serialize)]
pub struct SnapshotResult {
    pub applied: usize,
    pub skipped: usize,
    pub history: HistoryState,
}

/// Restore the reviewed differences as one durable edit. The schedule
/// revision protects the entire set, including locks confirmed in the UI.
pub async fn restore_snapshot(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SnapshotRequest,
) -> AppResult<SnapshotResult> {
    let total = request.assignments.len();
    let limit = crate::generation_snapshot::ASSIGNMENT_LIMIT;
    if total > limit {
        return Err(crate::local_values::input_limit_error(
            "assignments",
            limit,
            total,
        ));
    }
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let mut schedule = read_draft(
        &mut tx,
        &request.schedule_id,
        request.expected_schedule_revision,
    )
    .await?;
    editor_history::verify_live(&mut tx, &schedule).await?;
    let sources = editor_analysis::load_roster(&mut tx, &schedule).await?;
    let read = schedule.clone();
    let changes = tauri::async_runtime::spawn_blocking(move || {
        sources.plan_snapshot(&read, request.assignments)
    })
    .await
    .map_err(|_| {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Snapshot analysis could not complete.",
        )
    })??;
    let applied = changes.len();
    if applied == 0 {
        tx.rollback().await?;
    } else {
        let ids: Vec<_> = changes.keys().map(String::as_str).collect();
        let before = schedule_assignments::read_assignments(&mut tx, &schedule, &ids).await?;
        let mut after = before.clone();
        for (row, employee) in after.iter_mut().zip(changes.into_values()) {
            let target = employee.map_or(EmployeeTarget::Open, EmployeeTarget::Assign);
            schedule_assignments::employee_state(&mut tx, target, &mut row.editable).await?;
            row.editable.locked = false;
            row.editable.manually_edited = true;
            row.editable.assignment_source = schedule_assignments::AssignmentSource::Manual;
        }
        schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut after).await?;
        let replaced = before
            .iter()
            .filter_map(|row| row.editable.assigned_employee_id.as_deref());
        let gone = editor_history::gone_employees(&mut tx, replaced).await?;
        tx.commit().await?;
        editor_history::record_rebuild_after_commit(
            &schedule,
            &before,
            &after,
            Some("Restore draft snapshot".into()),
        );
        editor_history::do_without(&schedule.id, &gone);
    }
    Ok(SnapshotResult {
        applied,
        skipped: total - applied,
        history: editor_history::state(&schedule.id),
    })
}

/// Step back or forward through a rebuild. It puts back what was saved before,
/// except for people who are gone, whose shifts stay open. It asks nothing and
/// reports the shifts that break a rule by now.
async fn replay_rebuild(
    mut tx: Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    mut schedule: Schedule,
    entry: &editor_history::Entry,
    direction: Direction,
    expected_assignment_revision: i64,
) -> AppResult<CommandResult<EditorOutcome>> {
    let ids: Vec<_> = entry.changes().map(|c| c.assignment_id.as_str()).collect();
    let before = schedule_assignments::read_assignments(&mut tx, &schedule, &ids).await?;
    let first = before.first().ok_or_else(stale_head)?;
    check_revision(&first.id, first.revision, expected_assignment_revision)?;
    // A snapshot can restore a lock on Undo. Redo may release that exact
    // captured lock, but never one applied outside this history.
    for (row, change) in before.iter().zip(entry.changes()) {
        let expected = match direction {
            Direction::Undo => &change.after,
            Direction::Redo => &change.before,
        };
        if &row.editable != expected.state() {
            return Err(stale_head());
        }
    }
    let mut after = before.clone();
    for (row, change) in after.iter_mut().zip(entry.changes()) {
        row.restore(match direction {
            Direction::Undo => &change.before,
            Direction::Redo => &change.after,
        })?;
    }
    let mut context = ReplayContext {
        entry_id: entry.id.clone(),
        direction,
        target_employee_id: after[0].editable.assigned_employee_id.clone(),
        target_open: after[0].editable.open_shift,
        expected_assignment_revision: first.revision,
        expected_schedule_revision: schedule.revision,
        secondary_assignment_id: None,
        expected_secondary_assignment_revision: None,
        rebuild: None,
    };
    schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut after).await?;
    let problems = restored_problems(&mut tx, &schedule, &after).await?;
    let left_open = entry.changes().zip(&after);
    context.rebuild = Some(RebuildReplay {
        left_open_count: left_open
            .filter(|(change, row)| change.left_open && row.editable.open_shift)
            .count(),
        problems,
        other_assignments: after.split_off(1),
    });
    let outcome = EditorOutcome {
        schedule,
        assignment: after.remove(0),
        secondary_assignment: None,
        history: HistoryState::default(),
        analysis: Analysis::default(),
        action: None,
        replay: Some(context),
    };
    let before: Vec<_> = before.iter().collect();
    finish_write(tx, outcome, true, &before, |outcome| {
        editor_history::replay_after_commit(
            &outcome.schedule,
            &outcome.assignment,
            outcome
                .replay
                .iter()
                .filter_map(|r| r.rebuild.as_ref())
                .flat_map(|r| &r.other_assignments),
            direction,
            &entry.id,
        )
    })
    .await
}

pub async fn replay(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: ReplayRequest,
) -> CommandResult<EditorOutcome> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: ReplayRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let schedule = schedules::read_schedule(&mut tx, &request.schedule_id).await?;
        schedules::require_draft(&schedule)?;
        if !editor_history::verify_live(&mut tx, &schedule).await? {
            return Err(AppError::new(
                ErrorCode::HistoryStale,
                "The saved schedule changed outside this history. Undo and redo were cleared.",
            ));
        }
        let entry =
            editor_history::expected_entry(&schedule.id, request.direction, &request.entry_id)?;
        check_revision(
            &schedule.id,
            schedule.revision,
            request.expected_schedule_revision,
        )?;
        if entry.primary.assignment_id != request.assignment_id
            || entry.secondary.as_ref().map(|s| &s.assignment_id)
                != request.secondary_assignment_id.as_ref()
            || entry.secondary.is_some() != request.expected_secondary_assignment_revision.is_some()
        {
            return Err(stale_head());
        }
        if matches!(entry.kind, ActionKind::Rebuild) {
            return replay_rebuild(
                tx,
                clock,
                schedule,
                &entry,
                request.direction,
                request.expected_assignment_revision,
            )
            .await;
        }
        let (row, target) = replay_target(
            &mut tx,
            &schedule,
            &entry.primary,
            request.direction,
            request.expected_assignment_revision,
        )
        .await?;
        let partner = if let Some(change) = &entry.secondary {
            let second = replay_target(
                &mut tx,
                &schedule,
                change,
                request.direction,
                request
                    .expected_secondary_assignment_revision
                    .ok_or_else(stale_head)?,
            )
            .await?;
            if row.editable.locked || second.0.editable.locked {
                return Err(AppError::new(
                    ErrorCode::AssignmentLocked,
                    "Unlock both assignments before replaying this change.",
                ));
            }
            Some(second)
        } else {
            if row.editable.locked && !entry.kind.is_lock() {
                return Err(AppError::new(
                    ErrorCode::AssignmentLocked,
                    "Unlock this assignment before replaying this action.",
                ));
            }
            None
        };
        let context = ReplayContext {
            entry_id: entry.id.clone(),
            direction: request.direction,
            target_employee_id: target.state().assigned_employee_id.clone(),
            target_open: target.state().open_shift,
            expected_assignment_revision: row.revision,
            expected_schedule_revision: schedule.revision,
            secondary_assignment_id: partner.as_ref().map(|(row, _)| row.id.clone()),
            expected_secondary_assignment_revision: partner.as_ref().map(|(row, _)| row.revision),
            rebuild: None,
        };
        let changes_employee = row.editable.assigned_employee_id != context.target_employee_id
            || row.editable.open_shift != context.target_open;
        let analysis = if partner.is_some() || changes_employee {
            analyze_change(
                &mut tx,
                &schedule,
                &row,
                context.target_employee_id.as_deref(),
                partner
                    .as_ref()
                    .map(|(other, state)| (other, state.state().assigned_employee_id.as_deref())),
                format!("replay:{}:{}", entry.id, request.direction.as_str()),
            )
            .await?
        } else {
            Analysis::default()
        };
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: row,
                    secondary_assignment: partner.map(|(other, _)| other),
                    analysis,
                    action: None,
                    replay: Some(context),
                },
            });
        }
        let (after, secondary_assignment, changed) = if let Some((other, other_target)) = &partner {
            let (first, second, changed) = schedule_assignments::write_replay_pair(
                &mut tx,
                clock,
                pair_context(&schedule, &row, other),
                target,
                other_target,
            )
            .await?;
            (first, Some(second), changed)
        } else {
            let (after, changed) = schedule_assignments::write_assignment(
                &mut tx,
                clock,
                AssignmentWriteIntent::Replay {
                    schedule_id: &schedule.id,
                    assignment_id: &row.id,
                    expected_schedule_revision: schedule.revision,
                    expected_assignment_revision: row.revision,
                    captured: target,
                    lock_transition: entry.kind.is_lock(),
                },
            )
            .await?;
            (after, None, changed)
        };
        let outcome = EditorOutcome {
            schedule,
            assignment: after,
            secondary_assignment,
            history: HistoryState::default(),
            analysis,
            action: None,
            replay: Some(context),
        };
        let before: Vec<_> = std::iter::once(&row)
            .chain(partner.as_ref().map(|(other, _)| other))
            .collect();
        finish_write(tx, outcome, changed, &before, |outcome| {
            editor_history::replay_after_commit(
                &outcome.schedule,
                &outcome.assignment,
                outcome.secondary_assignment.as_ref(),
                request.direction,
                &entry.id,
            )
        })
        .await
    }
    let schedule_id = request.schedule_id.clone();
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(mut error) => {
            error.context.history = serde_json::to_value(editor_history::state(&schedule_id)).ok();
            Err(editor_analysis::editor_error(error)).into()
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddShiftRequest {
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
    /// A new lowercase UUID from the caller. Resending it after a warning
    /// keeps the warning IDs the same.
    pub assignment_id: String,
    pub schedule_date: String,
    pub shift_position_id: String,
    pub shift_template_id: String,
    /// The whole shift falls on the day after `schedule_date`, such as
    /// 0015–0700 at the end of that day's night.
    pub starts_next_day: bool,
    pub employee_id: Option<String>,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoveShiftRequest {
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
}
#[derive(Serialize)]
pub struct RemovedShift {
    pub schedule: Schedule,
    pub assignment_id: String,
    pub history: HistoryState,
}
/// Undo and redo hold per-shift edits. Adding or removing a shift changes the
/// schedule's structure, so the history starts over.
fn restart_history(schedule_id: &str) -> (HistoryState, Vec<AppError>) {
    let warning = editor_history::invalidate_after_commit(schedule_id);
    (
        editor_history::state(schedule_id),
        warning.into_iter().collect(),
    )
}
/// Add a one-off shift to a day of a draft, open or for one employee. It is
/// the draft's own: generation never makes one and a week copy leaves it out.
pub async fn add_shift(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: AddShiftRequest,
) -> CommandResult<EditorOutcome> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: AddShiftRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        if uuid::Uuid::parse_str(&request.assignment_id)
            .map(|id| id.hyphenated().to_string())
            .ok()
            .as_deref()
            != Some(request.assignment_id.as_str())
        {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "A new shift needs a new lowercase UUID.",
            ));
        }
        let employee = match request.employee_id.as_deref() {
            Some(id) if trimmed_required_text(id)? != id => {
                return Err(AppError::new(
                    ErrorCode::InvalidEmployee,
                    "Choose an employee from the list.",
                ));
            }
            other => other,
        };
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        editor_history::verify_live(&mut tx, &schedule).await?;
        let date = crate::local_values::LocalDate::parse(&request.schedule_date)?;
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
                .bind(&schedule.id)
                .fetch_one(&mut *tx)
                .await?;
        if count >= crate::generation_snapshot::ASSIGNMENT_LIMIT as i64 {
            return Err(AppError::new(
                ErrorCode::InvalidSchedule,
                "This schedule has as many shifts as it can hold.",
            ));
        }
        // Any coverage slot of the day carries the day's coverage and holiday.
        let base = sqlx::query_as::<_, Assignment>(
            "SELECT * FROM schedule_assignments
             WHERE schedule_id=? AND schedule_date=? AND coverage_item_id IS NOT NULL
             ORDER BY coverage_sort_order_snapshot,coverage_slot_index_snapshot,id LIMIT 1",
        )
        .bind(&schedule.id)
        .bind(date.format())
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| {
            let day = date.format();
            let inside = schedule.start_date <= day && day <= schedule.end_date;
            AppError::new(
                ErrorCode::InvalidDate,
                if inside {
                    "This day has no coverage, so a shift cannot be added to it."
                } else {
                    "Choose a date inside this schedule."
                },
            )
        })?;
        let (base, ..) =
            schedule_assignments::ValidatedCoverageSlot::from_assignment(base, &schedule)?;
        let position = crate::positions::read_position(&mut tx, &request.shift_position_id).await?;
        let shift =
            crate::shift_templates::read_template(&mut tx, &request.shift_template_id).await?;
        let (slot, _) = schedule_assignments::ValidatedCoverageSlot::extra(
            &base,
            &position,
            &shift,
            i64::from(request.starts_next_day),
        )
        .map_err(|error| {
            AppError::new(
                ErrorCode::InvalidAssignment,
                if matches!(error.code, ErrorCode::InvalidCoverageOffset) {
                    "This shift runs past midnight, so it cannot start on the next day."
                } else {
                    "Choose an active position and shift."
                },
            )
        })?;
        // A rolled-back attempt must answer with the schedule as it is saved.
        let saved = schedule.clone();
        let row = schedule_assignments::insert_extra(
            &mut tx,
            clock,
            &mut schedule,
            request.assignment_id,
            slot,
        )
        .await?;
        let Some(employee) = employee else {
            tx.commit().await?;
            let (history, warnings) = restart_history(&schedule.id);
            return Ok(CommandResult::Success {
                data: EditorOutcome {
                    schedule,
                    assignment: row,
                    secondary_assignment: None,
                    history,
                    analysis: Analysis::default(),
                    action: None,
                    replay: None,
                },
                warnings,
            });
        };
        let analysis = analyze_change(
            &mut tx,
            &schedule,
            &row,
            Some(employee),
            None,
            "replace_assignment".into(),
        )
        .await?;
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&saved.id),
                    schedule: saved,
                    assignment: row,
                    secondary_assignment: None,
                    analysis,
                    action: None,
                    replay: None,
                },
            });
        }
        let (after, _) = schedule_assignments::write_assignment(
            &mut tx,
            clock,
            AssignmentWriteIntent::Edit {
                schedule_id: &schedule.id,
                assignment_id: &row.id,
                expected_schedule_revision: schedule.revision,
                expected_assignment_revision: row.revision,
                target: EditableTarget::Employee(EmployeeTarget::Assign(employee.to_owned())),
            },
        )
        .await?;
        let schedule = schedules::read_schedule(&mut tx, &schedule.id).await?;
        tx.commit().await?;
        let (history, warnings) = restart_history(&schedule.id);
        Ok(CommandResult::Success {
            data: EditorOutcome {
                schedule,
                assignment: after,
                secondary_assignment: None,
                history,
                analysis,
                action: None,
                replay: None,
            },
            warnings,
        })
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
/// Remove a shift that was added to a draft. Coverage slots stay; mark one
/// open instead.
pub async fn remove_shift(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RemoveShiftRequest,
) -> CommandResult<RemovedShift> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: RemoveShiftRequest,
    ) -> AppResult<CommandResult<RemovedShift>> {
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        let row = schedule_assignments::read_assignment(&mut tx, &schedule, &request.assignment_id)
            .await?;
        check_revision(&row.id, row.revision, request.expected_assignment_revision)?;
        schedule_assignments::delete_extra(&mut tx, clock, &mut schedule, &row).await?;
        tx.commit().await?;
        let (history, warnings) = restart_history(&schedule.id);
        Ok(CommandResult::Success {
            data: RemovedShift {
                schedule,
                assignment_id: row.id,
                history,
            },
            warnings,
        })
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
