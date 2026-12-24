//! The wall page: a row for each person and a column for each day, with a key to
//! the shift codes. More people than fit continue on a next page, under the same
//! heading.
use super::{
    Band, Code, Roster, Shift, Timing, clock,
    sheet::{
        Area, BOLD, BOTTOM, Canvas, Ink, SEMIBOLD, SIDE, SMALLEST, Sheet, TOP, Type, bold, day,
        fit, plain, short_names, short_range, short_weekday, shorten, stand,
    },
};
use crate::{
    export_pdf::Face,
    local_values::{LocalDate, Weekday},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

/// The empty space between a box and the lines around its cell.
const PAD: f32 = 1.3;
/// The space between two boxes in one cell.
const GAP: f32 = 1.;
/// More shifts than this in one cell go on another line.
const STACK: usize = 4;
const KEY_SIZE: f32 = 8.25;
const KEY_LINE: f32 = 10.;
const KEY_BOX: f32 = 12.;

#[derive(Clone, Copy, PartialEq)]
enum Times {
    /// Beside the code.
    Beside,
    Under,
    /// Only in the key.
    Key,
}
/// Sizes for a number of days, in points.
struct Look {
    title: f32,
    /// Days side by side. More go in a second table below.
    columns: usize,
    /// The lowest and the highest a row can be.
    row: (f32, f32),
    /// The highest a box can be. A higher row leaves space around it.
    tall_box: f32,
    /// The lowest a box can be when several share a cell.
    small_box: f32,
    head: f32,
    totals: f32,
    name: f32,
    /// How much of the weekday is written.
    letters: usize,
    times: Times,
}
fn look(days: usize) -> Look {
    let four = Look {
        title: 18.75,
        columns: days,
        row: (12., 31.),
        tall_box: 24.,
        small_box: 10.,
        head: 27.,
        totals: 17.,
        name: 9.75,
        letters: 2,
        times: Times::Key,
    };
    match days {
        0..=7 => Look {
            row: (13., 33.),
            small_box: 11.,
            letters: 3,
            times: Times::Beside,
            ..four
        },
        8..=14 => Look {
            row: (21., 34.),
            tall_box: 28.,
            small_box: 18.5,
            letters: 3,
            times: Times::Under,
            ..four
        },
        15..=28 => four,
        _ => Look {
            title: 15.75,
            columns: 21,
            row: (11.5, 16.),
            small_box: 9.,
            head: 14.,
            totals: 13.,
            name: 9.,
            ..four
        },
    }
}

/// One line of the table. Someone with very many shifts in a day has more.
struct Line {
    label: String,
    open: bool,
    first: bool,
    /// The shifts in each column.
    cells: Vec<Vec<usize>>,
    /// The most in one cell.
    stack: usize,
}
impl Line {
    fn height(&self, row: f32, look: &Look) -> f32 {
        if self.stack < 2 {
            return row;
        }
        let boxes = self.stack as f32;
        row.max(boxes * look.small_box + (boxes - 1.) * GAP + 2. * PAD)
    }
}
/// The part of a table that is on one page.
struct Piece {
    table: usize,
    lines: Range<usize>,
    totals: bool,
    y: f32,
}

/// When a code's shifts are, for the key.
struct Hours {
    usual: Timing,
    /// Weekdays that have other times.
    weekdays: Vec<(Weekday, Timing)>,
    /// Times that follow neither. Those shifts carry a mark.
    odd: Vec<Timing>,
}
const WEEK: [Weekday; 7] = [
    Weekday::Monday,
    Weekday::Tuesday,
    Weekday::Wednesday,
    Weekday::Thursday,
    Weekday::Friday,
    Weekday::Saturday,
    Weekday::Sunday,
];
fn most_common(timings: impl Iterator<Item = Timing>, tied: Option<Timing>) -> Option<Timing> {
    let mut counts = BTreeMap::<Timing, usize>::new();
    for timing in timings {
        *counts.entry(timing).or_default() += 1;
    }
    let most = counts.values().copied().max()?;
    tied.filter(|timing| counts.get(timing) == Some(&most))
        .or_else(|| {
            counts
                .into_iter()
                .find(|(_, count)| *count == most)
                .map(|(timing, _)| timing)
        })
}
impl Hours {
    fn new(roster: &Roster, code: usize, times: Times) -> Option<Self> {
        let all = || roster.shifts.iter().filter(move |shift| shift.code == code);
        let usual = most_common(all().map(|shift| shift.timing), None)?;
        let weekdays = WEEK
            .into_iter()
            .filter_map(|weekday| {
                let on = all().filter(|shift| shift.date.weekday() == weekday);
                let timing = most_common(on.map(|shift| shift.timing), Some(usual))?;
                (timing != usual).then_some((weekday, timing))
            })
            .collect();
        let mut hours = Self {
            usual,
            weekdays,
            odd: Vec::new(),
        };
        // Where the times are in the cells, they need no explanation.
        let odd: BTreeSet<Timing> = all()
            .filter(|shift| times == Times::Key && shift.timing != hours.expected(shift.date))
            .map(|shift| shift.timing)
            .collect();
        hours.odd = odd.into_iter().collect();
        Some(hours)
    }
    fn expected(&self, date: LocalDate) -> Timing {
        self.weekdays
            .iter()
            .find(|(weekday, _)| *weekday == date.weekday())
            .map_or(self.usual, |(_, timing)| *timing)
    }
    fn mark(&self, shift: &Shift) -> String {
        if shift.timing == self.expected(shift.date) {
            return String::new();
        }
        self.odd
            .iter()
            .position(|timing| *timing == shift.timing)
            .map_or(String::new(), mark)
    }
    /// "1900–0700 (Sat, Sun 1930; Wed 0015 next day)".
    fn text(&self) -> String {
        let next = |timing: Timing| if timing.next_day() { " next day" } else { "" };
        let mut others: Vec<(Vec<&str>, Timing)> = Vec::new();
        for (weekday, timing) in &self.weekdays {
            let name = short_weekday(*weekday, 3);
            match others.iter_mut().find(|(_, other)| other == timing) {
                Some((names, _)) => names.push(name),
                None => others.push((vec![name], *timing)),
            }
        }
        let weekdays = others.into_iter().map(|(names, timing)| {
            let times = if timing.end == self.usual.end {
                clock(timing.start)
            } else {
                timing.text()
            };
            format!("{} {times}{}", names.join(", "), next(timing))
        });
        let odd = self
            .odd
            .iter()
            .enumerate()
            .map(|(i, timing)| format!("{} {}{}", mark(i), timing.text(), next(*timing)));
        let others: Vec<String> = weekdays.chain(odd).collect();
        let usual = format!("{}{}", self.usual.text(), next(self.usual));
        if others.is_empty() {
            usual
        } else {
            format!("{usual} ({})", others.join("; "))
        }
    }
}
fn mark(index: usize) -> String {
    ["*", "†", "‡", "§", "¶"]
        .get(index)
        .map_or_else(|| format!("*{}", index + 1), |mark| (*mark).to_owned())
}

/// Codes that fit a cell. A position without a code of its own goes by its
/// first letters, and the key says what they stand for.
fn short_codes(face: &Face, codes: &[Code], width: f32) -> Vec<String> {
    let fits = |text: &str| face.width(text, SMALLEST) <= width;
    let mut used: BTreeSet<String> = codes
        .iter()
        .filter(|code| fits(&code.text))
        .map(|code| code.text.clone())
        .collect();
    let mut given = BTreeMap::<&str, String>::new();
    codes
        .iter()
        .map(|code| {
            if fits(&code.text) {
                return code.text.clone();
            }
            given
                .entry(&code.text)
                .or_insert_with(|| {
                    let words: Vec<&str> = code
                        .text
                        .split(|c: char| !c.is_alphanumeric())
                        .filter(|word| !word.is_empty())
                        .collect();
                    let letters: Vec<char> = if words.len() > 1 {
                        words
                            .iter()
                            .filter_map(|word| word.chars().next())
                            .flat_map(char::to_uppercase)
                            .collect()
                    } else {
                        code.text.chars().collect()
                    };
                    let mut number = 1;
                    let short = loop {
                        let end = if number == 1 {
                            String::new()
                        } else {
                            number.to_string()
                        };
                        let start = (1..=letters.len().min(4))
                            .rev()
                            .map(|n| letters[..n].iter().collect::<String>())
                            .find(|start| fits(&format!("{start}{end}")))
                            .unwrap_or_default();
                        let short = format!("{start}{end}");
                        if !short.is_empty() && !used.contains(&short) {
                            break short;
                        }
                        number += 1;
                    };
                    used.insert(short.clone());
                    short
                })
                .clone()
        })
        .collect()
}

struct Entry {
    code: usize,
    lines: Vec<String>,
}
struct Key {
    /// Each row with its height.
    rows: Vec<(f32, Vec<Entry>)>,
    /// How wide a code's box and a whole entry are.
    code: f32,
    entry: f32,
}
impl Key {
    fn new(
        roster: &Roster,
        face: &Face,
        codes: &[String],
        hours: &[Option<Hours>],
        width: f32,
    ) -> Self {
        let mut texts: Vec<(usize, String)> = hours
            .iter()
            .enumerate()
            .filter_map(|(i, hours)| {
                let hours = hours.as_ref()?.text();
                let name = &roster.codes[i].text;
                Some((
                    i,
                    if *name == codes[i] {
                        hours
                    } else {
                        format!("{name}, {hours}")
                    },
                ))
            })
            .collect();
        texts.sort_by_key(|(i, _)| {
            let code = &roster.codes[*i];
            (code.order, code.band, &code.text)
        });
        let code = texts
            .iter()
            .map(|(i, _)| face.width(&codes[*i], KEY_SIZE) + 8.)
            .fold(20., f32::max);
        // As many columns as make the key the lowest.
        let mut best: Option<Self> = None;
        for columns in 3..=6 {
            let entry = width / columns as f32;
            let entries: Vec<Entry> = texts
                .iter()
                .map(|(i, text)| Entry {
                    code: *i,
                    lines: wrap(face, text, KEY_SIZE, entry - code - 12.),
                })
                .collect();
            let mut rows: Vec<(f32, Vec<Entry>)> = Vec::new();
            for entry in entries {
                match rows.last_mut() {
                    Some((_, row)) if row.len() < columns => row.push(entry),
                    _ => rows.push((0., vec![entry])),
                }
            }
            for (height, row) in &mut rows {
                let lines = row.iter().map(|entry| entry.lines.len()).max().unwrap_or(1);
                *height = (lines as f32 * KEY_LINE).max(KEY_BOX) + 3.;
            }
            let key = Self { rows, code, entry };
            if best
                .as_ref()
                .is_none_or(|best| key.height() < best.height())
            {
                best = Some(key);
            }
        }
        best.unwrap_or(Self {
            rows: Vec::new(),
            code,
            entry: width,
        })
    }
    fn height(&self) -> f32 {
        self.rows.iter().map(|(height, _)| height).sum()
    }
}
fn wrap(face: &Face, text: &str, size: f32, width: f32) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for word in text.split(' ') {
        if let Some(line) = lines.last_mut() {
            let longer = format!("{line} {word}");
            if face.width(&longer, size) <= width {
                *line = longer;
                continue;
            }
        }
        lines.push(shorten(face, word, size, width));
    }
    lines
}

/// The lines of one table: the open shifts first, if it has any, then everyone.
fn lines(roster: &Roster, names: &[String], days: &[(LocalDate, Option<usize>)]) -> Vec<Line> {
    let mut found = BTreeMap::<(Option<usize>, LocalDate), Vec<usize>>::new();
    for (i, shift) in roster.shifts.iter().enumerate() {
        found.entry((shift.person, shift.date)).or_default().push(i);
    }
    let people = names
        .iter()
        .enumerate()
        .map(|(i, name)| (Some(i), name.clone()));
    std::iter::once((None, "Open shifts".to_owned()))
        .chain(people)
        .filter(|(person, _)| {
            person.is_some()
                || days
                    .iter()
                    .any(|(date, _)| found.contains_key(&(None, *date)))
        })
        .flat_map(|(person, label)| {
            let cells: Vec<Vec<usize>> = days
                .iter()
                .map(|(date, _)| found.get(&(person, *date)).cloned().unwrap_or_default())
                .collect();
            let most = cells.iter().map(Vec::len).max().unwrap_or(0);
            (0..most.div_ceil(STACK).max(1))
                .map(|n| {
                    let cells: Vec<Vec<usize>> = cells
                        .iter()
                        .map(|cell| cell.iter().skip(n * STACK).take(STACK).copied().collect())
                        .collect();
                    Line {
                        label: label.clone(),
                        open: person.is_none(),
                        first: n == 0,
                        stack: cells.iter().map(Vec::len).max().unwrap_or(0),
                        cells,
                    }
                })
                .collect::<Vec<_>>()
        })
        .collect()
}
/// Divides the tables over pages, with rows this high.
fn divide(tables: &[Vec<Line>], look: &Look, row: f32, top: f32, bottom: f32) -> Vec<Vec<Piece>> {
    let mut pages = vec![Vec::new()];
    let mut y = top;
    for (table, lines) in tables.iter().enumerate() {
        let heights: Vec<f32> = lines.iter().map(|line| line.height(row, look)).collect();
        let whole = look.head + heights.iter().sum::<f32>() + look.totals;
        let room = bottom - y;
        // A table that fits on a page of its own is not cut in two.
        if y > top && whole > room && (whole <= bottom - top || room < look.head + 6. * row) {
            pages.push(Vec::new());
            y = top;
        }
        let mut from = 0;
        while from < lines.len() {
            let start = y;
            y += look.head;
            let mut to = from;
            while to < lines.len() {
                // The totals stay with the last line.
                let last = to + 1 == lines.len();
                let need = heights[to] + if last { look.totals } else { 0. };
                if to > from && y + need > bottom + 0.01 {
                    break;
                }
                y += heights[to];
                to += 1;
            }
            let totals = to == lines.len();
            if let Some(page) = pages.last_mut() {
                page.push(Piece {
                    table,
                    lines: from..to,
                    totals,
                    y: start,
                });
            }
            if totals {
                y += look.totals + 8.;
            } else {
                pages.push(Vec::new());
                y = top;
            }
            from = to;
        }
    }
    pages
}

struct Wall<'a> {
    roster: &'a Roster,
    look: Look,
    codes: Vec<String>,
    hours: Vec<Option<Hours>>,
    /// How wide the names and a day are.
    name: f32,
    day: f32,
    row: f32,
}
pub(super) fn pages(roster: &Roster, face: &Face, width: f32, height: f32) -> Vec<Sheet> {
    let look = look(roster.days.len());
    let room = width - 2. * SIDE;
    let full: Vec<&str> = roster.people.iter().map(|person| &*person.name).collect();
    let name = full
        .iter()
        .map(|name| face.width(name, look.name) + 6.)
        .fold(62., f32::max)
        .min(108.);
    // A name gets a little smaller before it is cut.
    let names = short_names(face, &full, 7.5, name - 6.);
    let day = ((room - name) / look.columns as f32).min(110.);
    let codes = short_codes(
        face,
        &roster.codes,
        if look.times == Times::Beside {
            day * 0.4
        } else {
            day - 2. * PAD - 6.
        },
    );
    let hours: Vec<Option<Hours>> = (0..roster.codes.len())
        .map(|code| Hours::new(roster, code, look.times))
        .collect();
    let key = Key::new(roster, face, &codes, &hours, room);
    let tables: Vec<Vec<Line>> = roster
        .days
        .chunks(look.columns)
        .map(|days| lines(roster, &names, days))
        .collect();
    let top = TOP + look.title + 7.;
    // A very long key gets pages of its own.
    let apart = key.height() > height * 0.3;
    let bottom = height - BOTTOM - if apart { 0. } else { key.height() + 6. };
    // As few pages as the lowest rows give, then rows as high as those allow.
    let (lowest, highest) = look.row;
    let fewest = divide(&tables, &look, lowest, top, bottom).len();
    let mut row = highest;
    while row > lowest && divide(&tables, &look, row, top, bottom).len() > fewest {
        row = (row - 0.25).max(lowest);
    }
    let divided = divide(&tables, &look, row, top, bottom);
    let key_pages: Vec<&[(f32, Vec<Entry>)]> = if apart {
        let mut parts = Vec::new();
        let (mut from, mut y) = (0, top);
        for (i, (high, _)) in key.rows.iter().enumerate() {
            if y + high > bottom && i > from {
                parts.push(&key.rows[from..i]);
                (from, y) = (i, top);
            }
            y += high;
        }
        parts.push(&key.rows[from..]);
        parts
    } else {
        Vec::new()
    };
    let count = divided.len() + key_pages.len();
    let title = roster.title();
    let begin = |index: usize, look: &Look| {
        let mut canvas = Canvas::new(face);
        let (facts, mut end) = roster.facts(None);
        if count > 1 {
            end = format!("{end}, page {} of {count}", index + 1);
        }
        canvas.title(width, look.title, &title, &facts, &end);
        canvas
    };
    let wall = Wall {
        roster,
        look,
        codes,
        hours,
        name,
        day,
        row,
    };
    let mut sheets = Vec::new();
    for (index, pieces) in divided.iter().enumerate() {
        let mut canvas = begin(index, &wall.look);
        let mut y = top;
        for piece in pieces {
            y = wall.table(&mut canvas, piece, &tables[piece.table]);
        }
        if !apart {
            wall.key(&mut canvas, &key, &key.rows, y + 9.);
        }
        let open = roster.shifts.iter().filter(|shift| shift.person.is_none());
        sheets.push(canvas.finish(format!(
            "Wall page {} of {count}, {title}. {} people, {} of {} shifts filled.",
            index + 1,
            roster.people.len(),
            roster.shifts.len() - open.count(),
            roster.shifts.len(),
        )));
    }
    for (n, rows) in key_pages.into_iter().enumerate() {
        let index = divided.len() + n;
        let mut canvas = begin(index, &wall.look);
        wall.key(&mut canvas, &key, rows, top);
        sheets.push(canvas.finish(format!(
            "Wall page {} of {count}, {title}. Key to the shift codes.",
            index + 1
        )));
    }
    sheets
}
impl Wall<'_> {
    /// Draws a table, or the part of it that is on this page, and returns where
    /// it ends.
    fn table(&self, canvas: &mut Canvas, piece: &Piece, lines: &[Line]) -> f32 {
        let look = &self.look;
        let from = piece.table * look.columns;
        let days = &self.roster.days[from..(from + look.columns).min(self.roster.days.len())];
        let left = SIDE + self.name;
        let right = left + days.len() as f32 * self.day;
        let lines = &lines[piece.lines.clone()];
        let body = piece.y + look.head;
        let end = body
            + lines
                .iter()
                .map(|line| line.height(self.row, look))
                .sum::<f32>();
        let bottom = end + if piece.totals { look.totals } else { 0. };
        let column = |i: usize| left + i as f32 * self.day;
        for (i, (date, _)) in days.iter().enumerate() {
            if matches!(date.weekday(), Weekday::Saturday | Weekday::Sunday) {
                canvas.fill(
                    Area {
                        x: column(i),
                        y: piece.y,
                        w: self.day,
                        h: bottom - piece.y,
                    },
                    0.94,
                );
            }
        }
        for i in 0..=days.len() {
            canvas.down(column(i), piece.y, bottom - piece.y, 0.5, 0.82);
        }
        let mut y = body;
        for (i, line) in lines.iter().enumerate() {
            y += line.height(self.row, look);
            if lines.get(i + 1).is_some_and(|next| next.first) {
                canvas.across(SIDE, y, right - SIDE, 0.6, 0.67);
            }
        }
        canvas.across(SIDE, body, right - SIDE, 1., 0.);
        canvas.across(SIDE, end, right - SIDE, 1., 0.);
        // A line for each week, and a thicker one where another schedule starts.
        for (i, (date, plan)) in days.iter().enumerate() {
            let place = from + i;
            let other = place > 0 && self.roster.days[place - 1].1 != *plan;
            if other || (i > 0 && date.weekday() == self.roster.week_start) {
                let thick = if other { 2.6 } else { 1.4 };
                canvas.down(column(i), piece.y, bottom - piece.y, thick, 0.);
            }
        }
        self.head(canvas, piece.y, days, from);
        let mut y = body;
        for (i, line) in lines.iter().enumerate() {
            let height = line.height(self.row, look);
            if i == 0 || line.first {
                let style = Type {
                    size: fit(canvas.face, &line.label, look.name, self.name - 6.),
                    weight: if line.open { BOLD } else { SEMIBOLD },
                    ink: Ink::Black,
                };
                // Beside the first box of a cell with several.
                let middle = y + height / 2.;
                canvas.text(SIDE, stand(middle, style.size), style, &line.label);
            }
            for (i, cell) in line.cells.iter().enumerate() {
                self.cell(
                    canvas,
                    Area {
                        x: column(i),
                        y,
                        w: self.day,
                        h: height,
                    },
                    cell,
                );
            }
            y += height;
        }
        if piece.totals {
            self.totals(canvas, y, days);
        }
        bottom
    }
    fn head(&self, canvas: &mut Canvas, y: f32, days: &[(LocalDate, Option<usize>)], from: usize) {
        let look = &self.look;
        let one_line = self.roster.days.len() > look.columns;
        if one_line {
            let range = short_range(days[0].0, days[days.len() - 1].0);
            let size = fit(canvas.face, &range, 8.25, self.name - 6.);
            canvas.text(SIDE, stand(y + look.head / 2., size), bold(size), &range);
        }
        for (i, (date, _)) in days.iter().enumerate() {
            let x = SIDE + self.name + i as f32 * self.day;
            let weekday = short_weekday(date.weekday(), look.letters);
            // The month, where one starts. A narrow first day has no room for
            // it, and the title says it.
            let text = if date.day() == 1 || (from + i == 0 && self.roster.days.len() <= 14) {
                day(*date)
            } else {
                date.day().to_string()
            };
            if one_line {
                let both = format!("{weekday} {text}");
                let size = fit(canvas.face, &both, 8.25, self.day - 3.);
                let start = x + (self.day - canvas.face.width(&both, size)) / 2.;
                let line = stand(y + look.head / 2., size);
                canvas.text(start, line, plain(size), weekday);
                let after = canvas.face.width(&format!("{weekday} "), size);
                canvas.text(start + after, line, bold(size), &text);
            } else {
                let half = Area {
                    x: x + 1.,
                    y: y + 1.,
                    w: self.day - 2.,
                    h: look.head / 2. - 1.,
                };
                canvas.centered(half, plain(8.25), weekday);
                canvas.centered(
                    Area {
                        y: y + look.head / 2. - 0.5,
                        ..half
                    },
                    bold(9.75),
                    &text,
                );
            }
        }
    }
    fn cell(&self, canvas: &mut Canvas, area: Area, shifts: &[usize]) {
        if shifts.is_empty() {
            return;
        }
        let count = shifts.len() as f32;
        let space = area.h - 2. * PAD - (count - 1.) * GAP;
        let height = (space / count)
            .min(self.row - 2. * PAD)
            .min(self.look.tall_box);
        let used = count * height + (count - 1.) * GAP;
        let mut y = area.y + (area.h - used) / 2.;
        for shift in shifts {
            self.shift(
                canvas,
                Area {
                    x: area.x + PAD + 0.3,
                    y,
                    w: area.w - 2. * PAD - 0.6,
                    h: height,
                },
                &self.roster.shifts[*shift],
            );
            y += height + GAP;
        }
    }
    fn shift(&self, canvas: &mut Canvas, area: Area, shift: &Shift) {
        let open = shift.person.is_none();
        // An open shift is white. Where the key has its code for two parts of the
        // day, only the shade can say which one it is.
        let same = |code: &&String| **code == self.codes[shift.code];
        let shaded =
            !open || (self.look.times == Times::Key && self.codes.iter().filter(same).count() > 1);
        let band = if shaded {
            self.roster.codes[shift.code].band
        } else {
            Band::Day
        };
        let ink = canvas.shift_box(area, band, open);
        let inside = Area {
            x: area.x + 1.5,
            w: area.w - 3.,
            ..area
        };
        let mark = self.hours[shift.code]
            .as_ref()
            .map_or(String::new(), |hours| hours.mark(shift));
        let code = format!("{}{mark}", self.codes[shift.code]);
        let heavy = |size| Type { ink, ..bold(size) };
        let light = |size| Type { ink, ..plain(size) };
        match self.look.times {
            Times::Key => {
                canvas.centered(inside, heavy((area.h * 0.74).clamp(SMALLEST, 10.5)), &code);
            }
            Times::Under => {
                let half = area.h / 2.;
                let upper = Area {
                    y: area.y + area.h * 0.07,
                    h: half,
                    ..inside
                };
                // Beside the code, the weekday it starts on if that is the next.
                let weekday = if shift.timing.next_day() {
                    short_weekday(shift.start.date().weekday(), 3)
                } else {
                    ""
                };
                let size = (area.h * 0.44).min(10.5);
                let small = (area.h * 0.36).clamp(SMALLEST, 8.25);
                let after = canvas.face.width(weekday, small);
                let gap = if weekday.is_empty() { 0. } else { 3. };
                let size = fit(canvas.face, &code, size, inside.w - after - gap);
                let wide = canvas.face.width(&code, size);
                let x = inside.x + (inside.w - wide - gap - after) / 2.;
                let line = stand(upper.y + upper.h / 2., size);
                canvas.text(x, line, heavy(size), &code);
                canvas.text(x + wide + gap, line, light(small), weekday);
                let lower = Area {
                    y: area.y + half - area.h * 0.05,
                    ..upper
                };
                canvas.centered(lower, light(small), &shift.timing.text());
            }
            Times::Beside => {
                let gap = 5.;
                let size = (area.h * 0.74).min(10.5);
                let size = fit(canvas.face, &code, size, inside.w * 0.42);
                let wide = canvas.face.width(&code, size);
                let time = shift.times();
                let small = fit(
                    canvas.face,
                    &time,
                    (area.h * 0.68).min(9.75),
                    inside.w - wide - gap,
                );
                let whole = wide + gap + canvas.face.width(&time, small);
                let x = inside.x + (inside.w - whole) / 2.;
                let line = stand(area.y + area.h / 2., size);
                canvas.text(x, line, heavy(size), &code);
                canvas.text(x + wide + gap, line, light(small), &time);
            }
        }
    }
    /// The shifts that have someone, out of all that day needs.
    fn totals(&self, canvas: &mut Canvas, y: f32, days: &[(LocalDate, Option<usize>)]) {
        let look = &self.look;
        let middle = y + look.totals / 2. + 0.5;
        canvas.text(SIDE, stand(middle, 8.25), bold(8.25), "Shifts filled");
        for (i, (date, plan)) in days.iter().enumerate() {
            if plan.is_none() {
                continue;
            }
            let day = self
                .roster
                .shifts
                .iter()
                .filter(|shift| shift.date == *date);
            let (mut filled, mut needed) = (0, 0);
            for shift in day {
                needed += 1;
                filled += usize::from(shift.person.is_some());
            }
            let x = SIDE + self.name + i as f32 * self.day;
            let short = filled < needed;
            let style = if short { bold(8.25) } else { plain(8.25) };
            let area = Area {
                x: x + 1.5,
                y: middle - 5.,
                w: self.day - 3.,
                h: 10.,
            };
            let text = format!("{filled}/{needed}");
            let size = canvas.centered(area, style, &text);
            if short {
                let wide = canvas.face.width(&text, size);
                canvas.across(
                    x + (self.day - wide) / 2.,
                    stand(middle, size) + 1.6,
                    wide,
                    0.75,
                    0.,
                );
            }
        }
    }
    fn key(&self, canvas: &mut Canvas, key: &Key, rows: &[(f32, Vec<Entry>)], y: f32) {
        let mut y = y;
        for (height, row) in rows {
            for (i, entry) in row.iter().enumerate() {
                let x = SIDE + i as f32 * key.entry;
                let area = Area {
                    x,
                    y,
                    w: key.code,
                    h: KEY_BOX,
                };
                let band: Band = self.roster.codes[entry.code].band;
                let ink = canvas.shift_box(area, band, false);
                let inside = Area {
                    x: x + 1.5,
                    w: key.code - 3.,
                    ..area
                };
                canvas.centered(
                    inside,
                    Type {
                        ink,
                        ..bold(KEY_SIZE)
                    },
                    &self.codes[entry.code],
                );
                for (n, line) in entry.lines.iter().enumerate() {
                    canvas.text(
                        x + key.code + 4.,
                        stand(y + KEY_BOX / 2., KEY_SIZE) + n as f32 * KEY_LINE,
                        plain(KEY_SIZE),
                        line,
                    );
                }
            }
            y += height;
        }
    }
}
