//! One page as plain shapes. The screen, the printer and the PDF draw the same
//! ones, so what is shown is what comes out.
use super::Band;
use crate::{
    export_pdf::Face,
    local_values::{LocalDate, Weekday},
};
use serde::Serialize;
use std::collections::BTreeSet;

/// Text on paper is never smaller than this, in points.
pub(super) const SMALLEST: f32 = 6.5;
/// The space left empty around a page. Printers cannot reach the very edge.
pub(super) const SIDE: f32 = 25.5;
pub(super) const TOP: f32 = 22.5;
pub(super) const BOTTOM: f32 = 19.5;
/// The height of the title line, with the gap below it.
pub(super) const TITLE: f32 = 26.;
/// How much of a letter's size a capital or a digit is high.
const CAPITAL: f32 = 0.714;
/// How thick the outline of bold text is, for its size.
pub(super) const BOLD: f32 = 0.035;
/// Names are a little lighter than the codes beside them.
pub(super) const SEMIBOLD: f32 = 0.022;

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Ink {
    Black,
    White,
}
/// Everything is in points, from the top left corner of the page. Grays go from
/// 0, black, to 1, white.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Mark {
    Fill {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        gray: f32,
    },
    Outline {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        gray: f32,
        line: f32,
        dash: Vec<f32>,
    },
    /// `y` is the line the letters stand on. `bold` is the thickness of an
    /// outline around them, because only one weight of the font is bundled.
    Text {
        x: f32,
        y: f32,
        size: f32,
        bold: f32,
        ink: Ink,
        text: String,
    },
}
#[derive(Serialize)]
pub struct Sheet {
    /// What the page is, for people who cannot see it.
    pub label: String,
    pub marks: Vec<Mark>,
}

#[derive(Clone, Copy)]
pub(super) struct Area {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}
#[derive(Clone, Copy)]
pub(super) struct Type {
    pub size: f32,
    pub weight: f32,
    pub ink: Ink,
}
pub(super) const fn plain(size: f32) -> Type {
    Type {
        size,
        weight: 0.,
        ink: Ink::Black,
    }
}
pub(super) const fn bold(size: f32) -> Type {
    Type {
        size,
        weight: BOLD,
        ink: Ink::Black,
    }
}

pub(super) struct Canvas<'a> {
    pub face: &'a Face,
    marks: Vec<Mark>,
}
impl<'a> Canvas<'a> {
    pub fn new(face: &'a Face) -> Self {
        Self {
            face,
            marks: Vec::new(),
        }
    }
    pub fn finish(self, label: String) -> Sheet {
        Sheet {
            label,
            marks: self.marks,
        }
    }
    pub fn fill(&mut self, area: Area, gray: f32) {
        self.marks.push(Mark::Fill {
            x: area.x,
            y: area.y,
            w: area.w,
            h: area.h,
            r: 0.,
            gray,
        });
    }
    /// A line `thick` points wide with its middle at `y`.
    pub fn across(&mut self, x: f32, y: f32, w: f32, thick: f32, gray: f32) {
        self.fill(
            Area {
                x,
                y: y - thick / 2.,
                w,
                h: thick,
            },
            gray,
        );
    }
    /// A line `thick` points wide with its middle at `x`.
    pub fn down(&mut self, x: f32, y: f32, h: f32, thick: f32, gray: f32) {
        self.fill(
            Area {
                x: x - thick / 2.,
                y,
                w: thick,
                h,
            },
            gray,
        );
    }
    pub fn frame(&mut self, area: Area, line: f32, gray: f32) {
        self.marks.push(Mark::Outline {
            x: area.x,
            y: area.y,
            w: area.w,
            h: area.h,
            r: 0.,
            gray,
            line,
            dash: Vec::new(),
        });
    }
    /// The box a shift is in, and the color of the text on it. Nights are solid,
    /// evenings gray, days outlined and open shifts dashed, so that a black and
    /// white copy still reads.
    pub fn shift_box(&mut self, area: Area, band: Band, open: bool) -> Ink {
        let r = (area.h / 5.).min(2.25);
        let (gray, ink) = match band {
            Band::Day => (1., Ink::Black),
            Band::Evening => (0.81, Ink::Black),
            Band::Night => (0.07, Ink::White),
        };
        let line = if open { 1.2 } else { 0.75 };
        let inside = Area {
            x: area.x + line / 2.,
            y: area.y + line / 2.,
            w: area.w - line,
            h: area.h - line,
        };
        // Weekends are shaded, so an outlined box needs its own white.
        let filled = if band == Band::Day { inside } else { area };
        self.marks.push(Mark::Fill {
            x: filled.x,
            y: filled.y,
            w: filled.w,
            h: filled.h,
            r,
            gray,
        });
        if open || band == Band::Day {
            self.marks.push(Mark::Outline {
                x: inside.x,
                y: inside.y,
                w: inside.w,
                h: inside.h,
                r,
                gray: match (open, ink) {
                    (false, _) => 0.45,
                    (true, Ink::Black) => 0.,
                    // Black dashes would not show on a night.
                    (true, Ink::White) => 1.,
                },
                line,
                dash: if open { vec![3., 2.] } else { Vec::new() },
            });
        }
        ink
    }
    /// Text from `x`, standing on `y`.
    pub fn text(&mut self, x: f32, y: f32, style: Type, text: &str) {
        if text.is_empty() {
            return;
        }
        self.marks.push(Mark::Text {
            x,
            y,
            size: style.size,
            bold: style.size * style.weight,
            ink: style.ink,
            text: text.to_owned(),
        });
    }
    /// Text that ends at `right`.
    pub fn text_to(&mut self, right: f32, y: f32, style: Type, text: &str) {
        let width = self.face.width(text, style.size);
        self.text(right - width, y, style, text);
    }
    /// Text in the middle of an area. Returns the size it got: it shrinks to
    /// the area's width, but not below what can be read.
    pub fn centered(&mut self, area: Area, style: Type, text: &str) -> f32 {
        let size = fit(self.face, text, style.size, area.w);
        let width = self.face.width(text, size);
        self.text(
            area.x + (area.w - width) / 2.,
            stand(area.y + area.h / 2., size),
            Type { size, ..style },
            text,
        );
        size
    }
    /// A page's own first line: what it is, and its facts at the right. `end`
    /// follows the facts and is never cut.
    pub fn title(&mut self, width: f32, size: f32, title: &str, facts: &str, end: &str) {
        let y = TOP + 15.;
        let room = width - 2. * SIDE;
        let name = shorten(self.face, title, size, room * 0.55);
        let left = self.face.width(&name, size);
        self.text(SIDE, y, bold(size), &name);
        let room = room - left - 18. - self.face.width(end, 9.75);
        let facts = shorten(self.face, facts, 9.75, room);
        self.text_to(width - SIDE, y, plain(9.75), &(facts + end));
    }
}

/// Where text of this size stands to have its capitals centered on `middle`.
pub(super) fn stand(middle: f32, size: f32) -> f32 {
    middle + size * CAPITAL / 2.
}
/// The largest size up to `size` at which the text is no wider than `width`,
/// but not below what can be read.
pub(super) fn fit(face: &Face, text: &str, size: f32, width: f32) -> f32 {
    let wide = face.width(text, size);
    if wide <= width {
        size
    } else {
        (size * width / wide).max(SMALLEST).min(size)
    }
}
/// The text, or as much of it as fits before "…".
pub(super) fn shorten(face: &Face, text: &str, size: f32, width: f32) -> String {
    if face.width(text, size) <= width {
        return text.to_owned();
    }
    let mut short = text.to_owned();
    while short.pop().is_some() {
        let candidate = format!("{}…", short.trim_end());
        if face.width(&candidate, size) <= width {
            return candidate;
        }
    }
    "…".to_owned()
}
/// Names that fit a column. A long one keeps the first name and the start of
/// the last, or an initial and more of the last: the first that can only mean
/// that person.
pub(super) fn short_names(face: &Face, names: &[&str], size: f32, width: f32) -> Vec<String> {
    let fits = |text: &str| face.width(text, size) <= width;
    let people: Vec<Name> = names.iter().map(|name| Name::new(name)).collect();
    let mut used: BTreeSet<String> = names
        .iter()
        .filter(|name| fits(name))
        .map(|name| (*name).to_owned())
        .collect();
    names
        .iter()
        .zip(&people)
        .map(|(name, person)| {
            if fits(name) {
                return (*name).to_owned();
            }
            let others = || people.iter().filter(|other| !std::ptr::eq(*other, person));
            let ways = person.ways();
            let short = ways
                .iter()
                .filter(|shown| fits(&person.text(shown)))
                .find(|shown| !others().any(|other| person.could_be(shown, other)))
                .map(|shown| person.text(shown))
                // At least no two rows with the same text.
                .or_else(|| {
                    ways.iter()
                        .map(|shown| person.text(shown))
                        .find(|text| fits(text) && !used.contains(text))
                })
                .unwrap_or_else(|| shorten(face, name, size, width));
            used.insert(short.clone());
            short
        })
        .collect()
}
struct Name {
    first: Vec<char>,
    last: Vec<char>,
    /// The " #2" that tells two people with the same name apart.
    number: String,
}
/// How many letters show: of the first name, and from the start and the end of
/// the last.
struct Shown {
    first: usize,
    start: usize,
    end: usize,
}
impl Name {
    fn new(name: &str) -> Self {
        let (person, number) = match name.rsplit_once(" #") {
            Some((person, number)) if number.chars().all(|c| c.is_ascii_digit()) => {
                (person, format!(" #{number}"))
            }
            _ => (name, String::new()),
        };
        let (first, last) = person.split_once(' ').unwrap_or(("", person));
        let last = last.split_whitespace().next_back().unwrap_or("");
        Self {
            first: first.chars().collect(),
            last: last.chars().collect(),
            number,
        }
    }
    /// The ways to cut this name, best first.
    fn ways(&self) -> Vec<Shown> {
        const LEAST: usize = 3;
        let last = self.last.len();
        let firsts = [self.first.len(), self.first.len().min(1)];
        let starts = firsts.iter().flat_map(|&first| {
            (LEAST.min(last)..=last).rev().map(move |start| Shown {
                first,
                start,
                end: 0,
            })
        });
        let ends = firsts.iter().flat_map(|&first| {
            (2 * LEAST..last).rev().flat_map(move |letters| {
                (LEAST..=letters - LEAST).map(move |end| Shown {
                    first,
                    start: letters - end,
                    end,
                })
            })
        });
        starts.chain(ends).collect()
    }
    fn text(&self, shown: &Shown) -> String {
        let mut text: String = self.first[..shown.first].iter().collect();
        if shown.first < self.first.len() {
            text.push('.');
        }
        if !text.is_empty() {
            text.push(' ');
        }
        text.extend(&self.last[..shown.start]);
        if self.cuts(shown) {
            text.push('…');
            text.extend(&self.last[self.last.len() - shown.end..]);
        }
        text + &self.number
    }
    fn cuts(&self, shown: &Shown) -> bool {
        shown.start + shown.end < self.last.len()
    }
    /// Whether the letters that show also fit the other person's name.
    fn could_be(&self, shown: &Shown, other: &Self) -> bool {
        let same = |a: &[char], b: &[char]| {
            a.iter()
                .flat_map(|c| c.to_lowercase())
                .eq(b.iter().flat_map(|c| c.to_lowercase()))
        };
        let (first, last) = (&other.first, &other.last);
        let first = if shown.first < self.first.len() {
            first.len() >= shown.first && same(&first[..shown.first], &self.first[..shown.first])
        } else {
            same(first, &self.first)
        };
        let last = if self.cuts(shown) {
            last.len() >= shown.start + shown.end
                && same(&last[..shown.start], &self.last[..shown.start])
                && same(
                    &last[last.len() - shown.end..],
                    &self.last[self.last.len() - shown.end..],
                )
        } else {
            same(last, &self.last)
        };
        first && last && (self.number.is_empty() || self.number == other.number)
    }
}

pub(super) fn short_weekday(day: Weekday, letters: usize) -> &'static str {
    &day.english_label()[..letters]
}
pub(super) fn day(date: LocalDate) -> String {
    format!("{} {}", MONTHS[date.month() as usize - 1], date.day())
}
pub(super) fn day_in_year(date: LocalDate) -> String {
    format!("{}, {}", day(date), date.year())
}
/// "Jan 3 – 9", or "Dec 27 – Jan 2".
pub(super) fn short_range(first: LocalDate, last: LocalDate) -> String {
    if first == last {
        day(first)
    } else if (first.year(), first.month()) == (last.year(), last.month()) {
        format!("{} – {}", day(first), last.day())
    } else {
        format!("{} – {}", day(first), day(last))
    }
}
/// "Jan 3 – Jan 30, 2027", or "Dec 20, 2026 – Jan 30, 2027".
pub(super) fn long_range(first: LocalDate, last: LocalDate) -> String {
    if first == last {
        day_in_year(first)
    } else if first.year() == last.year() {
        format!("{} – {}", day(first), day_in_year(last))
    } else {
        format!("{} – {}", day_in_year(first), day_in_year(last))
    }
}
