//! A calendar page for one person: a row for each week, with their shifts and
//! times.
use super::{
    Roster, Shift, later,
    sheet::{
        Area, BOTTOM, Canvas, SIDE, Sheet, TITLE, TOP, Type, bold, day, fit, plain, short_weekday,
        shorten, stand,
    },
};
use crate::{
    export_pdf::Face,
    local_values::{LocalInterval, workweek_range},
    shift_time::paid_once,
};

const HEAD: f32 = 17.;
const FOOT: f32 = 20.;
/// The date's own line in a day.
const DATE: f32 = 17.;
/// The highest and the lowest a shift's box is.
const BOX: (f32, f32) = (27., 12.);
const GAP: f32 = 2.;

/// "37.75" for 2265 minutes.
fn hours(minutes: i64) -> String {
    let text = format!("{:.2}", minutes as f64 / 60.);
    text.trim_end_matches('0').trim_end_matches('.').to_owned()
}
fn count(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

pub(super) fn page(roster: &Roster, face: &Face, person: usize, width: f32, height: f32) -> Sheet {
    let mut canvas = Canvas::new(face);
    let name = &roster.people[person].name;
    canvas.title(
        width,
        18.75,
        name,
        &format!("{}. {}", roster.title(), roster.facts()),
    );
    let shifts: Vec<&Shift> = roster
        .shifts
        .iter()
        .filter(|shift| shift.person == Some(person))
        .collect();
    // Whole weeks, from the day a week starts on.
    let first =
        workweek_range(roster.first(), roster.week_start).map_or(roster.first(), |week| week.start);
    let weeks = (roster.last().days_since(first) / 7 + 1) as usize;
    let grid = Area {
        x: SIDE,
        y: TOP + TITLE,
        w: width - 2. * SIDE,
        h: height - TOP - TITLE - BOTTOM - FOOT,
    };
    let tallest = match weeks {
        1 => 195.,
        2 => 165.,
        _ => f32::INFINITY,
    };
    let row = ((grid.h - HEAD) / weeks as f32).min(tallest);
    let column = grid.w / 7.;
    let end = grid.y + HEAD + weeks as f32 * row;
    for i in 0..7 {
        let area = Area {
            x: grid.x + i as f32 * column,
            y: grid.y,
            w: column,
            h: HEAD,
        };
        let weekday = later(first, i).weekday();
        canvas.centered(area, bold(9.), short_weekday(weekday, 3));
    }
    for week in 0..weeks {
        for i in 0..7 {
            let date = later(first, (week * 7 + i) as i64);
            let area = Area {
                x: grid.x + i as f32 * column,
                y: grid.y + HEAD + week as f32 * row,
                w: column,
                h: row,
            };
            let Some((_, plan)) = roster.days.iter().find(|(other, _)| *other == date) else {
                canvas.fill(area, 0.94);
                continue;
            };
            let text = if date == roster.first() || date.day() == 1 {
                day(date)
            } else {
                date.day().to_string()
            };
            canvas.text(area.x + 5., area.y + 13., bold(10.5), &text);
            if plan.is_none() {
                canvas.text(area.x + 5., area.y + 25., plain(7.5), "No schedule");
            }
            let on: Vec<&Shift> = shifts
                .iter()
                .filter(|shift| shift.date == date)
                .copied()
                .collect();
            list(
                &mut canvas,
                roster,
                Area {
                    x: area.x + 4.,
                    y: area.y + DATE,
                    w: area.w - 8.,
                    h: area.h - DATE - 4.,
                },
                &on,
            );
        }
    }
    for week in 1..weeks {
        canvas.across(grid.x, grid.y + HEAD + week as f32 * row, grid.w, 0.75, 0.6);
    }
    for i in 1..7 {
        canvas.down(grid.x + i as f32 * column, grid.y, end - grid.y, 0.75, 0.6);
    }
    canvas.across(grid.x, grid.y + HEAD, grid.w, 1., 0.);
    canvas.frame(
        Area {
            h: end - grid.y,
            ..grid
        },
        1.2,
        0.,
    );
    let intervals: Vec<_> = shifts
        .iter()
        .filter_map(|shift| {
            let interval = LocalInterval::new(shift.start, shift.end).ok()?;
            Some((interval, shift.paid))
        })
        .collect();
    let paid = hours(paid_once(&intervals).iter().sum());
    let total = if shifts.is_empty() {
        "No shifts".to_owned()
    } else {
        format!(
            "{}, {paid} {}",
            count(shifts.len(), "shift", "shifts"),
            if paid == "1" { "hour" } else { "hours" }
        )
    };
    canvas.text(SIDE, end + 14., plain(9.75), &total);
    let label = format!("{name}, {}. {total}.", roster.title());
    canvas.finish(label)
}
/// A day's shifts under each other.
fn list(canvas: &mut Canvas, roster: &Roster, area: Area, shifts: &[&Shift]) {
    if shifts.is_empty() {
        return;
    }
    let (highest, lowest) = BOX;
    let most = (((area.h + GAP) / (lowest + GAP)) as usize).max(1);
    // The last line says how many did not fit.
    let shown = if shifts.len() > most {
        most.saturating_sub(1).max(1)
    } else {
        shifts.len()
    };
    let lines = if shown < shifts.len() {
        shown + 1
    } else {
        shown
    } as f32;
    let height = ((area.h - (lines - 1.) * GAP) / lines).min(highest);
    let mut y = area.y;
    for shift in &shifts[..shown] {
        entry(
            canvas,
            roster,
            Area {
                y,
                h: height,
                ..area
            },
            shift,
        );
        y += height + GAP;
    }
    if shown < shifts.len() {
        let text = format!("+{} more", shifts.len() - shown);
        canvas.text(area.x, stand(y + height / 2., 7.5), bold(7.5), &text);
    }
}
fn entry(canvas: &mut Canvas, roster: &Roster, area: Area, shift: &Shift) {
    let code = &roster.codes[shift.code];
    let ink = canvas.shift_box(area, code.band, false);
    let heavy = |size| Type { ink, ..bold(size) };
    let light = |size| Type { ink, ..plain(size) };
    let inside = Area {
        x: area.x + 5.,
        w: area.w - 10.,
        ..area
    };
    let time = shift.times();
    let size = (area.h * 0.5).clamp(8., 13.);
    let small = (area.h * 0.38).clamp(7., 10.);
    let gap = 6.;
    let room = inside.w - gap - canvas.face.width(&time, 7.);
    // A long name goes above the time, where there is height for both.
    if canvas.face.width(&code.text, 8.) > room && area.h >= 20. {
        let half = area.h / 2.;
        let name = shorten(canvas.face, &code.text, 8., inside.w);
        canvas.text(inside.x, stand(area.y + half * 0.58, 8.), heavy(8.), &name);
        let small = fit(canvas.face, &time, 8., inside.w);
        canvas.text(
            inside.x,
            stand(area.y + half * 1.42, small),
            light(small),
            &time,
        );
        return;
    }
    let size = fit(canvas.face, &code.text, size, room).max(8.);
    let name = shorten(canvas.face, &code.text, size, room);
    let wide = canvas.face.width(&name, size);
    let small = fit(canvas.face, &time, small, inside.w - gap - wide);
    let line = stand(area.y + area.h / 2., size);
    canvas.text(inside.x, line, heavy(size), &name);
    canvas.text(inside.x + wide + gap, line, light(small), &time);
}
