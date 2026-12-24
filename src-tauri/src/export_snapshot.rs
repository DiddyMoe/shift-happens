//! One bounded, owned historical interpretation shared by XLSX, PDF and print.
//! Only this load phase can access SQLite; its dedicated read-only connection
//! and transaction are explicitly closed on every outcome before materialization.
use crate::{
    database::{self, DatabasePaths},
    error::{AppError, AppResult, DIAGNOSTIC_LIMIT, ErrorCode},
    local_values::LocalDate,
    metadata::{MetadataClock, clock_timestamp},
    roster_labels::{Labels, Source},
};
use serde::{Deserialize, Serialize};
use sqlx::{Connection, Row, Sqlite, Transaction, sqlite::SqliteRow};

mod row;
use row::build_row;

const BATCH_ROWS: usize = 128;
const BATCH_BYTES: usize = 1_048_576;
const EXPORT_ORDER: &str = "schedule_date,coverage_sort_order_snapshot,coverage_slot_index_snapshot,actual_start_datetime,id";

pub const XLSX_ROW_LIMIT: usize = 100_000;
pub const PRINT_ROW_LIMIT: usize = 10_000;
pub const TEXT_BUDGET: usize = 67_108_864;
pub const XLSX_CELL_LIMIT: usize = 32_767;
pub const HEADERS: [&str; 20] = [
    "Schedule date",
    "Operational day",
    "Holiday",
    "Holiday set",
    "Coverage",
    "Slot",
    "Position",
    "Shift",
    "Shift time",
    "Actual start",
    "Actual end",
    "Employee",
    "State",
    "Paid minutes",
    "Paid h:mm",
    "Lunch minutes",
    "Locked",
    "Source",
    "Manually edited",
    "Notes",
];
pub const COMPACT_HEADERS: [&str; 10] = [
    "Date",
    "Day",
    "Holiday",
    "Slot",
    "Position",
    "Shift / time",
    "Actual time",
    "Employee / state",
    "Paid",
    "Flags",
];
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Xlsx,
    Pdf,
    Print,
}
impl ExportFormat {
    pub fn name(self) -> &'static str {
        match self {
            Self::Xlsx => "xlsx",
            Self::Pdf => "pdf",
            Self::Print => "print",
        }
    }
    pub fn row_limit(self) -> usize {
        match self {
            Self::Xlsx => XLSX_ROW_LIMIT,
            _ => PRINT_ROW_LIMIT,
        }
    }
}
#[derive(Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum ExportCell {
    Text(String),
    Integer(i64),
}
impl ExportCell {
    // Borrowed so PDF layout can compare and format cells without copying notes.
    pub fn text(&self) -> std::borrow::Cow<'_, str> {
        match self {
            Self::Text(v) => v.into(),
            Self::Integer(v) => v.to_string().into(),
        }
    }
}
#[derive(Serialize)]
pub struct DetailField {
    pub label: &'static str,
    pub value: String,
}
#[derive(Serialize)]
pub struct ExportRow {
    pub detail_key: String,
    /// First row for this employee in this wall grid. Never a database ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_group: Option<usize>,
    pub cells: [ExportCell; 20],
    pub compact: [String; 10],
    pub details: Vec<DetailField>,
}
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportDiagnosticCode {
    LegacyControlReplaced,
    IncompleteEmployeeSnapshot,
    UnknownAssignedEmployee,
}
#[derive(Serialize)]
pub struct ExportDiagnostic {
    pub code: ExportDiagnosticCode,
    pub row: Option<usize>,
    pub field: String,
}
#[derive(Serialize)]
pub struct PdfPages {
    pub roster: usize,
    pub appendix: usize,
}
#[derive(Serialize)]
pub struct ExportSnapshot {
    pub compact_manager: bool,
    pub pdf_pages: Option<PdfPages>,
    pub staff_copy: bool,
    pub assignment_count: usize,
    pub schedule_id: String,
    pub schedule_name: String,
    pub start_date: String,
    pub end_date: String,
    pub status: String,
    pub archived_at: Option<String>,
    pub revision: i64,
    pub exported_at_utc: String,
    pub schedule_notes: String,
    pub rows: Vec<ExportRow>,
    pub diagnostics: Vec<ExportDiagnostic>,
    pub omitted_diagnostic_count: usize,
    pub text_bytes: usize,
    pub xlsx_available: bool,
}
impl ExportSnapshot {
    pub fn workbook_columns(&self) -> &'static [usize] {
        if self.staff_copy {
            &[0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
        } else {
            &[
                0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
            ]
        }
    }
    pub fn metadata(&self) -> [String; 6] {
        [
            format!("Schedule: {}", self.schedule_name),
            if self.staff_copy {
                "Staff copy".to_owned()
            } else if self.compact_manager {
                "Manager summary".to_owned()
            } else {
                format!("ID: {}", self.schedule_id)
            },
            format!("Range: {} to {}", self.start_date, self.end_date),
            format!(
                "Status: {} | Archived: {}",
                self.status,
                if self.archived_at.is_some() {
                    "Yes"
                } else {
                    "No"
                }
            ),
            format!("Captured schedule revision: {}", self.revision),
            format!("Export metadata (UTC): {}", self.exported_at_utc),
        ]
    }
}
pub fn structural() -> AppError {
    AppError::new(
        ErrorCode::ExportStructureInvalid,
        "The schedule contains contradictory or invalid stored slot facts. No output was created and no data was changed.",
    )
}
pub fn text_limit(observed: usize) -> AppError {
    let mut error = AppError::new(
        ErrorCode::ExportTextBudgetExceeded,
        "The normalized schedule text exceeds the export limit. No output was created.",
    );
    error.context.observed_count = Some(observed);
    error.context.limit = Some(TEXT_BUDGET);
    error
}
pub fn row_limit(format: ExportFormat, count: usize, alternative: bool) -> AppError {
    let mut error = AppError::new(
        ErrorCode::ExportTooLargeForFormat,
        "This schedule exceeds the selected format's assignment row limit. No output was created.",
    );
    error.context.observed_count = Some(count);
    error.context.limit = Some(format.row_limit());
    error.context.diagnostics =
        Some(serde_json::json!({"format":format.name(), "xlsx_alternative":alternative}));
    error
}
pub fn paid_h_mm(minutes: i64) -> AppResult<String> {
    if minutes < 0 {
        return Err(structural());
    }
    Ok(format!("{}:{:02}", minutes / 60, minutes % 60))
}
struct TextBudget {
    used: usize,
    xlsx_available: bool,
}
impl TextBudget {
    fn measured(&self, bytes: usize) -> AppResult<usize> {
        let measured = self
            .used
            .checked_add(bytes)
            .ok_or_else(|| text_limit(usize::MAX))?;
        if measured > TEXT_BUDGET {
            return Err(text_limit(measured));
        }
        Ok(measured)
    }
    fn reserve(&mut self, bytes: usize) -> AppResult<()> {
        self.used = self.measured(bytes)?;
        Ok(())
    }
    fn copy(&mut self, value: &str) -> AppResult<String> {
        self.reserve(value.len())?;
        Ok(value.to_owned())
    }
    fn derived(&mut self, value: String) -> AppResult<String> {
        self.reserve(value.len())?;
        Ok(value)
    }
    // Count the same text for every format without allocating the print
    // table for workbooks. Each additional line contributes one newline.
    fn compact_cell(&mut self, render: bool, lines: &[&str]) -> AppResult<String> {
        let bytes = lines
            .iter()
            .try_fold(lines.len().saturating_sub(1), |sum, line| {
                sum.checked_add(line.len())
            })
            .ok_or_else(|| text_limit(usize::MAX))?;
        self.reserve(bytes)?;
        Ok(if render {
            lines.join("\n")
        } else {
            String::new()
        })
    }
}
struct Diagnostics {
    values: Vec<ExportDiagnostic>,
    omitted: usize,
}
impl Diagnostics {
    fn push(&mut self, code: ExportDiagnosticCode, row: Option<usize>, field: &str) {
        if self.values.len() < DIAGNOSTIC_LIMIT {
            self.values.push(ExportDiagnostic {
                code,
                row,
                field: field.to_owned(),
            });
        } else {
            self.omitted += 1;
        }
    }
}
// Raw SQL byte lengths are checked before fetching values. A second exact
// normalized count handles visible control replacement expansion before allocation.
fn normalized(
    budget: &mut TextBudget,
    diagnostics: &mut Diagnostics,
    value: String,
    row: Option<usize>,
    field: &str,
) -> AppResult<String> {
    // U+FFFE and U+FFFF are not XML 1.0 characters, so a workbook could not hold them.
    let replace = |c: char| {
        (c.is_control() && !matches!(c, '\n' | '\t')) || matches!(c, '\u{FFFE}' | '\u{FFFF}')
    };
    let mut bytes = value.len();
    for c in value.chars().filter(|&c| replace(c)) {
        // [U+0000] through [U+009F] or [U+FFFE]/[U+FFFF], visibly preserving the scalar.
        bytes = bytes
            .checked_add(8 - c.len_utf8())
            .ok_or_else(|| text_limit(usize::MAX))?;
    }
    budget.reserve(bytes)?;
    if bytes == value.len() {
        return Ok(value);
    }
    diagnostics.push(ExportDiagnosticCode::LegacyControlReplaced, row, field);
    let mut output = String::with_capacity(bytes);
    for c in value.chars() {
        if replace(c) {
            use std::fmt::Write;
            write!(output, "[U+{:04X}]", u32::from(c)).map_err(|_| structural())?;
        } else {
            output.push(c);
        }
    }
    Ok(output)
}
async fn preflight_schedule(
    tx: &mut Transaction<'_, Sqlite>,
    columns: &[&str],
    schedule_id: &str,
    budget: &TextBudget,
) -> AppResult<()> {
    let projection = columns
        .iter()
        .map(|c| format!("coalesce(length(CAST({c} AS BLOB)),0) AS {c}"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!("SELECT {projection} FROM schedules WHERE id=?");
    let row = sqlx::QueryBuilder::<Sqlite>::new("")
        .push(&sql)
        .build()
        .bind(schedule_id)
        .fetch_one(&mut **tx)
        .await?;
    let mut bytes = budget.used;
    for column in columns {
        let length = usize::try_from(integer(&row, column)?).map_err(|_| structural())?;
        bytes = bytes
            .checked_add(length)
            .ok_or_else(|| text_limit(usize::MAX))?;
        if bytes > TEXT_BUDGET {
            return Err(text_limit(bytes));
        }
    }
    Ok(())
}
const SCHEDULE_TEXT: &[&str] = &[
    "id",
    "name",
    "start_date",
    "end_date",
    "status",
    "archived_at",
];
const ROW_TEXT: &[&str] = &[
    "id",
    "schedule_date",
    "actual_start_datetime",
    "actual_end_datetime",
    "coverage_item_id",
    "coverage_item_seed_key_snapshot",
    "coverage_item_display_snapshot",
    "coverage_template_name_snapshot",
    "coverage_day_type_snapshot",
    "position_seed_key_snapshot",
    "position_name_snapshot",
    "position_display_snapshot",
    "shift_name_snapshot",
    "shift_display_snapshot",
    "shift_start_snapshot",
    "shift_end_snapshot",
    "shift_category_snapshot",
    "shift_color_snapshot",
    "holiday_id",
    "holiday_name_snapshot",
    "holiday_set_snapshot",
    "holiday_coverage_behavior_snapshot",
    "assigned_employee_id",
    "employee_display_name_snapshot",
    "employee_first_name_snapshot",
    "employee_last_name_snapshot",
    "assignment_source",
];
fn raw(row: &SqliteRow, field: &str) -> AppResult<String> {
    row.try_get::<Option<String>, _>(field)
        .map(|v| v.unwrap_or_default())
        .map_err(|_| structural())
}
fn integer(row: &SqliteRow, field: &str) -> AppResult<i64> {
    row.try_get::<i64, _>(field).map_err(|_| structural())
}
async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    schedule_id: &str,
    format: ExportFormat,
    clock: &dyn MetadataClock,
    staff_copy: bool,
    compact_manager: bool,
    sample: bool,
) -> AppResult<ExportSnapshot> {
    let mut budget = TextBudget {
        used: 0,
        xlsx_available: true,
    };
    let mut diagnostics = Diagnostics {
        values: Vec::new(),
        omitted: 0,
    };
    if !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?)")
        .bind(schedule_id)
        .fetch_one(&mut **tx)
        .await?
    {
        return Err(AppError::new(
            ErrorCode::NotFound,
            "Select an existing schedule.",
        ));
    }
    // Limit the count itself; an observed violating lower bound is sufficient.
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM (SELECT 1 FROM schedule_assignments WHERE schedule_id=? LIMIT ?)",
    )
    .bind(schedule_id)
    .bind(XLSX_ROW_LIMIT as i64 + 1)
    .fetch_one(&mut **tx)
    .await?;
    let count = usize::try_from(count).map_err(|_| structural())?;
    if count > XLSX_ROW_LIMIT {
        return Err(row_limit(format, count, false));
    }
    // Keep the preflight and fetch projections identical. In particular,
    // manager notes must not consume the text budget of a staff copy.
    let mut schedule_text = SCHEDULE_TEXT.to_vec();
    let mut row_text = ROW_TEXT.to_vec();
    let wall_grid = staff_copy && matches!(format, ExportFormat::Print);
    // The printed summary has no exceptions appendix. The compact PDF does.
    let include_notes = !staff_copy && !(compact_manager && matches!(format, ExportFormat::Print));
    let include_schedule_notes = include_notes && !matches!(format, ExportFormat::Xlsx);
    if include_schedule_notes {
        schedule_text.push("notes");
    }
    if include_notes {
        row_text.push("notes");
    }
    preflight_schedule(tx, &schedule_text, schedule_id, &budget).await?;
    let sql = format!(
        "SELECT {},revision,typeof(revision)='integer' AS numeric_valid FROM schedules WHERE id=?",
        schedule_text.join(",")
    );
    let s = sqlx::QueryBuilder::<Sqlite>::new("")
        .push(&sql)
        .build()
        .bind(schedule_id)
        .fetch_one(&mut **tx)
        .await?;
    let mut text = |field| normalized(&mut budget, &mut diagnostics, raw(&s, field)?, None, field);
    let id = text("id")?;
    let name = text("name")?;
    let start_date = text("start_date")?;
    let end_date = text("end_date")?;
    let status = text("status")?;
    let archive = text("archived_at")?;
    let notes = if include_schedule_notes {
        text("notes")?
    } else {
        String::new()
    };
    let first = LocalDate::parse(&start_date)?;
    let last = LocalDate::parse(&end_date)?;
    if first > last
        || !matches!(status.as_str(), "draft" | "final")
        || integer(&s, "numeric_valid")? != 1
        || integer(&s, "revision")? < 1
    {
        return Err(structural());
    }
    let timestamp = budget.derived(clock_timestamp(clock)?)?;
    let mut snapshot = ExportSnapshot {
        compact_manager: compact_manager && !staff_copy && !matches!(format, ExportFormat::Xlsx),
        pdf_pages: None,
        staff_copy,
        assignment_count: count,
        schedule_id: id,
        schedule_name: name,
        start_date,
        end_date,
        status,
        archived_at: if archive.is_empty() {
            None
        } else {
            Some(archive)
        },
        revision: integer(&s, "revision")?,
        exported_at_utc: timestamp,
        schedule_notes: notes,
        rows: Vec::new(),
        diagnostics: Vec::new(),
        omitted_diagnostic_count: 0,
        text_bytes: 0,
        xlsx_available: true,
    };
    budget.xlsx_available = snapshot.schedule_name.encode_utf16().count() + "Schedule: ".len()
        <= XLSX_CELL_LIMIT
        && snapshot.schedule_id.encode_utf16().count() + "ID: ".len() <= XLSX_CELL_LIMIT;
    let numeric = [
        "coverage_sort_order_snapshot",
        "coverage_required_count_snapshot",
        "coverage_slot_index_snapshot",
        "coverage_start_offset_snapshot",
        "coverage_end_offset_snapshot",
        "shift_lunch_minutes_snapshot",
        "shift_paid_minutes_snapshot",
        "shift_recovery_snapshot",
        "shift_night_snapshot",
        "locked",
        "open_shift",
        "manually_edited",
    ];
    let numeric_check = numeric
        .iter()
        .map(|c| format!("typeof({c})='integer'"))
        .collect::<Vec<_>>()
        .join(" AND ");
    let sql = format!(
        "SELECT {},{},({numeric_check}) AS numeric_valid FROM schedule_assignments NOT INDEXED
         WHERE schedule_id=?1 AND rowid IN (SELECT value FROM json_each(?2))
         ORDER BY {EXPORT_ORDER}",
        row_text.join(","),
        numeric.join(",")
    );
    let lengths = row_text
        .iter()
        .map(|c| format!("coalesce(length(CAST({c} AS BLOB)),0)"))
        .collect::<Vec<_>>()
        .join("+");
    // Read only integer IDs and byte counts in the indexed export order.
    // Check each row against the remaining budget before loading its text.
    let sizes_sql = format!(
        "SELECT rowid, {lengths} FROM schedule_assignments WHERE schedule_id=?
         ORDER BY {EXPORT_ORDER} LIMIT ?"
    );
    let sizes = sqlx::QueryBuilder::<Sqlite>::new("")
        .push(&sizes_sql)
        .build_query_as::<(i64, i64)>()
        .bind(schedule_id)
        .bind(if sample { 8 } else { XLSX_ROW_LIMIT as i64 })
        .fetch_all(&mut **tx)
        .await?;
    // Read bounded batches of rowids from the same snapshot. Keep the exact
    // preflight order for the sample, diagnostics and page breaks. Large rows
    // can still use the remaining budget individually.
    let context = RowContext {
        first,
        last,
        labels: Labels::read(tx, schedule_id, Source::Assignments).await?,
        staff_copy,
        include_notes,
        compact: !wall_grid && !matches!(format, ExportFormat::Xlsx),
        appendix: !staff_copy && !snapshot.compact_manager && !matches!(format, ExportFormat::Xlsx),
    };
    if count <= format.row_limit() {
        snapshot.rows.reserve_exact(sizes.len());
    }
    let mut print_groups = std::collections::BTreeMap::new();
    let mut index = 0;
    while index < sizes.len() {
        let mut ids = Vec::with_capacity(BATCH_ROWS);
        let mut raw_bytes = 0usize;
        for &(id, size) in sizes[index..].iter().take(BATCH_ROWS) {
            let bytes = raw_bytes.saturating_add(usize::try_from(size).map_err(|_| structural())?);
            if !ids.is_empty() && bytes > BATCH_BYTES.min(TEXT_BUDGET - budget.used) {
                break;
            }
            if bytes > TEXT_BUDGET - budget.used {
                return Err(text_limit(budget.used.saturating_add(bytes)));
            }
            ids.push(id);
            raw_bytes = bytes;
        }
        let rows = sqlx::QueryBuilder::<Sqlite>::new("")
            .push(&sql)
            .build()
            .bind(schedule_id)
            .bind(serde_json::to_string(&ids).map_err(|_| structural())?)
            .fetch_all(&mut **tx)
            .await?;
        if rows.len() != ids.len() {
            return Err(structural());
        }
        for r in rows {
            // Earlier normalized rows can consume more than their raw bytes.
            budget.measured(sizes[index].1 as usize)?;
            index += 1;
            let mut row = build_row(tx, &r, index, &context, &mut budget, &mut diagnostics).await?;
            if matches!(format, ExportFormat::Print) && !context.appendix {
                row.detail_key = index.to_string();
                if wall_grid
                    && let Some(id) = r
                        .try_get::<Option<String>, _>("assigned_employee_id")
                        .map_err(|_| structural())?
                {
                    row.print_group = Some(*print_groups.entry(id).or_insert(index));
                }
            }
            if staff_copy {
                for (column, cell) in row.cells.iter_mut().enumerate() {
                    if !snapshot.workbook_columns().contains(&column) {
                        *cell = ExportCell::Text(String::new());
                    }
                }
            }
            // The weekly grid adds up hours from the actual start and end. In
            // every other document people read them, as in the PDF's table.
            if !wall_grid {
                for cell in &mut row.cells[9..=10] {
                    if let ExportCell::Text(value) = cell {
                        *value = value[..16].replace('T', " ");
                    }
                }
            }
            if row.cells.iter().any(
                |c| matches!(c,ExportCell::Text(v) if v.encode_utf16().count()>XLSX_CELL_LIMIT),
            ) {
                budget.xlsx_available = false;
            }
            // For a PDF/print row-limit error, check XLSX viability without building
            // an oversized output DTO or DOM. Only one normalized row is retained.
            if count <= format.row_limit() {
                snapshot.rows.push(row);
            }
        }
    }
    if count > format.row_limit() {
        return Err(row_limit(format, count, budget.xlsx_available));
    }
    snapshot.diagnostics = diagnostics.values;
    snapshot.omitted_diagnostic_count = diagnostics.omitted;
    snapshot.text_bytes = budget.used;
    snapshot.xlsx_available = budget.xlsx_available;
    Ok(snapshot)
}
struct RowContext {
    first: LocalDate,
    last: LocalDate,
    labels: Labels,
    staff_copy: bool,
    include_notes: bool,
    compact: bool,
    appendix: bool,
}

pub async fn read_snapshot(
    paths: &DatabasePaths,
    schedule_id: &str,
    format: ExportFormat,
    clock: &dyn MetadataClock,
    staff_copy: bool,
    compact_manager: bool,
    sample: bool,
) -> AppResult<ExportSnapshot> {
    crate::text::normalize_required_text(schedule_id)?;
    let mut connection = database::open_validation_reader(paths).await?;
    let loaded = async {
        let mut tx = connection.begin().await?;
        let result = load(
            &mut tx,
            schedule_id,
            format,
            clock,
            staff_copy,
            compact_manager,
            sample,
        )
        .await;
        tx.rollback().await?;
        result
    }
    .await;
    database::close_after(connection, loaded).await
}
