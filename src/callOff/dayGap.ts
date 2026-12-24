import { isOpen, positionLabel } from "../lib/board";
import { localDateOrdinal, moveDate, parseLocalDate } from "../lib/localDate";
import { wallClockMinutes } from "../lib/localDateTime";
import { minutesClock } from "../lib/localTime";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";

const HOUR = 60;
const DAY = 24 * HOUR;
const MORNING = 7 * HOUR;

/** Minutes count from midnight on the day the shift to cover belongs to. */
interface Span {
  readonly start: number;
  readonly end: number;
}

export interface GapBar extends Span {
  readonly shift: Assignment;
  /** Belongs to the day before or after, and only its end or start is seen. */
  readonly carried: boolean;
  /** Nobody works it: it is open, or its person is the one who is out. */
  readonly empty: boolean;
}

export interface GapLane {
  readonly key: string;
  readonly label: string;
  readonly bars: readonly GapBar[];
}

export interface GapStep extends Span {
  readonly working: number;
  /** One when the shift to cover would add someone here. */
  readonly missing: number;
  /** Their name, but only when one person is alone. */
  readonly alone: string | null;
}

export interface DayGap {
  readonly axis: Span;
  readonly target: Span;
  readonly covered: boolean;
  readonly lanes: readonly GapLane[];
  readonly steps: readonly GapStep[];
  /** The hours of the shift with the fewest people. Empty once covered. */
  readonly thin: readonly (Span & { readonly working: number })[];
  /** Other shifts of the day that still need someone. */
  readonly otherOpen: readonly Assignment[];
  /** Shifts left out because their stored times cannot be read. */
  readonly unreadable: number;
}

export const clock = (minute: number) => minutesClock(minute).replace(":", "");

const overlaps = (a: Span, b: Span) => a.start < b.end && a.end > b.start;

/**
 * The day around a shift that lost its person. `out` holds the shifts of that
 * person that nobody works, and `assignments` reaches at least one day further
 * on both sides, because a night runs into the next morning. Null when the
 * times of the shift itself cannot be read.
 */
export function dayGap(
  target: Assignment,
  out: ReadonlySet<string>,
  assignments: readonly Assignment[],
  nameOf: (shift: Assignment) => string,
): DayGap | null {
  const date = parseLocalDate(target.schedule_date);
  if (!date.ok) return null;
  const origin = localDateOrdinal(date.value) * DAY;
  const yesterday = moveDate(target.schedule_date, -1);
  const tomorrow = moveDate(target.schedule_date, 1);

  let unreadable = 0;
  const own: GapBar[] = [];
  const near: GapBar[] = [];
  for (const shift of assignments) {
    const { schedule_date: day } = shift;
    if (day < yesterday || day > tomorrow) continue;
    const from = wallClockMinutes(shift.actual_start_datetime);
    const to = wallClockMinutes(shift.actual_end_datetime);
    const carried = day !== target.schedule_date;
    if (from === null || to === null || to <= from) {
      if (!carried) unreadable++;
      continue;
    }
    (carried ? near : own).push({
      shift,
      start: from - origin,
      end: to - origin,
      carried,
      empty: isOpen(shift) || out.has(shift.id),
    });
  }
  const wanted = own.find((bar) => bar.shift.id === target.id);
  if (!wanted) return null;

  let first = MORNING;
  let last = MORNING + DAY;
  for (const bar of own) {
    first = Math.min(first, bar.start);
    last = Math.max(last, bar.end);
  }
  // A little room before the first bar.
  const axis: Span = {
    start: Math.floor((first - 15) / HOUR) * HOUR,
    end: Math.ceil(last / HOUR) * HOUR,
  };
  const inside = near.filter((bar) => overlaps(bar, axis));

  own.sort(
    (a, b) =>
      a.start - b.start ||
      a.end - b.end ||
      positionLabel(a.shift).localeCompare(positionLabel(b.shift)) ||
      a.shift.coverage_slot_index_snapshot -
        b.shift.coverage_slot_index_snapshot,
  );
  const lanes = own.map((bar) => ({
    key: bar.shift.id,
    label: positionLabel(bar.shift),
    bars: [bar],
  }));
  // Last night's M belongs beside tonight's M. One without such a place gets
  // its own lane only when it says something about the shift to cover. The
  // next morning's shifts are counted but not drawn, unless they meet it too.
  for (const bar of inside) {
    if (bar.start >= axis.start && !overlaps(bar, wanted)) continue;
    const label = positionLabel(bar.shift);
    const lane = lanes.find(
      (l) => l.label === label && !l.bars.some((other) => overlaps(other, bar)),
    );
    if (lane) lane.bars.push(bar);
    else if (overlaps(bar, wanted) && !bar.empty)
      lanes.push({ key: bar.shift.id, label, bars: [bar] });
  }
  for (const lane of lanes) lane.bars.sort((a, b) => a.start - b.start);

  const covered = !wanted.empty;
  const working = [...own, ...inside].filter((bar) => !bar.empty);
  const cuts = new Set([axis.start, axis.end, wanted.start, wanted.end]);
  for (const { start, end } of working)
    for (const at of [start, end])
      if (at > axis.start && at < axis.end) cuts.add(at);
  const times = [...cuts].sort((a, b) => a - b);
  const steps: GapStep[] = [];
  for (let i = 1; i < times.length; i++) {
    const span = { start: times[i - 1]!, end: times[i]! };
    // Someone on a double shift is still one person.
    const people = new Map<string, string>();
    for (const bar of working)
      if (overlaps(bar, span))
        people.set(bar.shift.assigned_employee_id!, nameOf(bar.shift));
    const [alone = null] = people.size === 1 ? people.values() : [];
    const missing = !covered && overlaps(wanted, span) ? 1 : 0;
    const before = steps.at(-1);
    if (
      before &&
      before.working === people.size &&
      before.missing === missing &&
      before.alone === alone
    )
      steps[steps.length - 1] = { ...before, end: span.end };
    else steps.push({ ...span, working: people.size, missing, alone });
  }

  const short = steps.filter((step) => step.missing);
  const fewest = Math.min(...short.map((step) => step.working));
  const thin: (Span & { working: number })[] = [];
  for (const { start, end, working: count } of short) {
    if (count !== fewest) continue;
    const before = thin.at(-1);
    if (before?.end === start) thin[thin.length - 1] = { ...before, end };
    else thin.push({ start, end, working: count });
  }

  return {
    axis,
    target: { start: wanted.start, end: wanted.end },
    covered,
    lanes,
    steps,
    thin,
    otherOpen: own
      .filter((bar) => bar.empty && bar !== wanted)
      .map((bar) => bar.shift),
    unreadable,
  };
}

/** Labels every two hours counted from 0700. Every other one can be dropped. */
export function gapTicks({
  start,
  end,
}: Span): readonly { readonly minute: number; readonly major: boolean }[] {
  const ticks = [];
  for (
    let minute = MORNING - Math.floor((MORNING - start) / 120) * 120;
    minute <= end;
    minute += 120
  )
    ticks.push({ minute, major: (minute - MORNING) % 240 === 0 });
  return ticks;
}

const during = ({ start, end }: Span) =>
  `from ${clock(start)} to ${clock(end)}`;

/** "1 person", "3 people" */
export const peopleCount = (count: number) => plural(count, "person", "people");

function joined(parts: readonly string[]) {
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** What happens to the people who are there if nobody takes the shift. */
export function withoutCover({ steps }: DayGap): string {
  const short = steps.filter((step) => step.missing);
  const nobody = short.filter((step) => step.working === 0);
  const alone = short.filter((step) => step.alone !== null);
  if (!nobody.length && !alone.length) {
    const fewest = Math.min(...short.map((step) => step.working));
    return `Even without cover, at least ${fewest} people are working the whole time.`;
  }
  const sentences: string[] = [];
  if (nobody.length)
    sentences.push(`nobody is working ${joined(nobody.map(during))}.`);
  if (alone.length > 2) {
    const hours = alone.reduce((sum, s) => sum + s.end - s.start, 0) / HOUR;
    sentences.push(
      `one person is alone for ${Number(hours.toFixed(1))} h of the shift.`,
    );
  } else if (alone.length) {
    const [first, second] = alone;
    const whoNext = second?.alone === first!.alone ? "" : `${second?.alone} `;
    const next = second ? ` and ${whoNext}${during(second)}` : "";
    sentences.push(`${first!.alone} works alone ${during(first!)}${next}.`);
  }
  const [first, second] = sentences;
  if (!second) return `Without cover, ${first}`;
  return `Without cover, ${first} ${second[0]!.toUpperCase()}${second.slice(1)}`;
}
