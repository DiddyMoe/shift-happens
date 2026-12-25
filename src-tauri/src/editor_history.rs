//! Non-authoritative, process-only history; the coordinator orders commits and maintenance.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    schedule_assignments::{
        Assignment, AssignmentEditable, EditableAssignmentState, verify_assignment,
    },
    schedule_editor::ActionKind,
    schedules::Schedule,
};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, Transaction};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

const HISTORY_LIMIT: usize = 100;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Undo,
    Redo,
}
impl Direction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Undo => "undo",
            Self::Redo => "redo",
        }
    }
}
#[derive(Clone)]
pub(crate) struct Change {
    pub assignment_id: String,
    pub before: EditableAssignmentState,
    pub after: EditableAssignmentState,
    /// Its person on one side is gone, so that side is an open shift.
    pub left_open: bool,
}
impl Change {
    fn capture(before: &Assignment, after: &Assignment) -> Self {
        Self {
            assignment_id: after.id.clone(),
            before: EditableAssignmentState::capture(before),
            after: EditableAssignmentState::capture(after),
            left_open: false,
        }
    }
    /// Whether replaying this puts one of these employees back on the shift.
    fn restores(&self, direction: Direction, employees: &[String]) -> bool {
        let (from, to) = match direction {
            Direction::Undo => (&self.after, &self.before),
            Direction::Redo => (&self.before, &self.after),
        };
        let target = &to.state().assigned_employee_id;
        *target != from.state().assigned_employee_id
            && target.as_ref().is_some_and(|id| employees.contains(id))
    }
}
#[derive(Clone)]
pub(crate) struct Entry {
    pub id: String,
    pub kind: ActionKind,
    pub primary: Change,
    pub secondary: Option<Change>,
    /// The other shifts of a rebuild, which is one step however many it changed.
    pub others: Vec<Change>,
    pub summary: Option<String>,
}
impl Entry {
    pub(crate) fn changes(&self) -> impl Iterator<Item = &Change> {
        std::iter::once(&self.primary)
            .chain(&self.secondary)
            .chain(&self.others)
    }
    /// Make this step do without these employees. False when it can't be taken
    /// any more. A rebuild leaves their shifts open and puts back the rest.
    /// `opened` collects those shifts, whose older steps no longer fit.
    fn do_without(
        &mut self,
        direction: Direction,
        employees: &[String],
        opened: &mut BTreeSet<String>,
    ) -> bool {
        if self.changes().any(|c| opened.contains(&c.assignment_id)) {
            return false;
        }
        if !self.changes().any(|c| c.restores(direction, employees)) {
            return true;
        }
        if !matches!(self.kind, ActionKind::Rebuild) {
            return false;
        }
        for change in std::iter::once(&mut self.primary).chain(&mut self.others) {
            if !change.restores(direction, employees) {
                continue;
            }
            match direction {
                Direction::Undo => change.before.open(),
                Direction::Redo => change.after.open(),
            }
            change.left_open = true;
            opened.insert(change.assignment_id.clone());
        }
        self.changes().any(|c| c.before.state() != c.after.state())
    }
}
#[derive(Clone)]
struct Baseline {
    revision: i64,
    state: AssignmentEditable,
}
#[derive(Default)]
struct History {
    // The state before the first retained edit moves when older edits expire.
    base_id: Option<String>,
    entries: Vec<Entry>,
    cursor: usize,
    schedule_revision: i64,
    rows: BTreeMap<String, Baseline>,
}
#[derive(Clone, Serialize)]
pub struct Head {
    pub entry_id: String,
    pub direction: Direction,
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub action: ActionKind,
    pub secondary_assignment_id: Option<String>,
    pub expected_secondary_assignment_revision: Option<i64>,
    pub summary: Option<String>,
}
#[derive(Clone, Default, Serialize)]
pub struct HistoryState {
    pub undo: Option<Head>,
    pub redo: Option<Head>,
    pub step_ids: Vec<String>,
    pub undo_count: usize,
    pub redo_count: usize,
    pub unavailable: bool,
}
impl History {
    fn entry(&self, direction: Direction) -> Option<&Entry> {
        let index = match direction {
            Direction::Undo => self.cursor.checked_sub(1)?,
            Direction::Redo => self.cursor,
        };
        self.entries.get(index)
    }
    fn track(&mut self, row: &Assignment) {
        self.rows.insert(
            row.id.clone(),
            Baseline {
                revision: row.revision,
                state: row.editable.clone(),
            },
        );
    }
    /// Add the newest step, in place of any that were undone.
    fn push(&mut self, schedule: &Schedule, entry: Entry) {
        self.base_id
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
        self.entries.truncate(self.cursor);
        self.entries.push(entry);
        if self.entries.len() > HISTORY_LIMIT {
            self.base_id = Some(self.entries.remove(0).id);
        }
        self.cursor = self.entries.len();
        self.schedule_revision = schedule.revision;
    }
    fn forget_unused_rows(&mut self) {
        let used: BTreeSet<_> = self
            .entries
            .iter()
            .flat_map(Entry::changes)
            .map(|change| &change.assignment_id)
            .collect();
        self.rows.retain(|id, _| used.contains(id));
    }
    /// Leave out these employees, who are gone for good. A rebuild keeps their
    /// shifts open. Any other step that would put one of them back is dropped,
    /// with the steps that can only be reached through it.
    fn do_without(&mut self, employees: &[String]) {
        let (done, undone) = self.entries.split_at_mut(self.cursor);
        let mut opened = BTreeSet::new();
        let first = done
            .iter_mut()
            .rposition(|e| !e.do_without(Direction::Undo, employees, &mut opened))
            .map_or(0, |i| i + 1);
        opened.clear();
        let redos = undone
            .iter_mut()
            .position(|e| !e.do_without(Direction::Redo, employees, &mut opened))
            .unwrap_or(undone.len());
        self.entries.truncate(self.cursor + redos);
        if first > 0 {
            self.base_id = Some(self.entries[first - 1].id.clone());
            self.entries.drain(..first);
        }
        self.cursor -= first;
        self.forget_unused_rows();
    }
    fn head(&self, direction: Direction) -> Option<Head> {
        let entry = self.entry(direction)?;
        let (secondary_assignment_id, expected_secondary_assignment_revision) =
            if let Some(sec) = &entry.secondary {
                (
                    Some(sec.assignment_id.clone()),
                    Some(self.rows.get(&sec.assignment_id)?.revision),
                )
            } else {
                (None, None)
            };
        Some(Head {
            entry_id: entry.id.clone(),
            direction,
            assignment_id: entry.primary.assignment_id.clone(),
            expected_assignment_revision: self.rows.get(&entry.primary.assignment_id)?.revision,
            expected_schedule_revision: self.schedule_revision,
            action: entry.kind,
            secondary_assignment_id,
            expected_secondary_assignment_revision,
            summary: entry.summary.clone(),
        })
    }
    fn state(&self) -> HistoryState {
        HistoryState {
            undo: self.head(Direction::Undo),
            redo: self.head(Direction::Redo),
            step_ids: self
                .base_id
                .iter()
                .chain(self.entries.iter().map(|e| &e.id))
                .cloned()
                .collect(),
            undo_count: self.cursor,
            redo_count: self.entries.len() - self.cursor,
            unavailable: false,
        }
    }
}
pub struct EditorHistoryStore {
    data: Mutex<BTreeMap<String, History>>,
    disabled: AtomicBool,
}
static STORE: EditorHistoryStore = EditorHistoryStore {
    data: Mutex::new(BTreeMap::new()),
    disabled: AtomicBool::new(false),
};
pub(crate) fn unavailable_warning() -> AppError {
    AppError::new(
        ErrorCode::HistoryUnavailable,
        "The database change was saved. Undo and redo are unavailable; reload the schedule.",
    )
}
fn disabled() -> HistoryState {
    HistoryState {
        unavailable: true,
        ..HistoryState::default()
    }
}
impl EditorHistoryStore {
    // A poisoned mutex/panic makes the entire store unreachable without ever
    // turning an already committed write into an error response. No DB await here.
    fn maintain<R>(
        &self,
        operation: impl FnOnce(&mut BTreeMap<String, History>) -> R,
    ) -> Option<R> {
        if self.disabled.load(Ordering::SeqCst) {
            return None;
        }
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut data = self.data.lock().ok()?;
            Some(operation(&mut data))
        }));
        match outcome {
            Ok(Some(result)) => Some(result),
            _ => {
                self.disabled.store(true, Ordering::SeqCst);
                None
            }
        }
    }
}
pub(crate) fn invalidate_after_commit(schedule_id: &str) -> Option<AppError> {
    STORE
        .maintain(|data| {
            data.remove(schedule_id);
        })
        .is_none()
        .then(unavailable_warning)
}
pub(crate) fn state(schedule_id: &str) -> HistoryState {
    STORE
        .maintain(|data| {
            data.get(schedule_id)
                .map(History::state)
                .unwrap_or_default()
        })
        .unwrap_or_else(disabled)
}
/// Copy narrow tracked rows, release mutex, then read the live DB under coordinator.
/// Delayed caller expectations are checked later and never invalidate valid history.
pub(crate) async fn verify_live(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
) -> AppResult<bool> {
    let saved = STORE
        .maintain(|data| {
            let history = data.get(&schedule.id)?;
            let employees: BTreeSet<String> = history
                .entries
                .iter()
                .flat_map(Entry::changes)
                .flat_map(|change| [&change.before, &change.after])
                .filter_map(|side| side.state().assigned_employee_id.clone())
                .collect();
            Some((history.schedule_revision, history.rows.clone(), employees))
        })
        .flatten();
    let Some((revision, rows, employees)) = saved else {
        return Ok(true);
    };
    let current = if revision != schedule.revision {
        false
    } else {
        // Drive primary-key lookups from the bounded list of tracked IDs.
        // A missing row or retained link invalidates history. A failed query
        // must leave it intact so the caller can retry.
        let live = sqlx::query_as::<_, Assignment>(
            "SELECT a.* FROM json_each(?) ids CROSS JOIN schedule_assignments a
             WHERE a.id = ids.value AND a.schedule_id = ?
               AND EXISTS (SELECT 1 FROM coverage_templates WHERE id = a.coverage_template_id)
               AND (a.coverage_item_id IS NULL OR EXISTS (SELECT 1 FROM coverage_template_items WHERE id = a.coverage_item_id))
               AND EXISTS (SELECT 1 FROM shift_positions WHERE id = a.shift_position_id)
               AND EXISTS (SELECT 1 FROM shift_templates WHERE id = a.shift_template_id)
               AND (a.holiday_id IS NULL OR EXISTS (SELECT 1 FROM holidays WHERE id = a.holiday_id))
               AND (a.assigned_employee_id IS NULL OR EXISTS (SELECT 1 FROM employees WHERE id = a.assigned_employee_id))",
        )
        .bind(crate::schedule_sources::json_ids(rows.keys().map(String::as_str))?)
        .bind(&schedule.id)
        .fetch_all(&mut **tx)
        .await?;
        live.len() == rows.len()
            && live.iter().all(|row| {
                verify_assignment(row, schedule).is_ok()
                    && rows.get(&row.id).is_some_and(|baseline| {
                        row.revision == baseline.revision && row.editable == baseline.state
                    })
            })
    };
    if !current {
        invalidate_after_commit(&schedule.id);
        return Ok(false);
    }
    let gone = gone_employees(tx, employees.iter().map(String::as_str)).await?;
    do_without(&schedule.id, &gone);
    Ok(true)
}
/// The ones who were deleted or archived. Both are permanent, so no step can put
/// that person back. An inactive employee can be made active again, so their
/// steps stay as they are.
pub(crate) async fn gone_employees(
    tx: &mut Transaction<'_, Sqlite>,
    employees: impl Iterator<Item = &str>,
) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT ids.value FROM json_each(?) ids
         WHERE NOT EXISTS (SELECT 1 FROM employees WHERE id = ids.value AND archived_at IS NULL)",
    )
    .bind(crate::schedule_sources::json_ids(employees)?)
    .fetch_all(&mut **tx)
    .await?)
}
pub(crate) fn do_without(schedule_id: &str, gone: &[String]) {
    if gone.is_empty() {
        return;
    }
    STORE.maintain(|data| {
        if let Some(history) = data.get_mut(schedule_id) {
            history.do_without(gone);
        }
    });
}
pub(crate) fn expected_entry(
    schedule_id: &str,
    direction: Direction,
    entry_id: &str,
) -> AppResult<Entry> {
    let entry = STORE
        .maintain(|data| {
            let history = data.get(schedule_id)?;
            let head = history.head(direction)?;
            if head.entry_id != entry_id {
                return None;
            }
            history.entry(direction).cloned()
        })
        .flatten();
    entry.ok_or_else(|| {
        if STORE.disabled.load(Ordering::SeqCst) {
            AppError::new(
                ErrorCode::HistoryUnavailable,
                "Undo and redo are unavailable. Reload the schedule.",
            )
        } else {
            AppError::new(
                ErrorCode::HistoryStale,
                "This step can no longer be undone or redone. Its employee may have been archived or deleted. Reload the schedule to refresh Undo and Redo.",
            )
        }
    })
}
fn slot(row: &Assignment) -> String {
    format!(
        "{} ({})",
        row.structure.position_label(),
        row.structure.schedule_date
    )
}
fn assignee(row: &Assignment) -> &str {
    row.editable
        .employee_display_name_snapshot
        .as_deref()
        .unwrap_or("employee")
}
fn single_summary(kind: ActionKind, after: &Assignment) -> String {
    let slot = slot(after);
    match kind {
        ActionKind::Assign | ActionKind::AssignPair => {
            format!("Assign {} to {slot}", assignee(after))
        }
        ActionKind::Open => format!("Mark {slot} open"),
        ActionKind::Note => format!("Update note on {slot}"),
        ActionKind::Lock => format!("Lock {slot}"),
        ActionKind::Unlock => format!("Unlock {slot}"),
        ActionKind::Swap => format!("Swap {slot}"),
        ActionKind::Rebuild => format!("Rebuild {slot}"),
    }
}
fn pair_summary(after_first: &Assignment, after_second: &Assignment) -> String {
    format!(
        "Assign {} to {} and {} to {}",
        assignee(after_first),
        slot(after_first),
        assignee(after_second),
        slot(after_second),
    )
}
fn swap_summary(before_first: &Assignment, before_second: &Assignment) -> String {
    let who_a = before_first
        .editable
        .employee_display_name_snapshot
        .as_deref()
        .unwrap_or("Open shift");
    let who_b = before_second
        .editable
        .employee_display_name_snapshot
        .as_deref()
        .unwrap_or("Open shift");
    format!("Swap {who_a} & {who_b}")
}
pub(crate) fn record_after_commit(
    schedule: &Schedule,
    before: &Assignment,
    after: &Assignment,
    kind: ActionKind,
    partner: Option<(&Assignment, &Assignment)>,
) {
    STORE.maintain(|data| {
        let history = data.entry(schedule.id.clone()).or_default();
        history.push(
            schedule,
            Entry {
                id: uuid::Uuid::new_v4().to_string(),
                kind,
                primary: Change::capture(before, after),
                secondary: partner.map(|(before, after)| Change::capture(before, after)),
                others: Vec::new(),
                summary: Some(match partner {
                    Some((_, other_after)) if matches!(kind, ActionKind::AssignPair) => {
                        pair_summary(after, other_after)
                    }
                    Some((other, _)) => swap_summary(before, other),
                    None => single_summary(kind, after),
                }),
            },
        );
        history.track(after);
        if let Some((_, other)) = partner {
            history.track(other);
        }
        history.forget_unused_rows();
    });
}
/// One step for a rebuild or snapshot. Both lists hold the same shifts in one order.
pub(crate) fn record_rebuild_after_commit(
    schedule: &Schedule,
    before: &[Assignment],
    after: &[Assignment],
    summary: Option<String>,
) {
    let mut changes = before.iter().zip(after).map(|(b, a)| Change::capture(b, a));
    let Some(primary) = changes.next() else {
        return;
    };
    let others: Vec<_> = changes.collect();
    let summary = summary.unwrap_or_else(|| match (after, others.len()) {
        ([only], _) => single_summary(ActionKind::Rebuild, only),
        (_, others) => format!("Rebuild {} shifts", others + 1),
    });
    STORE.maintain(|data| {
        let history = data.entry(schedule.id.clone()).or_default();
        history.push(
            schedule,
            Entry {
                id: uuid::Uuid::new_v4().to_string(),
                kind: ActionKind::Rebuild,
                primary,
                secondary: None,
                others,
                summary: Some(summary),
            },
        );
        for row in after {
            history.track(row);
        }
        history.forget_unused_rows();
    });
}
pub(crate) fn replay_after_commit<'a>(
    schedule: &Schedule,
    after: &Assignment,
    others: impl IntoIterator<Item = &'a Assignment>,
    direction: Direction,
    entry_id: &str,
) {
    STORE.maintain(|data| {
        let Some(history) = data.get_mut(&schedule.id) else {
            return;
        };
        if history
            .head(direction)
            .is_none_or(|h| h.entry_id != entry_id)
        {
            data.remove(&schedule.id);
            return;
        }
        match direction {
            Direction::Undo => history.cursor -= 1,
            Direction::Redo => history.cursor += 1,
        }
        history.schedule_revision = schedule.revision;
        history.track(after);
        for other in others {
            history.track(other);
        }
    });
}
