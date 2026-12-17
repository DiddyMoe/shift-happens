//! Preview and import share the employee editor's defaults and normalization.
use crate::{
    employees::{
        CreateEmployeeOptions, CreateEmployeeRequest, EmployeeData, EmploymentType, HolidayGroup,
        employee_data, insert_employees, invalid_employee, new_employee,
    },
    error::{AppError, AppResult, ErrorCode},
    local_values::ANALYSIS_EMPLOYEE_LIMIT,
    metadata::MetadataClock,
    text::name_key,
    workbook::{self, Refused},
};
use calamine::{DataRef, Reader, SheetType, SheetVisible, Xlsx};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::{collections::HashSet, io::Cursor};

const MAX: usize = 1000;
/// Excel keeps 15 significant digits, so larger numbers may not be what was typed.
const WHOLE_LIMIT: f64 = 1e15;
type Sheet = Vec<Vec<String>>;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Workbook(Vec<u8>),
    Rows(Sheet),
}

fn workbook(bytes: Vec<u8>) -> AppResult<Sheet> {
    let invalid = || {
        invalid_employee(
            "Could not read the first visible sheet. Choose an unencrypted XLSX workbook or paste cells.",
        )
    };
    workbook::check(&bytes).map_err(|refused| match refused {
        Refused::TooLarge => invalid_employee("Choose an Excel file under 2 MB with less in it."),
        Refused::Unreadable => invalid(),
    })?;
    let mut book = Xlsx::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    // Hidden sheets often hold lookup lists, and chart sheets hold no cells.
    let name = book
        .sheets_metadata()
        .iter()
        .find(|s| s.typ == SheetType::WorkSheet && s.visible == SheetVisible::Visible)
        .map(|s| s.name.clone())
        .ok_or_else(invalid)?;
    let mut cells = book.worksheet_cells_reader(&name).map_err(|_| invalid())?;
    let mut rows = Sheet::new();
    while let Some(cell) = cells.next_cell_with_formula().map_err(|_| invalid())? {
        let (r, c) = (cell.pos.0 as usize, cell.pos.1 as usize);
        if cell.formula.is_some() {
            return Err(invalid_employee(
                "Paste values only. Roster formulas are not supported.",
            ));
        }
        // Pasted cells arrive as text, so a whole number reads the same either
        // way. Dates and decimals are stored differently from how they show.
        let value = match cell.value {
            DataRef::Empty => continue,
            DataRef::String(s) => Some(s),
            DataRef::SharedString(s) => Some(s.to_owned()),
            DataRef::Int(n) => Some(n.to_string()),
            DataRef::Float(n) if n.fract() == 0.0 && n.abs() < WHOLE_LIMIT => {
                Some((n as i64).to_string())
            }
            _ => None,
        };
        if value.as_deref().is_some_and(|v| v.trim().is_empty()) {
            continue;
        }
        if r > MAX || c >= 5 || value.as_ref().is_some_and(|v| v.len() > 1024) {
            return Err(invalid_employee(
                "Use the five template columns and up to 1,000 employees.",
            ));
        }
        let Some(value) = value else {
            return Err(invalid_employee(
                "Use text or whole numbers in roster cells. Dates, decimals, TRUE/FALSE and error values can't be imported.",
            ));
        };
        rows.resize_with(rows.len().max(r + 1), Vec::new);
        let row = &mut rows[r];
        row.resize(row.len().max(c + 1), String::new());
        row[c] = value;
    }
    Ok(rows)
}

#[derive(Serialize)]
pub struct Preview {
    rows: Vec<PreviewRow>,
    active_employees: usize,
    scheduling_limit: usize,
}

#[derive(Serialize)]
struct PreviewRow {
    row: usize,
    cells: Vec<String>,
    duplicate: bool,
    error: Option<&'static str>,
}

#[derive(Deserialize)]
pub struct Selection {
    cells: Vec<String>,
    allow_duplicate: bool,
}

fn parse(cells: &[String]) -> AppResult<EmployeeData> {
    let cell = |i: usize| cells.get(i).map_or("", |s| s.trim());
    if cells.iter().skip(5).any(|s| !s.trim().is_empty()) {
        return Err(invalid_employee("Unexpected column after Holiday group."));
    }
    if cell(0).is_empty() || cell(1).is_empty() {
        return Err(invalid_employee("First and last names are required."));
    }
    let employment_type = match cell(3)
        .to_ascii_lowercase()
        .replace([' ', '-', '_'], "")
        .as_str()
    {
        "fulltime" => EmploymentType::FullTime,
        "parttime" => EmploymentType::PartTime,
        "prn" => EmploymentType::Prn,
        _ => return Err(invalid_employee("Use Full-time, Part-time or PRN.")),
    };
    let group = match cell(4).to_ascii_lowercase().as_str() {
        "a" => HolidayGroup::A,
        "b" => HolidayGroup::B,
        "" | "none" => HolidayGroup::None,
        _ => return Err(invalid_employee("Holiday group must be A, B or None.")),
    };
    employee_data(CreateEmployeeRequest {
        first_name: cell(0).into(),
        last_name: cell(1).into(),
        display_name: if cell(2).is_empty() {
            format!("{} {}", cell(0), cell(1))
        } else {
            cell(2).into()
        },
        employment_type,
        options: CreateEmployeeOptions {
            holiday_group: Some(group),
            ..Default::default()
        },
    })
}

#[derive(Default)]
struct Names {
    active_employees: usize,
    full: HashSet<(String, String)>,
    display: HashSet<String>,
}
impl Names {
    async fn read(tx: &mut Transaction<'_, Sqlite>) -> AppResult<Self> {
        let mut names = Self::default();
        for (first, last, display, active) in sqlx::query_as::<_, (String, String, String, bool)>(
            "SELECT first_name,last_name,display_name,
                    active_status='active' AND archived_at IS NULL FROM employees",
        )
        .fetch_all(&mut **tx)
        .await?
        {
            names.add(&first, &last, &display);
            if active {
                names.active_employees += 1;
            }
        }
        Ok(names)
    }
    fn add(&mut self, first: &str, last: &str, display: &str) -> bool {
        let new_full = self.full.insert((name_key(first), name_key(last)));
        let new_display = self.display.insert(name_key(display));
        !new_full || !new_display
    }
    fn duplicate(&mut self, d: &EmployeeData) -> bool {
        self.add(&d.first_name, &d.last_name, &d.display_name)
    }
}

pub async fn preview(pool: &SqlitePool, source: Source) -> AppResult<Preview> {
    let sheet = match source {
        Source::Rows(rows) => rows,
        Source::Workbook(bytes) => tauri::async_runtime::spawn_blocking(move || workbook(bytes))
            .await
            .map_err(|_| invalid_employee("Could not open the workbook."))??,
    };
    if sheet.len() > MAX + 1 {
        return Err(invalid_employee("Import up to 1,000 employees at a time."));
    }
    let header = [
        "first name",
        "last name",
        "display name",
        "employment type",
        "holiday group",
    ];
    if !sheet.first().is_some_and(|r| {
        r.len() >= 4
            && r.len() <= 5
            && r.iter()
                .zip(header)
                .all(|(actual, h)| actual.trim().eq_ignore_ascii_case(h))
    }) {
        return Err(invalid_employee(
            "Start with the template header row, including Display name. Holiday group is optional.",
        ));
    }
    let mut tx = pool.begin().await?;
    let mut names = Names::read(&mut tx).await?;
    tx.commit().await?;
    let mut rows = Vec::new();
    for (index, cells) in sheet.into_iter().enumerate().skip(1) {
        if cells.iter().all(|s| s.trim().is_empty()) {
            continue;
        }
        let (duplicate, error) = match parse(&cells) {
            Ok(d) => (names.duplicate(&d), None),
            Err(e) => (false, Some(e.message)),
        };
        rows.push(PreviewRow {
            row: index + 1,
            cells,
            duplicate,
            error,
        });
    }
    if rows.is_empty() {
        return Err(invalid_employee(
            "Add at least one employee below the header.",
        ));
    }
    Ok(Preview {
        rows,
        active_employees: names.active_employees,
        scheduling_limit: ANALYSIS_EMPLOYEE_LIMIT,
    })
}

pub async fn commit(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    rows: Vec<Selection>,
) -> AppResult<usize> {
    if rows.is_empty() || rows.len() > MAX {
        return Err(invalid_employee("Choose 1–1,000 employees."));
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut names = Names::read(&mut tx).await?;
    let mut employees = Vec::with_capacity(rows.len());
    for row in &rows {
        let data = parse(&row.cells)?;
        if names.duplicate(&data) && !row.allow_duplicate {
            return Err(AppError::new(
                ErrorCode::StaleRevision,
                "A matching name was added. Preview the roster again.",
            ));
        }
        employees.push(new_employee(clock, data)?);
    }
    insert_employees(&mut tx, &employees).await?;
    tx.commit().await?;
    Ok(rows.len())
}
