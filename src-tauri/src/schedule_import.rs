//! Import a schedule kept as an Excel grid: one row per person, one column
//! per date and position codes in the cells. Only cell values and fill
//! colours are read. Comments and notes in the workbook are never opened.
//!
//! Preview runs the whole import in a transaction and rolls it back. Saving
//! runs it again under the schedule write gate and refuses a changed result.
use crate::{
    availability_pto::{
        AvailabilityData, AvailabilityType, PtoData, PtoStatus, insert_availability, insert_pto,
    },
    editor_analysis,
    employees::{
        CreateEmployeeOptions, CreateEmployeeRequest, Employee, EmploymentType, employee_data,
        insert_employees, new_employee,
    },
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::{self, Inputs, arithmetic_error},
    generation_snapshot::GenerationSettingsSnapshot,
    local_values::{ANALYSIS_EMPLOYEE_LIMIT, LocalDate, LocalDateTime, LocalInterval, Weekday},
    metadata::{MetadataClock, clock_timestamp},
    positions::{self, Position},
    records::ActiveStatus,
    rule_facts::MaterialFacts,
    schedule_assignments::{
        GeneratedEmployee, GeneratedSchedulePlan, PlannedAssignment, ValidatedCoverageSlot,
        store_imported_plan,
    },
    schedule_write::SCHEDULE_WRITES,
    schedules::Schedule,
    scheduling_rules::ORTHO_OR_POSITION_SEED,
    shift_templates::{self, ShiftTemplate},
    text::{name_key, normalize_required_text, stable_text_order_key},
    workbook::{self, Refused},
};
use calamine::{DataRef, Reader, SheetType, SheetVisible, Xlsx};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
    io::Cursor,
};

const CELL_LIMIT: usize = 200_000;
const ROW_LIMIT: u32 = 300;
const COLUMN_LIMIT: u32 = 128;
const HEADER_ROWS: u32 = 30;
const SHEET_LIMIT: usize = 20;
const LABEL_LIMIT: usize = 60;
const TEXT_LIMIT: usize = 60;
const SUGGESTION_LIMIT: usize = 5;
const PROJECT_SEED: &str = "position_project";
const NIGHT_SEED: &str = "position_midnight_night_shift";
/// Short codes a schedule uses for positions whose names are longer.
const ALIASES: [(&str, &str); 4] = [
    ("B", "position_buyer"),
    ("P", PROJECT_SEED),
    ("M", NIGHT_SEED),
    ("OR", ORTHO_OR_POSITION_SEED),
];
const MONTHS: [&str; 12] = [
    "JANUARY",
    "FEBRUARY",
    "MARCH",
    "APRIL",
    "MAY",
    "JUNE",
    "JULY",
    "AUGUST",
    "SEPTEMBER",
    "OCTOBER",
    "NOVEMBER",
    "DECEMBER",
];

fn import_error(message: &'static str) -> AppError {
    AppError::new(ErrorCode::InvalidSchedule, message)
}
fn unreadable() -> AppError {
    import_error("Could not read this workbook. Choose an unencrypted XLSX file.")
}
fn choices_changed() -> AppError {
    import_error("The name matches no longer fit this sheet. Match the names again.")
}
fn stale() -> AppError {
    AppError::new(
        ErrorCode::StaleRevision,
        "The staff list, positions or schedule settings changed. Review the import again.",
    )
}

// ---------------------------------------------------------------------------
// Reading the grid

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum Fill {
    #[default]
    Plain,
    Blue,
    Grey,
}

#[derive(Default)]
struct Cell {
    text: String,
    date: Option<LocalDate>,
    fill: Fill,
}

#[derive(Default)]
struct Grid {
    cells: HashMap<(u32, u32), Cell>,
    last_row: u32,
}
impl Grid {
    fn get(&self, row: u32, col: u32) -> Option<&Cell> {
        self.cells.get(&(row, col))
    }
    fn text(&self, row: u32, col: u32) -> &str {
        self.get(row, col).map_or("", |c| c.text.as_str())
    }
}

/// One line of text: inner whitespace collapsed, at most `limit` characters.
fn clip(text: &str, limit: usize) -> String {
    let mut out = String::new();
    for word in text.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
        if out.chars().count() > limit {
            break;
        }
    }
    out.chars().take(limit + 1).collect()
}

/// The schedule's colour legend: blue marks a day off, grey marks a day the
/// person is unavailable. Other fills are decoration.
fn classify_fill(fill: Option<&calamine::Fill>) -> Fill {
    let Some(color) = fill.filter(|f| f.is_visible()).and_then(|f| f.get_color()) else {
        return Fill::Plain;
    };
    let (r, g, b) = (
        i32::from(color.red),
        i32::from(color.green),
        i32::from(color.blue),
    );
    if b > 150 && b > r + 60 {
        return Fill::Blue;
    }
    let spread = r.max(g).max(b) - r.min(g).min(b);
    let average = (r + g + b) / 3;
    if spread < 16 && average > 64 && average < 230 {
        Fill::Grey
    } else {
        Fill::Plain
    }
}

fn cell_value(value: &DataRef<'_>) -> (String, Option<LocalDate>) {
    match value {
        DataRef::String(s) => (clip(s, TEXT_LIMIT), None),
        DataRef::SharedString(s) => (clip(s, TEXT_LIMIT), None),
        DataRef::Int(i) => (i.to_string(), None),
        DataRef::Float(f) if f.fract() == 0.0 && f.abs() < 1e9 => ((*f as i64).to_string(), None),
        DataRef::Float(f) => (clip(&f.to_string(), TEXT_LIMIT), None),
        DataRef::DateTime(d) if d.is_datetime() => {
            let (y, m, day, ..) = d.to_ymd_hms_milli();
            let date = LocalDate::from_parts(i64::from(y), i64::from(m), i64::from(day)).ok();
            (String::new(), date)
        }
        DataRef::DateTimeIso(s) => (
            String::new(),
            s.get(..10).and_then(|v| LocalDate::parse(v).ok()),
        ),
        _ => (String::new(), None),
    }
}

type Book<'a> = Xlsx<Cursor<&'a [u8]>>;

fn read_grid(book: &mut Book<'_>, name: &str) -> AppResult<Grid> {
    let mut reader = book
        .worksheet_cells_reader(name)
        .map_err(|_| unreadable())?;
    let fills: Vec<Fill> = reader
        .styles()
        .iter()
        .map(|s| classify_fill(s.fill.as_ref()))
        .collect();
    let mut grid = Grid::default();
    let mut seen = 0usize;
    while let Some((cell, style)) = reader.next_cell_with_style_id().map_err(|_| unreadable())? {
        seen += 1;
        if seen > CELL_LIMIT {
            return Err(import_error(
                "This sheet has too many cells. Keep the schedule grid on a sheet of its own.",
            ));
        }
        let (row, col) = cell.get_position();
        // Cells arrive in row order. The grid never needs rows this far down.
        if row > ROW_LIMIT {
            break;
        }
        if col >= COLUMN_LIMIT {
            continue;
        }
        let (text, date) = cell_value(cell.get_value());
        let fill = fills.get(style).copied().unwrap_or_default();
        if text.is_empty() && date.is_none() && fill == Fill::Plain {
            continue;
        }
        grid.last_row = grid.last_row.max(row);
        grid.cells.insert((row, col), Cell { text, date, fill });
    }
    Ok(grid)
}

struct Day {
    date: LocalDate,
    text: String,
    fill: Fill,
}
struct Person {
    label: String,
    days: Vec<Day>,
}
struct Parsed {
    sheet: String,
    dates: Vec<LocalDate>,
    people: Vec<Person>,
}

struct Header {
    row: u32,
    first_col: u32,
    days: Vec<i64>,
}

fn day_number(cell: &Cell) -> Option<i64> {
    if let Some(date) = cell.date {
        return Some(date.day());
    }
    let text = cell.text.trim();
    if text.is_empty() || text.len() > 2 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok().filter(|d| (1..=31).contains(d))
}

/// The longest run of at least seven consecutive day numbers near the top.
fn find_header(grid: &Grid) -> Option<Header> {
    let mut best: Option<Header> = None;
    for row in 0..HEADER_ROWS.min(grid.last_row + 1) {
        let mut col = 0;
        while col < COLUMN_LIMIT {
            let Some(first) = grid.get(row, col).and_then(day_number) else {
                col += 1;
                continue;
            };
            let mut days = vec![first];
            let mut next = col + 1;
            while next < COLUMN_LIMIT {
                let Some(day) = grid.get(row, next).and_then(day_number) else {
                    break;
                };
                let previous = days[days.len() - 1];
                if day != previous + 1 && !(day == 1 && previous >= 28) {
                    break;
                }
                days.push(day);
                next += 1;
            }
            if days.len() >= 7 && best.as_ref().is_none_or(|b| days.len() > b.days.len()) {
                best = Some(Header {
                    row,
                    first_col: col,
                    days,
                });
            }
            col = next;
        }
    }
    best
}

fn weekday_label(text: &str) -> Option<&'static [Weekday]> {
    use Weekday::{Friday, Monday, Saturday, Sunday, Thursday, Tuesday, Wednesday};
    let label = text.trim().trim_end_matches('.').to_ascii_uppercase();
    let days: &'static [Weekday] = match label.as_str() {
        "SU" | "SUN" | "SUNDAY" => &[Sunday],
        "M" | "MO" | "MON" | "MONDAY" => &[Monday],
        "T" => &[Tuesday, Thursday],
        "TU" | "TUE" | "TUES" | "TUESDAY" => &[Tuesday],
        "W" | "WE" | "WED" | "WEDNESDAY" => &[Wednesday],
        "TH" | "THU" | "THUR" | "THURS" | "THURSDAY" | "R" => &[Thursday],
        "F" | "FR" | "FRI" | "FRIDAY" => &[Friday],
        "S" => &[Saturday, Sunday],
        "SA" | "SAT" | "SATURDAY" => &[Saturday],
        _ => return None,
    };
    Some(days)
}

fn month_label(text: &str) -> Option<i64> {
    let word: String = text
        .trim()
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>()
        .to_ascii_uppercase();
    if word.len() < 3 {
        return None;
    }
    MONTHS
        .iter()
        .position(|m| m.starts_with(&word))
        .map(|i| i as i64 + 1)
}

/// A year written as 20xx, or the two-digit year that ends a m-d-yy date.
fn year_hints(text: &str, hints: &mut BTreeSet<i64>) {
    let bytes = text.as_bytes();
    let mut runs = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        let run = &text[start..i];
        if run.len() == 4
            && run.starts_with("20")
            && let Ok(year) = run.parse()
        {
            hints.insert(year);
        }
        runs.push((start, i));
    }
    if let [.., a, b, c] = runs[..] {
        let joined = |x: (usize, usize), y: (usize, usize)| {
            y.0 == x.1 + 1 && matches!(bytes[x.1], b'-' | b'/')
        };
        let short = |x: (usize, usize)| (1..=2).contains(&(x.1 - x.0));
        if short(a)
            && short(b)
            && c.1 - c.0 == 2
            && joined(a, b)
            && joined(b, c)
            && let Ok(year) = text[c.0..c.1].parse::<i64>()
        {
            hints.insert(2000 + year);
        }
    }
}

/// Day numbers carry no month or year. Choose the dates that agree with the
/// weekday and month labels above them, prefer a year the sheet mentions,
/// then take the dates nearest to today.
fn header_dates(
    grid: &Grid,
    header: &Header,
    sheet: &str,
    today: LocalDate,
) -> AppResult<Vec<LocalDate>> {
    let cols = header.first_col..header.first_col + header.days.len() as u32;
    let exact: Option<Vec<LocalDate>> = cols
        .clone()
        .map(|c| grid.get(header.row, c).and_then(|cell| cell.date))
        .collect();
    if let Some(dates) = exact
        && dates
            .windows(2)
            .all(|w| w[0].add_days(1).ok() == Some(w[1]))
    {
        return Ok(dates);
    }
    let mut weekdays: Vec<(usize, &'static [Weekday])> = Vec::new();
    let mut months: Vec<(usize, i64)> = Vec::new();
    for row in header.row.saturating_sub(3)..header.row {
        let found: Vec<_> = cols
            .clone()
            .enumerate()
            .filter_map(|(i, c)| Some((i, weekday_label(grid.text(row, c))?)))
            .collect();
        if found.len() >= 3 {
            weekdays.extend(found);
        }
        months.extend(
            cols.clone()
                .enumerate()
                .filter_map(|(i, c)| Some((i, month_label(grid.text(row, c))?))),
        );
    }
    let mut hints = BTreeSet::new();
    year_hints(sheet, &mut hints);
    for ((row, _), cell) in &grid.cells {
        if *row < header.row {
            year_hints(&cell.text, &mut hints);
        }
    }
    let mut fits = Vec::new();
    for year in today.year() - 1..=today.year() + 2 {
        for month in 1..=12 {
            let Ok(start) = LocalDate::from_parts(year, month, header.days[0]) else {
                continue;
            };
            let Some(dates) = (0..header.days.len())
                .map(|i| start.add_days(i as i64).ok())
                .collect::<Option<Vec<_>>>()
            else {
                continue;
            };
            if dates.iter().zip(&header.days).any(|(d, &n)| d.day() != n)
                || weekdays
                    .iter()
                    .any(|&(i, allowed)| !allowed.contains(&dates[i].weekday()))
                || months.iter().any(|&(i, m)| dates[i].month() != m)
            {
                continue;
            }
            fits.push(dates);
        }
    }
    let ends = |d: &Vec<LocalDate>| (d[0], d[d.len() - 1]);
    let hinted: Vec<_> = fits
        .iter()
        .filter(|d| {
            let (s, e) = ends(d);
            hints.contains(&s.year()) || hints.contains(&e.year())
        })
        .cloned()
        .collect();
    let candidates = if hinted.is_empty() { fits } else { hinted };
    candidates
        .into_iter()
        .min_by_key(|d| {
            let (s, e) = ends(d);
            let distance = if today < s {
                s.days_since(today)
            } else if today > e {
                today.days_since(e)
            } else {
                0
            };
            (distance, s)
        })
        .ok_or_else(|| {
            import_error(
                "Could not work out the dates. Check the month and weekday labels above the day numbers.",
            )
        })
}

fn parse_grid(grid: &Grid, sheet: &str, today: LocalDate) -> AppResult<Parsed> {
    let header = find_header(grid).ok_or_else(|| {
        import_error(
            "Could not find a row of day numbers. Choose the sheet that holds the schedule grid.",
        )
    })?;
    if header.first_col == 0 {
        return Err(import_error(
            "Put the names in the column just left of the first day.",
        ));
    }
    let dates = header_dates(grid, &header, sheet, today)?;
    let label_col = header.first_col - 1;
    let mut people = Vec::new();
    let mut blanks = 0;
    for row in header.row + 1..=grid.last_row {
        let label = grid.text(row, label_col);
        if label.is_empty() {
            blanks += 1;
            if blanks == 2 {
                break;
            }
            continue;
        }
        blanks = 0;
        // Open shifts, totals and the colour legend follow the people.
        let first_word = label.split(|c: char| !c.is_alphanumeric()).next();
        if first_word.is_some_and(|w| w.eq_ignore_ascii_case("open")) || label.contains('=') {
            break;
        }
        if clean_label(label).chars().count() > LABEL_LIMIT
            || !label.chars().any(char::is_alphabetic)
        {
            continue;
        }
        let days: Vec<Day> = dates
            .iter()
            .enumerate()
            .filter_map(|(i, &date)| {
                let cell = grid.get(row, header.first_col + i as u32)?;
                (!cell.text.is_empty() || cell.fill != Fill::Plain).then(|| Day {
                    date,
                    text: cell.text.chars().take(TEXT_LIMIT).collect(),
                    fill: cell.fill,
                })
            })
            .collect();
        if !days.is_empty() {
            people.push(Person {
                label: label.to_owned(),
                days,
            });
        }
    }
    if people.is_empty() {
        return Err(import_error("No names were found below the day numbers."));
    }
    Ok(Parsed {
        sheet: sheet.to_owned(),
        dates,
        people,
    })
}

/// Without a sheet name, use the first sheet that reads as a schedule grid.
fn parse_book(
    bytes: &[u8],
    sheet: Option<&str>,
    today: LocalDate,
) -> AppResult<(Vec<String>, Parsed)> {
    workbook::check(bytes).map_err(|refused| match refused {
        Refused::TooLarge => import_error("Choose an Excel file under 2 MB with less in it."),
        Refused::Unreadable => unreadable(),
    })?;
    let mut book: Book<'_> = Xlsx::new(Cursor::new(bytes)).map_err(|_| unreadable())?;
    let sheets: Vec<String> = book
        .sheets_metadata()
        .iter()
        .filter(|s| s.typ == SheetType::WorkSheet && s.visible == SheetVisible::Visible)
        .map(|s| s.name.clone())
        .collect();
    if sheets.len() > SHEET_LIMIT {
        return Err(import_error(
            "This workbook has more than 20 visible sheets. Hide the ones you don't need and choose the file again.",
        ));
    }
    if let Some(name) = sheet {
        if !sheets.iter().any(|s| s == name) {
            return Err(import_error(
                "That sheet is not in the workbook. Choose the file again.",
            ));
        }
        let parsed = parse_grid(&read_grid(&mut book, name)?, name, today)?;
        return Ok((sheets, parsed));
    }
    let mut first_error = None;
    let mut found = None;
    for name in &sheets {
        match read_grid(&mut book, name).and_then(|grid| parse_grid(&grid, name, today)) {
            Ok(parsed) => {
                found = Some(parsed);
                break;
            }
            Err(e) => {
                first_error.get_or_insert(e);
            }
        }
    }
    match found {
        Some(parsed) => Ok((sheets, parsed)),
        None => Err(first_error.unwrap_or_else(|| import_error("This workbook has no sheets."))),
    }
}

// ---------------------------------------------------------------------------
// Cell codes

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
enum DayKind {
    Shift,
    DayOff,
    Unavailable,
    Off,
    Unknown,
}

struct Classified {
    kind: DayKind,
    positions: Vec<usize>,
    unknown: Vec<String>,
}

fn usable_position(p: &Position) -> bool {
    p.data.active_status == ActiveStatus::Active && p.archived_at.is_none()
}
fn usable_template(t: &ShiftTemplate) -> bool {
    t.data.active_status == ActiveStatus::Active && t.archived_at.is_none()
}

/// Codes are position names or display labels, plus the schedule's short
/// codes for longer names. A code that two positions share reads as neither
/// and is returned apart, so a shift is never placed on a guess.
fn code_map(positions: &[Position]) -> (HashMap<String, usize>, BTreeSet<String>) {
    let mut map = HashMap::new();
    let mut shared = BTreeSet::new();
    for (i, p) in positions.iter().enumerate() {
        if !usable_position(p) {
            continue;
        }
        let label = p.data.display_label.as_deref();
        for key in std::iter::once(p.data.name.as_str())
            .chain(label)
            .map(code_key)
        {
            if *map.entry(key.clone()).or_insert(i) != i {
                shared.insert(key);
            }
        }
    }
    for (code, seed) in ALIASES {
        if let Some(i) = positions
            .iter()
            .position(|p| p.seed_key.as_deref() == Some(seed) && usable_position(p))
        {
            map.entry(code.to_owned()).or_insert(i);
        }
    }
    for key in &shared {
        map.remove(key);
    }
    (map, shared)
}

/// Separators that always part codes in a cell, as in "T1/T4".
const SEPARATORS: [char; 6] = ['/', '\\', '+', ',', '&', ';'];
/// The most cell pieces one code name can span, as in "ORTHO & OR" or legacy "Midnight / Night Shift".
const CODE_PIECES: usize = 6;

/// Codes compare without case or spaces, so "ortho&or" names "ORTHO & OR".
fn code_key(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_uppercase)
        .collect()
}

#[derive(Clone, Copy)]
enum Code {
    Position(usize),
    Off,
    Pto,
}

/// Byte ranges of the non-empty, trimmed pieces between separators.
fn pieces(text: &str, split: impl Fn(char) -> bool) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut push = |from: usize, to: usize| {
        let piece = &text[from..to];
        let from = from + piece.len() - piece.trim_start().len();
        let to = from + piece.trim().len();
        if to > from {
            out.push((from, to));
        }
    };
    let mut start = 0;
    for (at, c) in text.char_indices() {
        if split(c) {
            push(start, at);
            start = at + c.len_utf8();
        }
    }
    push(start, text.len());
    out
}

/// Reads the longest run of pieces that names a code, then the next. A
/// piece that starts no code comes back as an error.
fn longest<'a, T>(
    text: &'a str,
    ranges: &[(usize, usize)],
    lookup: &impl Fn(&str) -> Option<T>,
) -> Vec<Result<T, &'a str>> {
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(&(from, to)) = ranges.get(i) {
        let last = (i + CODE_PIECES).min(ranges.len()) - 1;
        match (i..=last)
            .rev()
            .find_map(|j| lookup(&text[from..ranges[j].1]).map(|code| (j, code)))
        {
            Some((j, code)) => {
                out.push(Ok(code));
                i = j + 1;
            }
            None => {
                out.push(Err(&text[from..to]));
                i += 1;
            }
        }
    }
    out
}

/// A cell can list several codes, as in the doubles "T1/T4", "T2 + T5" or
/// "T3 & T4", and each becomes its own shift. Names that hold a separator,
/// such as "ORTHO & OR", still match. Codes split only by spaces or hyphens,
/// as in "T3-T5", count only when every word is a code, so a note such as
/// "T1 per Jane" is reported, not read as T1. A code ending in T, such as
/// T1T, is that position. Codes come first, then the fill colour, then OFF.
fn classify(day: &Day, codes: &HashMap<String, usize>) -> Classified {
    let lookup = |text: &str| read_code(text, codes);
    let mut positions = Vec::new();
    let mut unknown = Vec::new();
    let mut pto = false;
    let text = day.text.as_str();
    for read in longest(text, &pieces(text, |c| SEPARATORS.contains(&c)), &lookup) {
        let found = match read {
            Ok(code) => vec![code],
            Err(part) => {
                let words = pieces(part, |c| c.is_whitespace() || c == '-');
                let read = longest(part, &words, &lookup);
                if !read.iter().all(Result::is_ok) {
                    unknown.push(part.to_uppercase());
                    continue;
                }
                read.into_iter().flatten().collect()
            }
        };
        for code in found {
            match code {
                // A code written twice, as in "T1/T1", is one shift.
                Code::Position(i) if positions.contains(&i) => {}
                Code::Position(i) => positions.push(i),
                Code::Off => {}
                Code::Pto => pto = true,
            }
        }
    }
    let kind = if !positions.is_empty() {
        DayKind::Shift
    } else if pto || day.fill == Fill::Blue {
        DayKind::DayOff
    } else if day.fill == Fill::Grey {
        DayKind::Unavailable
    } else if unknown.is_empty() {
        DayKind::Off
    } else {
        DayKind::Unknown
    };
    if matches!(kind, DayKind::DayOff | DayKind::Unavailable) {
        unknown.clear();
    }
    Classified {
        kind,
        positions,
        unknown,
    }
}

fn read_code(text: &str, codes: &HashMap<String, usize>) -> Option<Code> {
    let key = code_key(text);
    let position = codes.get(&key).or_else(|| {
        key.strip_suffix('T')
            .filter(|k| !k.is_empty())
            .and_then(|k| codes.get(k))
    });
    match (position, key.as_str()) {
        (Some(&i), _) => Some(Code::Position(i)),
        (None, "OFF") => Some(Code::Off),
        (None, "PTO") => Some(Code::Pto),
        _ => None,
    }
}

/// Names the shared codes in a part that `classify` could not read, so the
/// manager is told to rename a position rather than fix the cell. Naming one
/// places nothing. Words read as in `classify`: a part such as "T3 T5", with
/// T3 shared, names T3 only when every other word is a code.
fn shared_codes_in(
    part: &str,
    codes: &HashMap<String, usize>,
    shared: &BTreeSet<String>,
) -> Vec<String> {
    let is_shared = |text: &str| {
        let key = code_key(text);
        shared.contains(&key) || key.strip_suffix('T').is_some_and(|k| shared.contains(k))
    };
    if is_shared(part) {
        return vec![part.to_owned()];
    }
    let words = pieces(part, |c| c.is_whitespace() || c == '-');
    let read = longest(part, &words, &|run: &str| match read_code(run, codes) {
        Some(_) => Some(None),
        None => is_shared(run).then(|| Some(run.to_uppercase())),
    });
    if !read.iter().all(Result::is_ok) {
        return Vec::new();
    }
    read.into_iter().flatten().flatten().collect()
}

fn position_label(p: &Position) -> String {
    p.data
        .display_label
        .clone()
        .unwrap_or_else(|| p.data.name.clone())
}

// ---------------------------------------------------------------------------
// Name matching

/// Drop notes in parentheses and a short capitalised suffix such as "-PRN".
fn clean_label(label: &str) -> String {
    let mut out = String::new();
    let mut depth = 0u32;
    for c in label.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    let trimmed = out.trim();
    if let Some((name, suffix)) = trimmed.rsplit_once('-') {
        let suffix = suffix.trim();
        if !name.trim().is_empty()
            && (1..=6).contains(&suffix.len())
            && suffix
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            && suffix.chars().any(|c| c.is_ascii_uppercase())
        {
            return name.trim().to_owned();
        }
    }
    trimmed.to_owned()
}

struct Named {
    id: String,
    first: String,
    last: String,
    display: String,
    full: String,
    initials: String,
}
impl Named {
    fn new(e: &Employee) -> Self {
        let first = name_key(&e.data.first_name);
        let last = name_key(&e.data.last_name);
        Self {
            id: e.id.clone(),
            initials: first.chars().take(1).chain(last.chars().take(1)).collect(),
            full: format!("{first} {last}"),
            display: name_key(&e.data.display_name),
            first,
            last,
        }
    }
    fn same(&self, keys: &[String]) -> bool {
        keys.iter()
            .any(|k| *k == self.first || *k == self.display || *k == self.full)
    }
}

fn label_keys(label: &str) -> Vec<String> {
    let mut keys = vec![name_key(label)];
    let clean = name_key(&clean_label(label));
    if !clean.is_empty() && clean != keys[0] {
        keys.push(clean);
    }
    keys
}

/// The one active employee whose first name, display name or full name is
/// this label, if exactly one is. A cleaned label can cut "MARY-ANN" short.
fn same_name<'a>(label: &str, staff: &'a [Named]) -> Option<&'a str> {
    let keys = [name_key(label)];
    let mut found = staff.iter().filter(|s| s.same(&keys));
    let first = found.next()?;
    found.next().is_none().then_some(first.id.as_str())
}

fn jaro_winkler(a: &str, b: &str) -> f64 {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let window = (a.len().max(b.len()) / 2).saturating_sub(1);
    let mut used = vec![false; b.len()];
    let mut a_matches = Vec::new();
    for (i, &ca) in a.iter().enumerate() {
        let low = i.saturating_sub(window);
        let high = (i + window + 1).min(b.len());
        if let Some(j) = (low..high).find(|&j| !used[j] && b[j] == ca) {
            used[j] = true;
            a_matches.push(ca);
        }
    }
    if a_matches.is_empty() {
        return 0.0;
    }
    let b_matches = b.iter().zip(&used).filter(|(_, u)| **u).map(|(c, _)| *c);
    let half_transpositions = a_matches
        .iter()
        .zip(b_matches)
        .filter(|(x, y)| **x != *y)
        .count();
    let m = a_matches.len() as f64;
    let t = (half_transpositions / 2) as f64;
    let jaro = (m / a.len() as f64 + m / b.len() as f64 + (m - t) / m) / 3.0;
    let prefix = a.iter().zip(&b).take(4).take_while(|(x, y)| x == y).count();
    jaro + prefix as f64 * 0.1 * (1.0 - jaro)
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum Reason {
    Saved,
    SameName,
    Initials,
    Prefix,
    Similar,
}
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Tier {
    Saved,
    SameName,
    Suggested,
    Possible,
    None,
}
#[derive(Serialize)]
struct Suggestion {
    employee_id: String,
    reason: Reason,
}
#[derive(Serialize)]
struct Match {
    tier: Tier,
    employee_id: Option<String>,
    suggestions: Vec<Suggestion>,
}

fn match_label(label: &str, staff: &[Named], links: &HashMap<String, String>) -> Match {
    let only = |tier, reason, id: &str| Match {
        tier,
        employee_id: Some(id.to_owned()),
        suggestions: vec![Suggestion {
            employee_id: id.to_owned(),
            reason,
        }],
    };
    if let Some(id) = links.get(&name_key(label))
        && staff.iter().any(|s| s.id == *id)
    {
        return only(Tier::Saved, Reason::Saved, id);
    }
    if let Some(id) = same_name(label, staff) {
        return only(Tier::SameName, Reason::SameName, id);
    }
    let keys = label_keys(label);
    let mut found: Vec<(Reason, f64, &str)> = Vec::new();
    for s in staff {
        let fields = [&s.first, &s.display, &s.full, &s.last];
        let initials = keys.iter().any(|k| {
            !k.contains(' ') && {
                let letters: String = k.chars().filter(|c| c.is_alphabetic()).collect();
                letters.chars().count() == 2 && letters == s.initials
            }
        });
        let prefix = keys
            .iter()
            .any(|k| k.chars().count() >= 2 && fields.iter().any(|f| f.starts_with(k.as_str())));
        let score = keys
            .iter()
            .flat_map(|k| fields.iter().map(move |f| jaro_winkler(k, f)))
            .fold(0.0, f64::max);
        let reason = if s.same(&keys) {
            Reason::SameName
        } else if initials {
            Reason::Initials
        } else if prefix {
            Reason::Prefix
        } else if score >= 0.9 {
            Reason::Similar
        } else {
            continue;
        };
        found.push((reason, score, s.id.as_str()));
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)).then(a.2.cmp(b.2)));
    let tier = match found.len() {
        0 => Tier::None,
        1 => Tier::Suggested,
        _ => Tier::Possible,
    };
    Match {
        tier,
        employee_id: (found.len() == 1).then(|| found[0].2.to_owned()),
        suggestions: found
            .into_iter()
            .take(SUGGESTION_LIMIT)
            .map(|(reason, _, id)| Suggestion {
                employee_id: id.to_owned(),
                reason,
            })
            .collect(),
    }
}

// ---------------------------------------------------------------------------
// Shared reads

async fn today(tx: &mut Transaction<'_, Sqlite>) -> AppResult<LocalDate> {
    let today: String = sqlx::query_scalar("SELECT date('now','localtime')")
        .fetch_one(&mut **tx)
        .await?;
    LocalDate::parse(&today)
}

async fn active_staff(tx: &mut Transaction<'_, Sqlite>) -> AppResult<Vec<Employee>> {
    let mut rows = sqlx::query_as::<_, Employee>(
        "SELECT * FROM employees WHERE active_status='active' AND archived_at IS NULL",
    )
    .fetch_all(&mut **tx)
    .await?;
    rows.sort_by_cached_key(|e| (stable_text_order_key(&e.data.display_name), e.id.clone()));
    Ok(rows)
}

async fn read_links(tx: &mut Transaction<'_, Sqlite>) -> AppResult<HashMap<String, String>> {
    Ok(
        sqlx::query_as::<_, (String, String)>(
            "SELECT label_key,employee_id FROM import_name_links",
        )
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .collect(),
    )
}

// ---------------------------------------------------------------------------
// Reading a workbook for the name matching step

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadRequest {
    workbook: Vec<u8>,
    sheet: Option<String>,
}
#[derive(Serialize)]
pub struct Workbook {
    sheets: Vec<String>,
    sheet: String,
    start_date: String,
    end_date: String,
    people: Vec<PersonOut>,
    unknown_codes: Vec<String>,
    /// Codes on the sheet that more than one position goes by.
    shared_codes: Vec<String>,
    employees: Vec<EmployeeOut>,
}
#[derive(Serialize)]
struct PersonOut {
    label: String,
    days: Vec<DayOut>,
    matched: Match,
}
#[derive(Serialize)]
struct DayOut {
    date: String,
    text: String,
    kind: DayKind,
}
#[derive(Serialize)]
struct EmployeeOut {
    id: String,
    first_name: String,
    last_name: String,
    display_name: String,
}

pub async fn read(pool: &SqlitePool, request: ReadRequest) -> AppResult<Workbook> {
    let mut tx = pool.begin().await?;
    let today = today(&mut tx).await?;
    let positions = positions::validate_positions(&mut tx).await?;
    let staff = active_staff(&mut tx).await?;
    let links = read_links(&mut tx).await?;
    tx.rollback().await?;
    let ReadRequest { workbook, sheet } = request;
    let (sheets, parsed) = tauri::async_runtime::spawn_blocking(move || {
        parse_book(&workbook, sheet.as_deref(), today)
    })
    .await
    .map_err(|_| unreadable())??;
    let (codes, shared) = code_map(&positions);
    let named: Vec<Named> = staff.iter().map(Named::new).collect();
    let mut unknown = BTreeSet::new();
    let people = parsed
        .people
        .iter()
        .map(|person| PersonOut {
            label: person.label.clone(),
            days: person
                .days
                .iter()
                .map(|day| {
                    let c = classify(day, &codes);
                    unknown.extend(c.unknown);
                    DayOut {
                        date: day.date.format(),
                        text: day.text.clone(),
                        kind: c.kind,
                    }
                })
                .collect(),
            matched: match_label(&person.label, &named, &links),
        })
        .collect();
    let mut shared_codes = BTreeSet::new();
    let mut unknown_codes = Vec::new();
    for part in unknown {
        let found = shared_codes_in(&part, &codes, &shared);
        if found.is_empty() {
            unknown_codes.push(part);
        } else {
            shared_codes.extend(found);
        }
    }
    Ok(Workbook {
        sheets,
        sheet: parsed.sheet,
        start_date: parsed.dates[0].format(),
        end_date: parsed.dates[parsed.dates.len() - 1].format(),
        people,
        shared_codes: shared_codes.into_iter().collect(),
        unknown_codes,
        employees: staff
            .into_iter()
            .map(|e| EmployeeOut {
                id: e.id,
                first_name: e.data.first_name,
                last_name: e.data.last_name,
                display_name: e.data.display_name,
            })
            .collect(),
    })
}

// ---------------------------------------------------------------------------
// Preview and import

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    #[serde(skip_serializing)]
    workbook: Vec<u8>,
    sheet: String,
    name: String,
    people: Vec<Choice>,
    new_employees: Vec<NewEmployee>,
}
/// The dates of one sheet row, split between the people they belong to.
/// Dates left out are not imported.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    person: usize,
    parts: Vec<Part>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Part {
    target: Target,
    dates: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Target {
    Employee(String),
    New(usize),
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NewEmployee {
    first_name: String,
    last_name: String,
    employment_type: EmploymentType,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Confirm {
    request: Request,
    token: String,
}

#[derive(Serialize)]
pub struct Preview {
    token: String,
    start_date: String,
    end_date: String,
    assigned: usize,
    open: usize,
    extras: usize,
    days_off: usize,
    unavailable: usize,
    new_employees: usize,
    people: Vec<PersonSummary>,
    issues: Vec<Issue>,
    remembered: Vec<Remembered>,
}
#[derive(Serialize)]
struct PersonSummary {
    person: usize,
    label: String,
    employees: Vec<String>,
    shifts: usize,
    days_off: usize,
    unavailable: usize,
}
#[derive(Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum IssueKind {
    NotImported,
    NoShiftTime,
    NoCoverage,
    UnknownCode,
    Warning,
}
#[derive(Serialize)]
struct Issue {
    person: usize,
    label: String,
    /// Whose day it is, given only when the row is split between people.
    employee: Option<String>,
    date: String,
    text: String,
    kind: IssueKind,
    position: Option<String>,
    codes: Vec<String>,
}
#[derive(Serialize)]
struct Remembered {
    label: String,
    employee: String,
}

struct Job {
    person: usize,
    date: LocalDate,
    employee: String,
    kind: DayKind,
    positions: Vec<usize>,
}
#[derive(Clone, Copy)]
struct Placed {
    employee: usize,
    person: usize,
    date: LocalDate,
    /// One of several positions in one cell, such as T1/T4.
    double: bool,
    interval: LocalInterval,
}
struct TimeOff {
    employee: usize,
    person: usize,
    kind: DayKind,
    start: LocalDate,
    end: LocalDate,
    /// Partial day: hours left free before or after a shift.
    times: Option<(String, String)>,
    /// A day in two parts counts once, on its first part.
    days: usize,
}
struct Draft {
    start: LocalDate,
    end: LocalDate,
    snapshot: GenerationSettingsSnapshot,
    employees: Vec<Employee>,
    coverage: Vec<(ValidatedCoverageSlot, Option<Placed>)>,
    extras: Vec<(ValidatedCoverageSlot, Placed)>,
    /// Days off and unavailable days, in sheet order: (employee, person,
    /// kind, date).
    marked_days: Vec<(usize, usize, DayKind, LocalDate)>,
    /// Shifts that could not be added: (person, date, position, no coverage).
    no_time: Vec<(usize, LocalDate, String, bool)>,
}
impl Draft {
    /// The plan without the shifts a hard rule blocked. A blocked coverage
    /// shift stays open. A blocked extra shift is left out.
    fn plan(
        &self,
        name: &str,
        coverage_blocked: &[bool],
        extra_blocked: &[bool],
    ) -> AppResult<GeneratedSchedulePlan> {
        let employee = |p: &Placed| GeneratedEmployee::from_employee(&self.employees[p.employee]);
        let assignments = self
            .coverage
            .iter()
            .enumerate()
            .map(|(i, (slot, placed))| {
                let keep = !coverage_blocked.get(i).copied().unwrap_or(false);
                Ok(PlannedAssignment {
                    slot: slot.clone(),
                    employee: match placed {
                        Some(p) if keep => Some(employee(p)?),
                        _ => None,
                    },
                })
            })
            .collect::<AppResult<Vec<_>>>()?;
        let extras = self
            .extras
            .iter()
            .enumerate()
            .filter(|(i, _)| !extra_blocked.get(*i).copied().unwrap_or(false))
            .map(|(_, (slot, p))| {
                Ok(PlannedAssignment {
                    slot: slot.clone(),
                    employee: Some(employee(p)?),
                })
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok(GeneratedSchedulePlan {
            name: name.to_owned(),
            start_date: self.start.format(),
            end_date: self.end.format(),
            notes: None,
            snapshot: self.snapshot.clone(),
            assignments,
            extras,
        })
    }
}

fn to_json<T: Serialize + ?Sized>(value: &T) -> AppResult<String> {
    serde_json::to_string(value).map_err(|_| arithmetic_error())
}

fn hhmm(at: LocalDateTime) -> String {
    let text = at.format();
    format!("{}{}", &text[11..13], &text[14..16])
}

/// Fill coverage shifts first. Project days and shifts with no free coverage
/// line become extra shifts, timed by that day's coverage for the position,
/// else its most common coverage shift, else a shift named after it.
fn place(
    inputs: Inputs,
    jobs: &[Job],
    positions: &[Position],
    templates: &[ShiftTemplate],
    start: LocalDate,
    end: LocalDate,
) -> AppResult<Draft> {
    let staff: HashMap<&str, usize> = inputs
        .employees
        .iter()
        .enumerate()
        .map(|(i, e)| (e.id.as_str(), i))
        .collect();
    let mut free: BTreeMap<(LocalDate, &str), VecDeque<usize>> = BTreeMap::new();
    let mut first_of_day: BTreeMap<LocalDate, usize> = BTreeMap::new();
    // A shift template and its start day offset: 1 starts the next day.
    let mut day_shift: BTreeMap<(LocalDate, &str), (&str, i64)> = BTreeMap::new();
    let mut counts: BTreeMap<(&str, (&str, i64)), usize> = BTreeMap::new();
    for (i, slot) in inputs.slots.iter().enumerate() {
        let s = slot.slot.structure();
        let position = s.shift_position_id.as_str();
        let shift = (
            s.shift_template_id.as_str(),
            s.coverage_start_offset_snapshot,
        );
        free.entry((slot.date, position)).or_default().push_back(i);
        first_of_day.entry(slot.date).or_insert(i);
        day_shift.entry((slot.date, position)).or_insert(shift);
        *counts.entry((position, shift)).or_default() += 1;
    }
    let mut common: BTreeMap<&str, ((&str, i64), usize)> = BTreeMap::new();
    for (&(position, shift), &n) in &counts {
        let best = common.entry(position).or_insert((shift, n));
        if n > best.1 {
            *best = (shift, n);
        }
    }
    let usable = |id: &str| templates.iter().find(|t| t.id == id && usable_template(t));
    let mut coverage: Vec<Option<Placed>> = vec![None; inputs.slots.len()];
    let mut extras = Vec::new();
    let mut no_time = Vec::new();
    let mut marked_days = Vec::new();
    for job in jobs {
        let employee = *staff.get(job.employee.as_str()).ok_or_else(stale)?;
        match job.kind {
            DayKind::Shift => {
                for &p in &job.positions {
                    let position = &positions[p];
                    let placed = |interval| Placed {
                        employee,
                        person: job.person,
                        date: job.date,
                        double: job.positions.len() > 1,
                        interval,
                    };
                    let key = (job.date, position.id.as_str());
                    let slot = if position.seed_key.as_deref() == Some(PROJECT_SEED) {
                        None
                    } else {
                        free.get_mut(&key).and_then(VecDeque::pop_front)
                    };
                    if let Some(i) = slot {
                        coverage[i] = Some(placed(inputs.slots[i].interval));
                        continue;
                    }
                    let name = position.data.name.to_lowercase();
                    let shift = day_shift
                        .get(&key)
                        .and_then(|&(id, offset)| Some((usable(id)?, offset)))
                        .or_else(|| {
                            let &((id, offset), _) = common.get(key.1)?;
                            Some((usable(id)?, offset))
                        })
                        .or_else(|| {
                            let named = templates.iter().find(|t| {
                                // A whole word, so T1 is not timed by a T10 template.
                                usable_template(t)
                                    && t.data.name.to_lowercase().strip_prefix(&name).is_some_and(
                                        |rest| !rest.starts_with(char::is_alphanumeric),
                                    )
                            })?;
                            Some((named, 0))
                        });
                    let Some((template, start_offset)) = shift else {
                        no_time.push((job.person, job.date, position_label(position), false));
                        continue;
                    };
                    // An extra shift takes the day's coverage facts from a
                    // coverage shift. A day without coverage has none.
                    let Some(base) = first_of_day.get(&job.date) else {
                        no_time.push((job.person, job.date, position_label(position), true));
                        continue;
                    };
                    let (slot, interval) = ValidatedCoverageSlot::extra(
                        &inputs.slots[*base].slot,
                        position,
                        template,
                        start_offset,
                    )?;
                    extras.push((slot, placed(interval)));
                }
            }
            DayKind::DayOff | DayKind::Unavailable => {
                marked_days.push((employee, job.person, job.kind, job.date));
            }
            DayKind::Off | DayKind::Unknown => {}
        }
    }
    let Inputs {
        rules, snapshot, ..
    } = inputs;
    Ok(Draft {
        start,
        end,
        snapshot,
        coverage: rules
            .slots
            .into_iter()
            .zip(coverage)
            .map(|(slot, placed)| (slot.slot, placed))
            .collect(),
        employees: rules.employees,
        extras,
        marked_days,
        no_time,
    })
}

/// The marked days off and unavailable days, without the hours covered by the
/// shifts that are kept.
fn time_off(
    draft: &Draft,
    kept: &[Placed],
    existing: &BTreeMap<(String, LocalDate), bool>,
) -> AppResult<Vec<TimeOff>> {
    let mut busy: HashMap<usize, Vec<LocalInterval>> = HashMap::new();
    for p in kept {
        busy.entry(p.employee).or_default().push(p.interval);
    }
    for shifts in busy.values_mut() {
        shifts.sort_by_key(|s| s.start());
    }
    let mut time_off: Vec<TimeOff> = Vec::new();
    // Two sheet rows connected to one person can both mark the same day.
    // Record it once, from the first row.
    let mut marked: BTreeSet<(usize, LocalDate)> = BTreeSet::new();
    for &(employee, person, kind, date) in &draft.marked_days {
        if !marked.insert((employee, date)) {
            continue;
        }
        let held = existing
            .get(&(draft.employees[employee].id.clone(), date))
            .copied();
        if held == Some(true) {
            continue;
        }
        // A night shift can run into the morning of a day off. Record only
        // the hours that no imported shift covers.
        let day_start = date.midnight();
        let day_end = date.add_days(1)?.midnight();
        let mut free = Vec::new();
        let mut from = day_start;
        for s in busy.get(&employee).map_or(&[][..], Vec::as_slice) {
            if s.start() >= day_end {
                break;
            }
            if s.start() > from {
                free.push((from, s.start()));
            }
            from = from.max(s.end());
        }
        if from < day_end {
            free.push((from, day_end));
        }
        let whole = free == [(day_start, day_end)];
        // Part of a day off, next to a shift, is not added to a day that
        // already holds part of one.
        if held.is_some() && !whole {
            continue;
        }
        if whole
            && let Some(last) = time_off.last_mut().filter(|t| {
                t.employee == employee
                    && t.person == person
                    && t.kind == kind
                    && t.times.is_none()
                    && t.end.add_days(1).ok() == Some(date)
            })
        {
            last.end = date;
            last.days += 1;
            continue;
        }
        for (i, (from, until)) in free.into_iter().enumerate() {
            time_off.push(TimeOff {
                employee,
                person,
                kind,
                start: date,
                end: date,
                times: (!whole).then(|| (hhmm(from), hhmm(until))),
                days: usize::from(i == 0),
            });
        }
    }
    Ok(time_off)
}

#[derive(Default)]
struct Outcome {
    blocked: Vec<String>,
    warnings: Vec<&'static str>,
}
#[derive(sqlx::FromRow)]
struct RowKey {
    id: String,
    schedule_date: String,
    coverage_item_id: Option<String>,
    coverage_slot_index_snapshot: i64,
    shift_position_id: String,
    shift_template_id: String,
    assigned_employee_id: Option<String>,
}

/// Save the whole plan inside a savepoint, check every imported shift the
/// way a manual edit is checked, then undo the save.
async fn review(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    draft: &Draft,
    name: &str,
) -> AppResult<(Vec<Outcome>, Vec<Outcome>)> {
    let mut coverage: Vec<Outcome> = draft.coverage.iter().map(|_| Outcome::default()).collect();
    let mut extras: Vec<Outcome> = draft.extras.iter().map(|_| Outcome::default()).collect();
    let placed = draft.coverage.iter().filter(|(_, p)| p.is_some()).count() + draft.extras.len();
    if placed == 0 {
        return Ok((coverage, extras));
    }
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    let schedule: Schedule =
        store_imported_plan(&mut savepoint, clock, draft.plan(name, &[], &[])?).await?;
    let sources = editor_analysis::load_assigned(&mut savepoint, &schedule).await?;
    let rows = sqlx::query_as::<_, RowKey>(
        "SELECT id,schedule_date,coverage_item_id,coverage_slot_index_snapshot,shift_position_id,
                shift_template_id,assigned_employee_id
         FROM schedule_assignments WHERE schedule_id=?",
    )
    .bind(&schedule.id)
    .fetch_all(&mut *savepoint)
    .await?;
    savepoint.rollback().await?;
    let checks = tauri::async_runtime::spawn_blocking(move || sources.review_import(&schedule))
        .await
        .map_err(|_| arithmetic_error())??;
    let slot_of: BTreeMap<(&str, &str, i64), usize> = draft
        .coverage
        .iter()
        .enumerate()
        .filter_map(|(i, (slot, _))| {
            let s = slot.structure();
            Some((
                (
                    s.schedule_date.as_str(),
                    s.coverage_item_id.as_deref()?,
                    s.coverage_slot_index_snapshot,
                ),
                i,
            ))
        })
        .collect();
    let mut extra_of: BTreeMap<(&str, &str, &str, &str), VecDeque<usize>> = BTreeMap::new();
    for (i, (slot, p)) in draft.extras.iter().enumerate() {
        let s = slot.structure();
        extra_of
            .entry((
                s.schedule_date.as_str(),
                s.shift_position_id.as_str(),
                s.shift_template_id.as_str(),
                draft.employees[p.employee].id.as_str(),
            ))
            .or_default()
            .push_back(i);
    }
    let rows: HashMap<&str, &RowKey> = rows.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut seen = 0;
    for check in checks {
        let row = rows.get(check.id.as_str()).ok_or_else(arithmetic_error)?;
        let outcome = Outcome {
            blocked: check.blocked,
            warnings: check.warnings,
        };
        if let Some(item) = &row.coverage_item_id {
            let i = *slot_of
                .get(&(
                    row.schedule_date.as_str(),
                    item.as_str(),
                    row.coverage_slot_index_snapshot,
                ))
                .ok_or_else(arithmetic_error)?;
            coverage[i] = outcome;
        } else {
            let employee = row
                .assigned_employee_id
                .as_deref()
                .ok_or_else(arithmetic_error)?;
            let i = extra_of
                .get_mut(&(
                    row.schedule_date.as_str(),
                    row.shift_position_id.as_str(),
                    row.shift_template_id.as_str(),
                    employee,
                ))
                .and_then(VecDeque::pop_front)
                .ok_or_else(arithmetic_error)?;
            extras[i] = outcome;
        }
        seen += 1;
    }
    if seen != placed {
        return Err(arithmetic_error());
    }
    Ok((coverage, extras))
}

fn slot_position(slot: &ValidatedCoverageSlot) -> String {
    let s = slot.structure();
    s.position_display_snapshot
        .clone()
        .unwrap_or_else(|| s.position_name_snapshot.clone())
}

async fn prepare(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    mut request: Request,
) -> AppResult<(Preview, GeneratedSchedulePlan)> {
    let name = normalize_required_text(&request.name)?;
    let mut facts = MaterialFacts::new("create_schedule_import", "preview");
    facts.text(&to_json(&request)?);
    facts.bytes(&request.workbook);
    let today = today(tx).await?;
    let bytes = std::mem::take(&mut request.workbook);
    let sheet = request.sheet.clone();
    let (_, parsed) = tauri::async_runtime::spawn_blocking(move || {
        parse_book(&bytes, Some(sheet.as_str()), today)
    })
    .await
    .map_err(|_| unreadable())??;

    let positions = positions::validate_positions(tx).await?;
    let templates = shift_templates::validate_templates(tx).await?;
    let staff = active_staff(tx).await?;
    let links = read_links(tx).await?;
    let (codes, _) = code_map(&positions);
    let classified: Vec<Vec<Classified>> = parsed
        .people
        .iter()
        .map(|p| p.days.iter().map(|d| classify(d, &codes)).collect())
        .collect();

    // Check the choices against this sheet and the current staff list.
    let mut chosen: Vec<(usize, usize, Target)> = Vec::new();
    let mut people = BTreeSet::new();
    let mut new_used = vec![false; request.new_employees.len()];
    for choice in &request.people {
        let person = parsed
            .people
            .get(choice.person)
            .ok_or_else(choices_changed)?;
        if !people.insert(choice.person) {
            return Err(choices_changed());
        }
        let mut dates = BTreeSet::new();
        for part in &choice.parts {
            match &part.target {
                Target::Employee(id) if !staff.iter().any(|e| e.id == *id) => {
                    return Err(stale());
                }
                Target::New(i) if *i >= new_used.len() => return Err(choices_changed()),
                Target::New(i) if !part.dates.is_empty() => new_used[*i] = true,
                _ => {}
            }
            for date in &part.dates {
                let date = LocalDate::parse(date)?;
                let day = person
                    .days
                    .iter()
                    .position(|d| d.date == date)
                    .ok_or_else(choices_changed)?;
                if !dates.insert(date) {
                    return Err(choices_changed());
                }
                chosen.push((choice.person, day, part.target.clone()));
            }
        }
    }
    if chosen.is_empty() {
        return Err(import_error(
            "Connect at least one name to someone on the staff list.",
        ));
    }
    if new_used.iter().any(|used| !used) {
        return Err(choices_changed());
    }
    if staff.len() + request.new_employees.len() > ANALYSIS_EMPLOYEE_LIMIT {
        return Err(import_error(
            "This would put more than 1,000 people on the staff list.",
        ));
    }

    // Add the new people, with the skills their imported shifts need.
    // Only the people a name can be connected to, so the message below holds.
    let mut full_names: HashSet<(String, String)> = staff
        .iter()
        .map(|e| (name_key(&e.data.first_name), name_key(&e.data.last_name)))
        .collect();
    let mut display_names: HashSet<String> = staff
        .iter()
        .map(|e| name_key(&e.data.display_name))
        .collect();
    let mut new_rows = Vec::with_capacity(request.new_employees.len());
    for (index, person) in request.new_employees.iter().enumerate() {
        let worked: Vec<&Position> = chosen
            .iter()
            .filter(|(_, _, t)| matches!(t, Target::New(i) if *i == index))
            .flat_map(|&(p, d, _)| classified[p][d].positions.iter().map(|&i| &positions[i]))
            .collect();
        let needs = |seed: &str, words: &[&str]| {
            worked.iter().any(|p| {
                let name = p.data.name.to_lowercase();
                p.seed_key.as_deref() == Some(seed) || words.iter().any(|w| name.contains(w))
            })
        };
        let data = employee_data(CreateEmployeeRequest {
            first_name: person.first_name.clone(),
            last_name: person.last_name.clone(),
            display_name: format!("{} {}", person.first_name.trim(), person.last_name.trim()),
            employment_type: person.employment_type,
            options: CreateEmployeeOptions {
                can_work_weekdays: Some(true),
                can_work_night_shift: needs(NIGHT_SEED, &["night", "midnight"]).then_some(true),
                can_work_ortho_or: needs(ORTHO_OR_POSITION_SEED, &["ortho"]).then_some(true),
                requires_explicit_availability: Some(false),
                ..Default::default()
            },
        })?;
        if !full_names.insert((name_key(&data.first_name), name_key(&data.last_name)))
            || !display_names.insert(name_key(&data.display_name))
        {
            return Err(import_error(
                "A new person has the same name as someone already saved. Connect the name to them instead.",
            ));
        }
        new_rows.push(new_employee(clock, data)?);
    }
    if !new_rows.is_empty() {
        insert_employees(tx, &new_rows).await?;
    }
    let target_id = |target: &Target| match target {
        Target::Employee(id) => id.clone(),
        Target::New(i) => new_rows[*i].id.clone(),
    };
    let mut jobs: Vec<Job> = chosen
        .iter()
        .map(|(person, day, target)| {
            let c = &classified[*person][*day];
            Job {
                person: *person,
                date: parsed.people[*person].days[*day].date,
                employee: target_id(target),
                kind: c.kind,
                positions: c.positions.clone(),
            }
        })
        .collect();
    jobs.sort_by_key(|j| (j.person, j.date));

    let start = parsed.dates[0];
    let end = parsed.dates[parsed.dates.len() - 1];
    // Each day that already holds time off, and whether that covers the whole
    // day, so importing a sheet again adds nothing twice.
    let mut existing: BTreeMap<(String, LocalDate), bool> = BTreeMap::new();
    for (employee, from, through, whole) in sqlx::query_as::<_, (String, String, String, bool)>(
        "SELECT employee_id,start_date,end_date,is_full_day FROM pto_entries
         WHERE archived_at IS NULL AND active_status='active'
           AND status IN ('requested','approved') AND start_date<=? AND end_date>=?
         UNION ALL
         SELECT employee_id,start_date,end_date,is_full_day FROM availability_entries
         WHERE archived_at IS NULL AND active_status='active'
           AND entry_type IN ('unavailable','hard_block') AND start_date<=? AND end_date>=?",
    )
    .bind(end.format())
    .bind(start.format())
    .bind(end.format())
    .bind(start.format())
    .fetch_all(&mut **tx)
    .await?
    {
        let mut date = LocalDate::parse(&from)?.max(start);
        let through = LocalDate::parse(&through)?.min(end);
        while date <= through {
            *existing.entry((employee.clone(), date)).or_default() |= whole;
            date = date.add_days(1)?;
        }
    }

    let inputs = generation_inputs::preflight(tx, start, end, None)
        .await
        .map_err(generation_inputs::generation_error)?;
    let draft = tauri::async_runtime::spawn_blocking(move || {
        place(inputs.expand()?, &jobs, &positions, &templates, start, end)
    })
    .await
    .map_err(|_| arithmetic_error())??;
    // The night check reads the shift template, which may sit under any position.
    let night: BTreeSet<&str> = draft
        .coverage
        .iter()
        .filter_map(|(slot, p)| Some((slot, (*p)?)))
        .chain(draft.extras.iter().map(|(slot, p)| (slot, *p)))
        .filter(|(slot, _)| slot.structure().shift_night_snapshot)
        .map(|(_, p)| draft.employees[p.employee].id.as_str())
        .collect();
    for row in &new_rows {
        if !row.data.can_work_night_shift && night.contains(row.id.as_str()) {
            sqlx::query("UPDATE employees SET can_work_night_shift=1 WHERE id=?")
                .bind(&row.id)
                .execute(&mut **tx)
                .await?;
        }
    }

    let (coverage_checks, extra_checks) = review(tx, clock, &draft, &name).await?;
    let coverage_blocked: Vec<bool> = coverage_checks
        .iter()
        .map(|o| !o.blocked.is_empty())
        .collect();
    let extra_blocked: Vec<bool> = extra_checks.iter().map(|o| !o.blocked.is_empty()).collect();
    let mut kept: Vec<Placed> = draft
        .coverage
        .iter()
        .zip(&coverage_blocked)
        .filter_map(|((_, p), blocked)| p.filter(|_| !blocked))
        .collect();
    let kept_coverage = kept.len();
    kept.extend(
        draft
            .extras
            .iter()
            .zip(&extra_blocked)
            .filter(|(_, blocked)| !**blocked)
            .map(|((_, p), _)| *p),
    );

    // Time off depends on which shifts were kept, so it comes after the checks.
    // It never overlaps a kept shift, so it cannot change their result.
    let time_off = time_off(&draft, &kept, &existing)?;
    let note = Some(format!("Imported with the schedule {name}"));
    for t in &time_off {
        let employee_id = draft.employees[t.employee].id.clone();
        let (start_time, end_time) = t.times.clone().unzip();
        let (start_date, end_date) = (t.start.format(), t.end.format());
        let is_full_day = t.times.is_none();
        if t.kind == DayKind::DayOff {
            insert_pto(
                tx,
                clock,
                PtoData {
                    employee_id,
                    start_date,
                    end_date,
                    is_full_day,
                    start_time,
                    end_time,
                    active_status: ActiveStatus::Active,
                    notes: note.clone(),
                    status: PtoStatus::Approved,
                },
            )
            .await?;
        } else {
            insert_availability(
                tx,
                clock,
                AvailabilityData {
                    employee_id,
                    start_date,
                    end_date,
                    is_full_day,
                    start_time,
                    end_time,
                    active_status: ActiveStatus::Active,
                    notes: note.clone(),
                    entry_type: AvailabilityType::Unavailable,
                },
            )
            .await?;
        }
    }

    // Issues, in sheet order.
    let label = |p: usize| parsed.people[p].label.clone();
    let text = |p: usize, date: LocalDate| {
        parsed.people[p]
            .days
            .iter()
            .find(|d| d.date == date)
            .map_or_else(String::new, |d| d.text.clone())
    };
    let mut targets: BTreeMap<usize, BTreeSet<String>> = BTreeMap::new();
    for (person, _, target) in &chosen {
        targets
            .entry(*person)
            .or_default()
            .insert(target_id(target));
    }
    let display_of = |id: &str| {
        draft
            .employees
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.data.display_name.clone())
    };
    let employee = |person: usize, date: LocalDate| {
        if targets.get(&person).is_none_or(|t| t.len() < 2) {
            return None;
        }
        let (_, _, target) = chosen
            .iter()
            .find(|(p, d, _)| *p == person && parsed.people[person].days[*d].date == date)?;
        display_of(&target_id(target))
    };
    let issue = |person: usize,
                 date: LocalDate,
                 kind: IssueKind,
                 position: Option<String>,
                 codes: Vec<String>| Issue {
        person,
        label: label(person),
        employee: employee(person, date),
        date: date.format(),
        text: text(person, date),
        kind,
        position,
        codes,
    };
    let mut issues = Vec::new();
    for (person, day, _) in &chosen {
        let c = &classified[*person][*day];
        if !c.unknown.is_empty() {
            let date = parsed.people[*person].days[*day].date;
            issues.push(issue(
                *person,
                date,
                IssueKind::UnknownCode,
                None,
                c.unknown.clone(),
            ));
        }
    }
    for (person, date, position, no_coverage) in &draft.no_time {
        let kind = if *no_coverage {
            IssueKind::NoCoverage
        } else {
            IssueKind::NoShiftTime
        };
        issues.push(issue(
            *person,
            *date,
            kind,
            Some(position.clone()),
            Vec::new(),
        ));
    }
    let mut warnings: BTreeMap<(usize, LocalDate), BTreeSet<&'static str>> = BTreeMap::new();
    let placed = draft
        .coverage
        .iter()
        .zip(&coverage_checks)
        .filter_map(|((slot, p), o)| Some((slot, (*p)?, o)))
        .chain(
            draft
                .extras
                .iter()
                .zip(&extra_checks)
                .map(|((slot, p), o)| (slot, *p, o)),
        );
    for (slot, p, outcome) in placed {
        if !outcome.blocked.is_empty() {
            issues.push(issue(
                p.person,
                p.date,
                IssueKind::NotImported,
                Some(slot_position(slot)),
                outcome.blocked.clone(),
            ));
            continue;
        }
        let codes = outcome.warnings.iter().copied().filter(|code| {
            !p.double
                || !matches!(
                    *code,
                    "employee_assignment_overlap" | "multiple_shifts_same_day"
                )
        });
        let entry = warnings.entry((p.person, p.date)).or_default();
        entry.extend(codes);
    }
    for ((person, date), codes) in warnings {
        if codes.is_empty() {
            continue;
        }
        issues.push(issue(
            person,
            date,
            IssueKind::Warning,
            None,
            codes.into_iter().map(str::to_owned).collect(),
        ));
    }
    issues.sort_by(|a, b| (a.person, &a.date, a.kind).cmp(&(b.person, &b.date, b.kind)));

    // Per person totals.
    let mut summaries: BTreeMap<usize, PersonSummary> = BTreeMap::new();
    for choice in &request.people {
        let mut employees: Vec<String> = Vec::new();
        for part in choice.parts.iter().filter(|p| !p.dates.is_empty()) {
            let display = display_of(&target_id(&part.target)).ok_or_else(stale)?;
            if !employees.contains(&display) {
                employees.push(display);
            }
        }
        if employees.is_empty() {
            continue;
        }
        summaries.insert(
            choice.person,
            PersonSummary {
                person: choice.person,
                label: label(choice.person),
                employees,
                shifts: 0,
                days_off: 0,
                unavailable: 0,
            },
        );
    }
    for p in &kept {
        if let Some(s) = summaries.get_mut(&p.person) {
            s.shifts += 1;
        }
    }
    let (mut days_off, mut unavailable) = (0, 0);
    for t in &time_off {
        let summary = summaries.get_mut(&t.person);
        if t.kind == DayKind::DayOff {
            days_off += t.days;
            if let Some(s) = summary {
                s.days_off += t.days;
            }
        } else {
            unavailable += t.days;
            if let Some(s) = summary {
                s.unavailable += t.days;
            }
        }
    }

    // Remember a name that would not match the right person on its own: their
    // name differs, or the name is saved for someone else.
    let mut named: Vec<Named> = staff.iter().map(Named::new).collect();
    named.extend(new_rows.iter().map(Named::new));
    let stamp = clock_timestamp(clock)?;
    let mut remembered = Vec::new();
    let mut rows_of: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for &row in targets.keys() {
        rows_of
            .entry(name_key(&parsed.people[row].label))
            .or_default()
            .push(row);
    }
    for (key, rows) in rows_of {
        let ids: BTreeSet<&String> = rows.iter().flat_map(|row| &targets[row]).collect();
        let (Some(&id), 1) = (ids.first(), ids.len()) else {
            // Rows with one name were connected to different people. A saved
            // match would connect all of them to one person next time.
            if rows.len() > 1 {
                sqlx::query("DELETE FROM import_name_links WHERE label_key=?")
                    .bind(&key)
                    .execute(&mut **tx)
                    .await?;
            }
            continue;
        };
        let label = &parsed.people[rows[0]].label;
        let known = match links.get(&key) {
            Some(saved) => saved == id,
            None => same_name(label, &named) == Some(id.as_str()),
        };
        if known {
            continue;
        }
        sqlx::query(
            "INSERT INTO import_name_links (label_key,label,employee_id,created_at,updated_at)
             VALUES (?,?,?,?,?)
             ON CONFLICT(label_key) DO UPDATE SET label=excluded.label,
                employee_id=excluded.employee_id, updated_at=excluded.updated_at",
        )
        .bind(&key)
        .bind(label)
        .bind(id)
        .bind(&stamp)
        .bind(&stamp)
        .execute(&mut **tx)
        .await?;
        let employee = display_of(id).ok_or_else(stale)?;
        remembered.push(Remembered {
            label: label.clone(),
            employee,
        });
    }

    // New people get fresh ids on every run. Bind them by their place in
    // the request instead.
    let key = |e: usize| {
        let id = &draft.employees[e].id;
        new_rows
            .iter()
            .position(|n| n.id == *id)
            .map_or_else(|| id.clone(), |i| format!("new:{i}"))
    };
    facts.text(&draft.snapshot.canonical_json()?);
    for (((slot, placed), blocked), outcome) in draft
        .coverage
        .iter()
        .zip(&coverage_blocked)
        .zip(&coverage_checks)
    {
        facts.text(&to_json(slot.structure())?);
        facts.text(&placed.map_or_else(String::new, |p| key(p.employee)));
        facts.text(&format!("{blocked}{:?}", outcome.warnings));
    }
    for (((slot, placed), blocked), outcome) in
        draft.extras.iter().zip(&extra_blocked).zip(&extra_checks)
    {
        facts.text(&to_json(slot.structure())?);
        facts.text(&key(placed.employee));
        facts.text(&format!("{blocked}{:?}", outcome.warnings));
    }
    for t in &time_off {
        facts.text(&format!(
            "{}|{:?}|{}|{}|{:?}",
            key(t.employee),
            t.kind,
            t.start.format(),
            t.end.format(),
            t.times
        ));
    }
    facts.text(&to_json(&issues)?);
    facts.text(&to_json(&remembered)?);

    let plan = draft.plan(&name, &coverage_blocked, &extra_blocked)?;
    let open = plan
        .assignments
        .iter()
        .filter(|a| a.employee.is_none())
        .count();
    Ok((
        Preview {
            token: facts.finish(),
            start_date: start.format(),
            end_date: end.format(),
            assigned: kept.len(),
            open,
            extras: kept.len() - kept_coverage,
            days_off,
            unavailable,
            new_employees: new_rows.len(),
            people: summaries.into_values().collect(),
            issues,
            remembered,
        },
        plan,
    ))
}

pub async fn preview(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: Request,
) -> AppResult<Preview> {
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let (preview, _) = prepare(&mut tx, clock, request).await?;
    tx.rollback().await?;
    Ok(preview)
}

pub async fn create(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    confirm: Confirm,
) -> AppResult<Schedule> {
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let (preview, plan) = prepare(&mut tx, clock, confirm.request).await?;
    if preview.token != confirm.token {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Something changed since the preview. Review the import again.",
        ));
    }
    let schedule = store_imported_plan(&mut tx, clock, plan).await?;
    tx.commit().await?;
    Ok(schedule)
}

// ---------------------------------------------------------------------------
// Remembered names on an employee record

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamesRequest {
    employee_id: String,
}
#[derive(Serialize, sqlx::FromRow)]
pub struct NameLink {
    label_key: String,
    label: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoveNameRequest {
    label_key: String,
}

pub async fn list_names(pool: &SqlitePool, request: NamesRequest) -> AppResult<Vec<NameLink>> {
    Ok(sqlx::query_as::<_, NameLink>(
        "SELECT label_key,label FROM import_name_links WHERE employee_id=? ORDER BY label_key",
    )
    .bind(request.employee_id)
    .fetch_all(pool)
    .await?)
}

pub async fn remove_name(pool: &SqlitePool, request: RemoveNameRequest) -> AppResult<()> {
    sqlx::query("DELETE FROM import_name_links WHERE label_key=?")
        .bind(request.label_key)
        .execute(pool)
        .await?;
    Ok(())
}
