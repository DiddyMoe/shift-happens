//! Rebuild coverage from the destination dates, then try only the source assignee.
//! Preview is read-only. Saving recomputes the plan under the schedule write gate.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    generation::{self, Preference, Workload},
    generation_inputs::{self, arithmetic_error},
    generation_snapshot::ASSIGNMENT_LIMIT,
    local_values::LocalDate,
    metadata::MetadataClock,
    rule_facts::MaterialFacts,
    schedule_assignments::{
        Assignment, GeneratedEmployee, GeneratedSchedulePlan, PlannedAssignment,
        store_generated_plan, verify_assignment,
    },
    schedule_write::SCHEDULE_WRITES,
    schedules::{self, Schedule},
    text::normalize_required_text,
};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    source_id: String,
    source_revision: i64,
    source_start: String,
    destination_start: String,
    name: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Confirm {
    request: Request,
    token: String,
}
#[derive(Serialize)]
pub struct Preview {
    pub token: String,
    pub rows: Vec<Decision>,
    pub unmatched: usize,
    /// Extra shifts in the source week. They are not copied.
    pub extras: usize,
}
#[derive(Serialize)]
pub struct Decision {
    date: String,
    position: String,
    slot_index: i64,
    required_count: i64,
    start: String,
    end: String,
    employee: Option<String>,
    copy_as: Option<String>,
    copied: bool,
    reasons: Vec<Reason>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Reason {
    Block(generation::ExclusionReason),
    Message(&'static str),
}
impl From<&'static str> for Reason {
    fn from(value: &'static str) -> Self {
        Self::Message(value)
    }
}

fn stale() -> AppError {
    AppError::new(
        ErrorCode::StaleRevision,
        "The source or proposed schedule changed. Refresh the week preview and review it again.",
    )
}

async fn prepare(
    tx: &mut Transaction<'_, Sqlite>,
    request: Request,
) -> AppResult<(Preview, GeneratedSchedulePlan)> {
    let name = normalize_required_text(&request.name)?;
    let source = schedules::read_schedule(tx, &request.source_id).await?;
    if source.revision != request.source_revision {
        return Err(stale());
    }
    let from = LocalDate::parse(&request.source_start)?;
    let through = from.add_days(6)?;
    let start = LocalDate::parse(&request.destination_start)?;
    let end = start.add_days(6)?;
    if from < LocalDate::parse(&source.start_date)?
        || through > LocalDate::parse(&source.end_date)?
        || from.weekday() != start.weekday()
        || from == start
    {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "Choose seven days within the source schedule and a different destination starting on the same weekday.",
        ));
    }
    let rows = sqlx::query_as::<_, Assignment>("SELECT * FROM schedule_assignments WHERE schedule_id=? AND schedule_date BETWEEN ? AND ? LIMIT ?")
        .bind(&source.id).bind(from.format()).bind(through.format()).bind(ASSIGNMENT_LIMIT as i64 + 1).fetch_all(&mut **tx).await?;
    if rows.len() > ASSIGNMENT_LIMIT {
        return Err(crate::local_values::input_limit_error(
            "assignments",
            ASSIGNMENT_LIMIT,
            rows.len(),
        ));
    }
    let labels = crate::roster_labels::Labels::read(
        tx,
        &source.id,
        crate::roster_labels::Source::Assignments,
    )
    .await?;
    let inputs = generation_inputs::preflight(tx, start, end, None)
        .await
        .map_err(generation_inputs::generation_error)?;
    tauri::async_runtime::spawn_blocking(move || {
        let inputs = inputs.expand()?;
        let mut facts = MaterialFacts::new("create_week_copy", "preview");
        facts.text(&serde_json::to_string(&request).map_err(|_| arithmetic_error())?);
        facts.text(&inputs.snapshot.canonical_json()?);
        let mut old = BTreeMap::new();
        let mut extras = 0;
        for row in rows {
            verify_assignment(&row, &source)?;
            let Some(item) = row.structure.coverage_item_id.clone() else {
                extras += 1;
                continue;
            };
            let key = (
                LocalDate::parse(&row.structure.schedule_date)?.days_since(from),
                item,
                row.structure.coverage_slot_index_snapshot,
            );
            if old.insert(key, row).is_some() {
                return Err(AppError::new(
                    ErrorCode::DuplicatePlannedSlot,
                    "Duplicate source shift. Choose another week.",
                ));
            }
        }
        let staff: BTreeMap<_, _> = inputs
            .employees
            .iter()
            .enumerate()
            .map(|(i, e)| (e.id.as_str(), i))
            .collect();
        let mut workload: Vec<_> = inputs
            .employees
            .iter()
            .map(|_| Workload::default())
            .collect();
        let mut decisions = Vec::with_capacity(inputs.slots.len());
        let mut selected = Vec::with_capacity(inputs.slots.len());
        let mut copied_staff = BTreeSet::new();
        for (index, slot) in inputs.slots.iter().enumerate() {
            let s = slot.slot.structure();
            facts.text(&serde_json::to_string(s).map_err(|_| arithmetic_error())?);
            let previous = old.remove(&(
                slot.date.days_since(start),
                s.coverage_item_id.clone().ok_or_else(arithmetic_error)?,
                s.coverage_slot_index_snapshot,
            ));
            let mut reasons = Vec::new();
            let mut employee = None;
            let mut label = None;
            if let Some(prev) = previous {
                let p = prev.structure;
                label = prev.editable.employee_display_name_snapshot;
                if let (Some(id), Some(name)) = (&prev.editable.assigned_employee_id, &mut label) {
                    labels.apply(id, name);
                }
                if p.shift_template_id != s.shift_template_id
                    || p.shift_position_id != s.shift_position_id
                    || p.shift_start_snapshot != s.shift_start_snapshot
                    || p.shift_end_snapshot != s.shift_end_snapshot
                    || p.coverage_start_offset_snapshot != s.coverage_start_offset_snapshot
                    || p.coverage_end_offset_snapshot != s.coverage_end_offset_snapshot
                {
                    reasons.push("coverage_changed".into());
                } else if let Some(id) = prev.editable.assigned_employee_id {
                    if let Some(&i) = staff.get(id.as_str()) {
                        match generation::evaluate(
                            &inputs.rules,
                            &workload[i],
                            index,
                            i,
                            start,
                            end,
                            generation::EvaluationMode::Generate,
                        )? {
                            Err(blockers) => {
                                reasons.extend(blockers.into_iter().map(Reason::Block));
                            }
                            Ok(c) if c.rank.requested_pto => {
                                reasons.push("requested_pto_overlap".into())
                            }
                            Ok(c) => {
                                if c.rank.overtime > 0 {
                                    reasons.push("projected_overtime".into());
                                }
                                if c.rank.availability == Preference::Mismatch {
                                    reasons.push("preferred_availability_not_met".into());
                                }
                                if c.rank.time == Preference::Mismatch {
                                    reasons.push("preferred_time_mismatch".into());
                                }
                                workload[i].select(slot, index)?;
                                facts.text(&id);
                                copied_staff.insert(i);
                                employee = Some(i);
                            }
                        }
                    } else {
                        reasons.push("employee_ineligible".into());
                    }
                } else {
                    reasons.push("source_open".into());
                }
            } else {
                reasons.push("new_slot".into());
            }
            let decision = Decision {
                date: s.schedule_date.clone(),
                position: s
                    .position_display_snapshot
                    .clone()
                    .unwrap_or_else(|| s.position_name_snapshot.clone()),
                slot_index: s.coverage_slot_index_snapshot,
                required_count: s.coverage_required_count_snapshot,
                start: s.actual_start_datetime.clone(),
                end: s.actual_end_datetime.clone(),
                employee: label,
                copy_as: None,
                copied: employee.is_some(),
                reasons,
            };
            decisions.push(decision);
            selected.push(employee);
        }
        // A profile may have been renamed since the source was saved. Number
        // duplicate names using only the people actually copied, as the new
        // roster will. Bind the displayed change to the confirmation token.
        let destination =
            crate::roster_labels::Labels::from_names(copied_staff.into_iter().map(|i| {
                let e = &inputs.employees[i];
                (e.id.clone(), e.data.display_name.clone())
            }));
        let mut assignments = Vec::with_capacity(selected.len());
        for ((slot, index), decision) in inputs
            .rules
            .slots
            .into_iter()
            .zip(selected)
            .zip(&mut decisions)
        {
            let employee = if let Some(i) = index {
                let e = &inputs.rules.employees[i];
                let mut display = e.data.display_name.clone();
                destination.apply(&e.id, &mut display);
                if decision.employee.as_ref() != Some(&display) {
                    decision.copy_as = Some(display);
                }
                Some(GeneratedEmployee::from_employee(e)?)
            } else {
                None
            };
            facts.text(&serde_json::to_string(decision).map_err(|_| arithmetic_error())?);
            assignments.push(PlannedAssignment {
                slot: slot.slot,
                employee,
            });
        }
        Ok((
            Preview {
                token: facts.finish(),
                rows: decisions,
                unmatched: old.len(),
                extras,
            },
            GeneratedSchedulePlan {
                name,
                start_date: start.format(),
                end_date: end.format(),
                notes: None,
                snapshot: inputs.snapshot,
                assignments,
                extras: Vec::new(),
            },
        ))
    })
    .await
    .map_err(|_| arithmetic_error())?
}

pub async fn preview(pool: &SqlitePool, request: Request) -> AppResult<Preview> {
    let mut tx = pool.begin().await?;
    let (preview, _) = prepare(&mut tx, request).await?;
    tx.rollback().await?;
    Ok(preview)
}

pub async fn create(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    confirm: Confirm,
) -> AppResult<Schedule> {
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let (preview, plan) = prepare(&mut tx, confirm.request).await?;
    if preview.token != confirm.token {
        return Err(stale());
    }
    let schedule = store_generated_plan(&mut tx, clock, plan).await?;
    tx.commit().await?;
    Ok(schedule)
}
