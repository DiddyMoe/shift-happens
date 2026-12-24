//! The pages people hang up or take home: the whole roster on one page, and a
//! calendar for each person. Both are laid out here once, as plain shapes. The
//! screen shows those shapes, the printer prints them and the PDF draws them,
//! so all three are the same page.
use crate::{
    database::{self, DatabasePaths},
    error::{AppError, AppResult, ErrorCode},
    export_pdf::Face,
    export_snapshot::{ExportFormat, PRINT_ROW_LIMIT, row_limit, structural},
    local_values::{LocalDate, LocalDateTime, Weekday},
    roster_labels::Labels,
    text::{NAME_SCALAR_LIMIT, normalize_required_text, stable_text_order_key},
};
use serde::{Deserialize, Serialize};
use sqlx::{Connection, FromRow, Sqlite, Transaction};
use std::{
    collections::{BTreeMap, BTreeSet},
    hash::{DefaultHasher, Hasher},
};
use unicode_normalization::UnicodeNormalization;

mod people;
mod sheet;
mod wall;
pub use sheet::{Ink, Mark, Sheet};
use sheet::{day, day_in_year, long_range, short_range};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PagesKind {
    /// Everyone on one page, a row each.
    Wall,
    /// A calendar page for each person.
    People,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Paper {
    Letter,
    A4,
}
impl Paper {
    /// Width and height in points. The pages are always landscape.
    fn size(self) -> (f32, f32) {
        match self {
            Self::Letter => (792., 612.),
            Self::A4 => (841.89, 595.28),
        }
    }
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PagesChoice {
    pub kind: PagesKind,
    pub weeks: i64,
    /// One of the ranges the last answer listed, by its id.
    pub range: Option<String>,
    pub paper: Paper,
    pub week_start: Weekday,
    /// Whose calendars to make. Everyone with a shift when left out.
    pub people: Option<BTreeSet<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PagesRequest {
    pub schedule_id: String,
    pub pages: PagesChoice,
}

/// How many weeks can go on a page.
const WEEKS: [i64; 4] = [1, 2, 4, 6];

/// Days that can be shown together.
#[derive(Serialize)]
pub struct Range {
    /// Its first and last day. Two ranges can start on the same day.
    pub id: String,
    pub label: String,
    /// Days of other schedules, before and after this one.
    pub days_before: i64,
    pub days_after: i64,
}
#[derive(Serialize)]
pub struct PagePerson {
    pub id: String,
    pub name: String,
    pub shifts: usize,
}
#[derive(Serialize)]
pub struct PrintPages {
    pub schedule_id: String,
    pub schedule_name: String,
    pub revision: i64,
    pub ranges: Vec<Range>,
    /// The chosen range: its place in `ranges`.
    pub range: usize,
    pub people: Vec<PagePerson>,
    pub width: f32,
    pub height: f32,
    pub pages: Vec<Sheet>,
    /// Changes when anything on the pages does.
    pub digest: String,
    #[serde(skip)]
    pub shifts: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Band {
    Day,
    Evening,
    Night,
}
/// A shift's start and end, in minutes from midnight of the day it is listed on.
/// Either can be on the next day.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Timing {
    start: i64,
    end: i64,
}
fn clock(minutes: i64) -> String {
    let minutes = minutes.rem_euclid(1440);
    format!("{:02}{:02}", minutes / 60, minutes % 60)
}
impl Timing {
    fn next_day(self) -> bool {
        self.start >= 1440
    }
    fn text(self) -> String {
        format!("{}–{}", clock(self.start), clock(self.end))
    }
}
struct Shift {
    date: LocalDate,
    /// The person's place in the list, or nobody for an open shift.
    person: Option<usize>,
    /// What the shift is called, as its place in `codes`.
    code: usize,
    timing: Timing,
    start: LocalDateTime,
    end: LocalDateTime,
    paid: i64,
}
impl Shift {
    /// "0645–1515", with the weekday in front when it starts on the next day.
    fn times(&self) -> String {
        if self.timing.next_day() {
            let weekday = sheet::short_weekday(self.start.date().weekday(), 3);
            format!("{weekday} {}", self.timing.text())
        } else {
            self.timing.text()
        }
    }
}
/// What is written in a cell: a position in one part of the day.
struct Code {
    text: String,
    band: Band,
    order: i64,
}
struct Person {
    id: String,
    name: String,
}
struct Plan {
    id: String,
    name: String,
    first: LocalDate,
    last: LocalDate,
    status: &'static str,
    revision: i64,
}
/// Everything that can be on a page, for the days that were asked for.
struct Roster {
    today: LocalDate,
    week_start: Weekday,
    /// Each day with the schedule it belongs to, if it has one.
    days: Vec<(LocalDate, Option<usize>)>,
    plans: Vec<Plan>,
    people: Vec<Person>,
    codes: Vec<Code>,
    /// By when they start.
    shifts: Vec<Shift>,
}
impl Roster {
    fn first(&self) -> LocalDate {
        self.days[0].0
    }
    fn last(&self) -> LocalDate {
        self.days[self.days.len() - 1].0
    }
    fn title(&self) -> String {
        long_range(self.first(), self.last())
    }
    /// What a page's first line says at the right, after `lead`. Two parts: one that
    /// can be cut, such as "Winter", and ". Draft, printed Dec 24, 2026".
    fn facts(&self, lead: Option<String>) -> (String, String) {
        let mut facts = Vec::from_iter(lead);
        let printed = format!("printed {}", day_in_year(self.today));
        let plan = &self.plans[0];
        // The stretches of days that have one status each.
        let mut parts: Vec<(&str, LocalDate, LocalDate)> = Vec::new();
        for (date, plan) in &self.days {
            let Some(plan) = plan else { continue };
            let status = self.plans[*plan].status;
            match parts.last_mut() {
                Some((other, _, end)) if *other == status && later(*end, 1) == *date => {
                    *end = *date;
                }
                _ => parts.push((status, *date, *date)),
            }
        }
        if parts.iter().any(|(status, ..)| *status != plan.status) {
            // "Final Dec 20 – 26, draft Dec 27 – Jan 30"
            let list = parts
                .iter()
                .enumerate()
                .map(|(i, (status, first, last))| {
                    let status = if i == 0 {
                        (*status).to_owned()
                    } else {
                        status.to_lowercase()
                    };
                    format!("{status} {}", short_range(*first, *last))
                })
                .collect::<Vec<_>>()
                .join(", ");
            facts.push(list);
            return (facts.join(". "), format!(", {printed}"));
        }
        // A schedule is named after its dates unless someone named it.
        let dates = [
            long_range(plan.first, plan.last),
            format!("{} – {}", day(plan.first), day(plan.last)),
            short_range(plan.first, plan.last),
            format!("{} to {}", plan.first.format(), plan.last.format()),
        ];
        let alone = self
            .days
            .iter()
            .all(|(_, plan)| plan.is_none_or(|plan| plan == 0));
        if alone && !dates.contains(&plan.name) {
            let mut name: String = plan.name.chars().take(48).collect();
            if name.len() < plan.name.len() {
                name = format!("{}…", name.trim_end());
            }
            facts.push(name);
        }
        let stop = if facts.is_empty() { "" } else { ". " };
        let status = plan.status;
        (facts.join(". "), format!("{stop}{status}, {printed}"))
    }
}

/// Text as it can stand on one line.
fn clean(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .take(NAME_SCALAR_LIMIT)
        .collect()
}

#[derive(FromRow)]
struct PlanRow {
    id: String,
    name: String,
    start_date: String,
    end_date: String,
    status: String,
    archived_at: Option<String>,
    revision: i64,
}
impl PlanRow {
    fn read(self) -> AppResult<Plan> {
        let first = LocalDate::parse(&self.start_date)?;
        let last = LocalDate::parse(&self.end_date)?;
        if last < first {
            return Err(structural());
        }
        Ok(Plan {
            id: self.id,
            name: clean(&self.name),
            first,
            last,
            status: match (self.archived_at, self.status.as_str()) {
                (Some(_), _) => "Archived",
                (None, "final") => "Final",
                _ => "Draft",
            },
            revision: self.revision,
        })
    }
}
/// The schedule and those that can fill the days around it. As on the board, a
/// final one goes first, then the nearest, then the newest, and one that shares
/// days with this schedule is left out.
async fn plans(tx: &mut Transaction<'_, Sqlite>, id: &str, days: i64) -> AppResult<Vec<Plan>> {
    let plan = sqlx::query_as::<_, PlanRow>(
        "SELECT id,name,start_date,end_date,status,archived_at,revision FROM schedules WHERE id=?",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| AppError::new(ErrorCode::NotFound, "Select an existing schedule."))?
    .read()?;
    let extra = days - plan.last.days_since(plan.first) - 1;
    let mut plans = vec![plan];
    if extra > 0 && plans[0].status != "Archived" {
        let others = sqlx::query_as::<_, PlanRow>(
            "SELECT id,name,start_date,end_date,status,archived_at,revision FROM schedules
             WHERE id<>?1 AND archived_at IS NULL
                AND ((start_date>?2 AND start_date<=?3) OR (end_date<?4 AND end_date>=?5))
             ORDER BY status='final' DESC,
                CASE WHEN start_date>?2 THEN julianday(start_date)-julianday(?2)
                    ELSE julianday(?4)-julianday(end_date) END,
                created_at DESC,id",
        )
        .bind(id)
        .bind(plans[0].last.format())
        .bind(later(plans[0].last, extra).format())
        .bind(plans[0].first.format())
        .bind(later(plans[0].first, -extra).format())
        .fetch_all(&mut **tx)
        .await?;
        for other in others {
            plans.push(other.read()?);
        }
    }
    Ok(plans)
}
/// A day this many days on, or the calendar's last one.
fn later(date: LocalDate, days: i64) -> LocalDate {
    date.add_days(days).unwrap_or(date)
}
fn range_id((first, last): (LocalDate, LocalDate)) -> String {
    format!("{}/{}", first.format(), last.format())
}
fn covering(plans: &[Plan], date: LocalDate) -> Option<usize> {
    plans
        .iter()
        .position(|plan| (plan.first..=plan.last).contains(&date))
}
/// The stretches of so many days that this schedule can be shown in. A long
/// schedule is cut up. A short one is shown alone, or with the days before or
/// after it when another schedule covers those.
fn ranges(plans: &[Plan], days: i64) -> Vec<(LocalDate, LocalDate)> {
    let plan = &plans[0];
    let length = plan.last.days_since(plan.first) + 1;
    if length > days {
        return (0..length)
            .step_by(days as usize)
            .map(|from| {
                let last = (from + days - 1).min(length - 1);
                (later(plan.first, from), later(plan.first, last))
            })
            .collect();
    }
    let extra = days - length;
    let covered = |date: &LocalDate| covering(plans, *date).is_some();
    let before = (1..=extra)
        .rev()
        .filter_map(|n| plan.first.subtract_days(n).ok())
        .find(covered)
        .map(|first| (first, plan.last));
    let after = (1..=extra)
        .rev()
        .filter_map(|n| plan.last.add_days(n).ok())
        .find(covered)
        .map(|last| (plan.first, last));
    [(plan.first, plan.last)]
        .into_iter()
        .chain(before)
        .chain(after)
        .collect()
}
/// The place of the range to show until one is chosen.
fn first_shown(
    plan: &Plan,
    ranges: &[(LocalDate, LocalDate)],
    weeks: i64,
    today: LocalDate,
) -> usize {
    let length = plan.last.days_since(plan.first) + 1;
    if length > weeks * 7 {
        // The days that are on now.
        return ranges
            .iter()
            .position(|(first, last)| (first..=last).contains(&&today))
            .unwrap_or(0);
    }
    // Someone who asks for more weeks than the schedule needs wants the days
    // around it too: those after it before those that are over, as on the board.
    let enough = WEEKS.iter().find(|weeks| *weeks * 7 >= length);
    if enough == Some(&weeks) {
        0
    } else {
        ranges.len() - 1
    }
}

#[derive(FromRow)]
struct ShiftRow {
    schedule_date: String,
    coverage_sort_order_snapshot: i64,
    position_name_snapshot: String,
    position_display_snapshot: Option<String>,
    position_seed_key_snapshot: Option<String>,
    shift_category_snapshot: String,
    shift_paid_minutes_snapshot: i64,
    assigned_employee_id: Option<String>,
    employee_name: Option<String>,
    open_shift: i64,
    actual_start_datetime: String,
    actual_end_datetime: String,
}

async fn roster(
    tx: &mut Transaction<'_, Sqlite>,
    plans: Vec<Plan>,
    (first, last): (LocalDate, LocalDate),
    today: LocalDate,
    week_start: Weekday,
) -> AppResult<Roster> {
    let days: Vec<_> = (0..=last.days_since(first))
        .map(|n| later(first, n))
        .map(|date| (date, covering(&plans, date)))
        .collect();
    let mut rows = Vec::new();
    for (index, plan) in plans.iter().enumerate() {
        if !days.iter().any(|(_, plan)| *plan == Some(index)) {
            continue;
        }
        // One more than the limit is enough to see that it was passed.
        let room = PRINT_ROW_LIMIT + 1 - rows.len();
        rows.extend(
            sqlx::query_as::<_, ShiftRow>(
                "SELECT a.schedule_date,a.coverage_sort_order_snapshot,
                    substr(a.position_name_snapshot,1,400) AS position_name_snapshot,
                    substr(a.position_display_snapshot,1,400) AS position_display_snapshot,
                    a.position_seed_key_snapshot,a.shift_category_snapshot,
                    a.shift_paid_minutes_snapshot,a.assigned_employee_id,
                    substr(coalesce(nullif(trim(a.employee_display_name_snapshot),''),
                        nullif(trim(coalesce(a.employee_first_name_snapshot,'')||' '
                            ||coalesce(a.employee_last_name_snapshot,'')),''),
                        e.display_name),1,400) AS employee_name,
                    a.open_shift,a.actual_start_datetime,a.actual_end_datetime
                 FROM schedule_assignments a LEFT JOIN employees e ON e.id=a.assigned_employee_id
                 WHERE a.schedule_id=? AND a.schedule_date BETWEEN ? AND ?
                 ORDER BY a.schedule_date,a.coverage_sort_order_snapshot,
                    a.coverage_slot_index_snapshot,a.actual_start_datetime,a.id LIMIT ?",
            )
            .bind(&plan.id)
            .bind(first.format())
            .bind(last.format())
            .bind(room as i64)
            .fetch_all(&mut **tx)
            .await?
            .into_iter()
            .map(|row| (index, row)),
        );
        if rows.len() > PRINT_ROW_LIMIT {
            return Err(row_limit(ExportFormat::Print, rows.len(), false));
        }
    }
    let mut roster = Roster {
        today,
        week_start,
        days,
        plans,
        people: Vec::new(),
        codes: Vec::new(),
        shifts: Vec::new(),
    };
    // Someone renamed between two schedules goes by the later name.
    let mut names = BTreeMap::new();
    let mut shifts: Vec<(Option<String>, Shift)> = Vec::new();
    for (index, row) in rows {
        let date = LocalDate::parse(&row.schedule_date).map_err(|_| structural())?;
        if covering(&roster.plans, date) != Some(index) {
            continue;
        }
        let start = LocalDateTime::parse(&row.actual_start_datetime).map_err(|_| structural())?;
        let end = LocalDateTime::parse(&row.actual_end_datetime).map_err(|_| structural())?;
        let code = roster.code(&row);
        let person = match (row.open_shift, row.assigned_employee_id) {
            (0, Some(id)) => {
                let name = clean(row.employee_name.as_deref().unwrap_or(""));
                let name = if name.is_empty() {
                    "Unknown employee".to_owned()
                } else {
                    name
                };
                match names.get(&id) {
                    Some((seen, _)) if *seen > date => {}
                    _ => {
                        names.insert(id.clone(), (date, name));
                    }
                }
                Some(id)
            }
            _ => None,
        };
        let from = date.midnight();
        let shift = Shift {
            date,
            person: None,
            code,
            timing: Timing {
                start: crate::local_values::whole_minutes_between(from, start),
                end: crate::local_values::whole_minutes_between(from, end),
            },
            start,
            end,
            paid: row.shift_paid_minutes_snapshot,
        };
        shifts.push((person, shift));
    }
    let mut people: BTreeMap<String, String> = names
        .into_iter()
        .map(|(id, (_, name))| (id, name))
        .collect();
    // Someone with no shifts is still on a page that is in use, as on the board.
    if last >= today && roster.plans[0].status != "Archived" {
        let staff: Vec<(String, String)> = sqlx::query_as(
            "SELECT id,display_name FROM employees
             WHERE active_status='active' AND archived_at IS NULL",
        )
        .fetch_all(&mut **tx)
        .await?;
        for (id, name) in staff {
            people.entry(id).or_insert_with(|| clean(&name));
        }
    }
    let labels = Labels::from_names(people.clone());
    roster.people = people
        .into_iter()
        .map(|(id, mut name)| {
            labels.apply(&id, &mut name);
            Person { id, name }
        })
        .collect();
    roster
        .people
        .sort_by_cached_key(|person| (stable_text_order_key(&person.name), person.id.clone()));
    let places: BTreeMap<_, _> = roster
        .people
        .iter()
        .enumerate()
        .map(|(i, person)| (person.id.clone(), i))
        .collect();
    roster.shifts = shifts
        .into_iter()
        .map(|(person, shift)| Shift {
            person: person.and_then(|id| places.get(&id).copied()),
            ..shift
        })
        .collect();
    roster.shifts.sort_by_key(|shift| shift.start);
    Ok(roster)
}
impl Roster {
    /// The place in the list of what this shift is called.
    fn code(&mut self, row: &ShiftRow) -> usize {
        let band = match row.shift_category_snapshot.as_str() {
            "night" => Band::Night,
            "evening" => Band::Evening,
            _ => Band::Day,
        };
        let name = clean(&row.position_name_snapshot);
        let text = row
            .position_display_snapshot
            .as_deref()
            .map(clean)
            .filter(|code| !code.is_empty())
            .or_else(|| {
                row.position_seed_key_snapshot
                    .as_deref()
                    .and_then(|key| crate::positions::built_in_code(key, &name))
                    .map(str::to_owned)
            })
            .unwrap_or(name);
        let order = row.coverage_sort_order_snapshot;
        match self
            .codes
            .iter()
            .position(|code| code.band == band && code.text == text)
        {
            Some(index) => {
                let code = &mut self.codes[index];
                code.order = code.order.min(order);
                index
            }
            None => {
                self.codes.push(Code { text, band, order });
                self.codes.len() - 1
            }
        }
    }
}

struct Loaded {
    roster: Roster,
    ranges: Vec<(LocalDate, LocalDate)>,
    range: usize,
}
async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    choice: &PagesChoice,
) -> AppResult<Loaded> {
    let today: String = sqlx::query_scalar("SELECT date('now','localtime')")
        .fetch_one(&mut **tx)
        .await?;
    let today = LocalDate::parse(&today)?;
    let days = choice.weeks * 7;
    let plans = plans(tx, id, days).await?;
    let ranges = ranges(&plans, days);
    let range = choice
        .range
        .as_ref()
        .and_then(|id| ranges.iter().position(|range| range_id(*range) == *id))
        .unwrap_or_else(|| first_shown(&plans[0], &ranges, choice.weeks, today));
    let roster = roster(tx, plans, ranges[range], today, choice.week_start).await?;
    Ok(Loaded {
        roster,
        ranges,
        range,
    })
}

/// The pages for a schedule, as they come out of the printer.
pub async fn build(paths: &DatabasePaths, request: PagesRequest) -> AppResult<PrintPages> {
    let PagesRequest {
        schedule_id,
        pages: choice,
    } = request;
    normalize_required_text(&schedule_id)?;
    if !WEEKS.contains(&choice.weeks) {
        return Err(AppError::new(
            ErrorCode::OutOfRange,
            "Choose 1, 2, 4 or 6 weeks.",
        ));
    }
    let mut connection = database::open_validation_reader(paths).await?;
    let loaded = async {
        let mut tx = connection.begin().await?;
        let result = load(&mut tx, &schedule_id, &choice).await;
        tx.rollback().await?;
        result
    }
    .await;
    let loaded = database::close_after(connection, loaded).await?;
    tauri::async_runtime::spawn_blocking(move || lay_out(loaded, &choice))
        .await
        .map_err(|_| crate::export_xlsx::generation_error())?
}
fn lay_out(loaded: Loaded, choice: &PagesChoice) -> AppResult<PrintPages> {
    let Loaded {
        roster,
        ranges,
        range,
    } = loaded;
    let face = Face::open()?;
    let (width, height) = choice.paper.size();
    let mut counts = vec![0; roster.people.len()];
    for shift in &roster.shifts {
        if let Some(person) = shift.person {
            counts[person] += 1;
        }
    }
    let pages = match choice.kind {
        PagesKind::Wall => wall::pages(&roster, &face, width, height),
        PagesKind::People => roster
            .people
            .iter()
            .enumerate()
            .filter(|(i, person)| match &choice.people {
                Some(chosen) => chosen.contains(&person.id),
                None => counts[*i] > 0,
            })
            .map(|(i, _)| people::page(&roster, &face, i, width, height))
            .collect(),
    };
    // Compared as text, so that a page counts as changed when it looks different.
    let mut digest = DefaultHasher::new();
    digest.write(&serde_json::to_vec(&pages).map_err(|_| crate::export_xlsx::generation_error())?);
    let plan = &roster.plans[0];
    Ok(PrintPages {
        schedule_id: plan.id.clone(),
        schedule_name: plan.name.clone(),
        revision: plan.revision,
        shifts: roster.shifts.len(),
        ranges: ranges
            .into_iter()
            .map(|(first, last)| Range {
                id: range_id((first, last)),
                label: short_range(first, last),
                days_before: plan.first.days_since(first).max(0),
                days_after: last.days_since(plan.last).max(0),
            })
            .collect(),
        range,
        people: roster
            .people
            .into_iter()
            .zip(counts)
            .map(|(person, shifts)| PagePerson {
                id: person.id,
                name: person.name,
                shifts,
            })
            .collect(),
        width,
        height,
        pages,
        digest: format!("{:016x}", digest.finish()),
    })
}
