import { useId, useMemo, useState, type SubmitEvent } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useDialogDraft } from "../hooks/useWindowDraft";
import {
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { ModalDialog } from "../components/ModalDialog";
import { timings } from "../coverage/timings";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import type { Employee } from "../lib/employees";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { parseFlexibleTime } from "../lib/localTime";
import { colorStyle } from "../lib/magnetColor";
import {
  isOvernightShift,
  listPositions,
  type Position,
} from "../lib/positionsCoverage";
import type { Feedback } from "../lib/recordFeedback";
import { isActive } from "../lib/records";
import type { AddShiftRequest } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import { shiftNameHasClock } from "../lib/shiftTime";
import { listShiftTemplates, type ShiftTemplate } from "../lib/shiftTemplates";
import { capitalize, textSearchKey } from "../lib/text";
import { MONTH_WORDS, monthAndDay } from "../typeIt/words";

type Request = Omit<AddShiftRequest, "acknowledged_warning_ids">;

/** Quick-add tokens read as a clock time: "7:00", "0700", "700", "7a", "7:30pm". */
const clockToken = /^(\d{1,2}:\d{2}|\d{3,4}|\d{1,2}(:\d{2})?(a|am|p|pm))$/;
/** A word that a following "am" or "pm" makes a clock time: "7" or "7:30". */
const clockHour = /^(0?[1-9]|1[0-2])(:\d{2})?$/;
/** The "am" or "pm" typed apart from its hour. */
const meridiem = /^[ap]m\b/;
/** A day of the month: "5", "05" or "5th". */
const dayWord = /^(0?[1-9]|[12]\d|3[01])(st|nd|rd|th)?$/;
/** A date typed as "1/5", "1/5/27" or "1/5/2027". */
const slashDate = /^\d{1,2}\/\d{1,2}(\/(\d{2}|\d{4}))?$/;

const weekdayWords = new Map([
  ["sun", 0],
  ["sunday", 0],
  ["mon", 1],
  ["monday", 1],
  ["tue", 2],
  ["tues", 2],
  ["tuesday", 2],
  ["wed", 3],
  ["weds", 3],
  ["wednesday", 3],
  ["thu", 4],
  ["thur", 4],
  ["thurs", 4],
  ["thursday", 4],
  ["fri", 5],
  ["friday", 5],
  ["sat", 6],
  ["saturday", 6],
]);
/** Words with their own meaning, never taken as part of somebody's name. */
const reservedWords = new Set([
  ...weekdayWords.keys(),
  "open",
  "unassigned",
  "day",
  "evening",
  "night",
]);
/** Words that can stand in quick-add text without naming anybody. */
const smallWords = new Set([
  ...reservedWords,
  ..."eve morning afternoon am pm this next".split(" "),
  ..."shift extra add new please".split(" "),
  ..."an and at by for from in of on the to with".split(" "),
]);

/** "5-Jan" as "1/5" and "5-Jan-27" as "1/5/27". Any other word with a month
 * between dashes comes apart at them, and the rest stay whole. */
function splitMonthDashes(word: string): readonly string[] {
  const parts = word.split("-");
  const month = parts.find((part) => MONTH_WORDS.has(part));
  if (month === undefined) return [word];
  const rest = parts.filter((part) => part !== month);
  const date = [MONTH_WORDS.get(month), ...rest].join("/");
  return slashDate.test(date) ? [date] : parts;
}

/** The words of quick-add text or of a name, spelled one way: "O'Neil-Ray" is
 * "oneil" and "ray", and "Jan5" is "jan" and "5". A time range such as
 * "0900–1730" and a date such as "1/5" stay one word. */
const words = (text: string) =>
  textSearchKey(text)
    .replace(/['’]/g, "")
    .replace(/[–—]/g, "-")
    .split(/[\s,;]+/)
    .flatMap((part) =>
      slashDate.test(part)
        ? [part]
        : part.split(/[^\p{L}\p{M}\p{N}#:-]+|(?<=\p{L})-(?=\p{L})/u),
    )
    .flatMap((word) => monthAndDay(word) ?? splitMonthDashes(word))
    .filter((word) => /[\p{L}\p{N}]/u.test(word));

type NamesOf<T> = (record: T) => readonly string[];
const staffNames: NamesOf<Employee> = (e) => [
  e.display_name,
  `${e.first_name} ${e.last_name}`,
];
const positionNames: NamesOf<Position> = (p) => [p.name, p.display_label ?? ""];
const shiftNames: NamesOf<ShiftTemplate> = (t) => [t.name];

const splitNames = new WeakMap<object, readonly (readonly string[])[]>();
/** The words of every name of a record. They are kept, as each typed key reads
 * all staff several times. */
function nameWords<T extends object>(record: T, namesOf: NamesOf<T>) {
  let names = splitNames.get(record);
  if (!names) {
    names = namesOf(record).map(words);
    splitNames.set(record, names);
  }
  return names;
}

/** A record the text names, and the words that are left without its name. */
interface Match<T> {
  readonly record: T;
  readonly rest: readonly string[];
}

/** Every record with a name that stands in the text word for word. */
function fullNames<T extends object>(
  text: readonly string[],
  records: readonly T[],
  namesOf: NamesOf<T>,
) {
  return records.flatMap((record) =>
    nameWords(record, namesOf).flatMap((parts) => {
      const at = text.findIndex((_, start) =>
        parts.every((part, i) => part === text[start + i]),
      );
      return parts.length > 0 && at >= 0
        ? [{ record, at, size: parts.length }]
        : [];
    }),
  );
}

/** The record with the longest full name in the text, so "T12" is not T1.
 * Several when they share that name or the text has two such names. */
function namedInFull<T extends object>(
  text: readonly string[],
  records: readonly T[],
  namesOf: NamesOf<T>,
): readonly Match<T>[] {
  const found = fullNames(text, records, namesOf);
  const size = Math.max(...found.map((match) => match.size));
  const longest = found.filter((match) => match.size === size);
  return longest
    .filter(
      ({ record }, i) => longest.findIndex((m) => m.record === record) === i,
    )
    .map(({ record, at }) => ({
      record,
      rest: text.filter((_, i) => i < at || i >= at + size),
    }));
}

/** The record with the most words of its name in the text. Several when that
 * is a tie, such as a first name two people share. */
function namedInPart<T extends object>(
  text: readonly string[],
  records: readonly T[],
  namesOf: NamesOf<T>,
): readonly Match<T>[] {
  // Full names that tie stay a tie: their parts can't tell them apart.
  if (fullNames(text, records, namesOf).length > 0) return [];
  const found = records.map((record) => ({
    record,
    said: [...new Set(nameWords(record, namesOf).flat())].filter(
      (word) =>
        word.length >= 3 && !reservedWords.has(word) && text.includes(word),
    ),
  }));
  const most = Math.max(...found.map(({ said }) => said.length));
  if (most === 0) return [];
  return found
    .filter(({ said }) => said.length === most)
    .map(({ record, said }) => ({
      record,
      rest: text.filter((word) => !said.includes(word)),
    }));
}

/** The text with every date such as "Jan 5" or "5 Jan" joined into one word,
 * "jan/5", so that none of it is taken for a name, a time or another day. "Jan
 * 5, 2027" and "5th of Jan" can't mean a person called Jan, so they lose the
 * name as well: "1/5/2027" and "1/5". `isName` tells the 4 of "Unit 4" from a
 * day. */
function joinDates(
  text: readonly string[],
  isName: (at: number) => boolean,
  isYear: (word: string) => boolean,
): readonly string[] {
  const word = (at: number) => text[at] ?? "";
  const isMonth = (at: number) => MONTH_WORDS.has(word(at)) && !isName(at);
  const isDay = (at: number) => dayWord.test(word(at)) && !isName(at);
  const joined: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const monthFirst = isMonth(i) && isDay(i + 1);
    // In "5 Jan 9" the month belongs to the 9, but in "5 Jan 9 am" to the 5.
    const dayFirst =
      isDay(i) &&
      isMonth(i + 1) &&
      (!isDay(i + 2) || meridiem.test(word(i + 3)));
    const dayOf = isDay(i) && word(i + 1) === "of" && isMonth(i + 2);
    if (!monthFirst && !dayFirst && !dayOf) {
      joined.push(word(i));
      continue;
    }
    const end = dayOf ? i + 2 : i + 1;
    const month = word(monthFirst ? i : end);
    const date = [month, parseInt(word(monthFirst ? end : i), 10)];
    i = end;
    if (isYear(word(i + 1))) date.push(word(++i));
    if (dayOf || date.length > 2) date[0] = MONTH_WORDS.get(month) ?? month;
    joined.push(date.join("/"));
  }
  return joined;
}

/** The parts of a joined date, or of one typed as "1/5/27". */
function dateParts(date: string) {
  const [month = "", day = "", year] = date.split("/");
  return {
    month: MONTH_WORDS.get(month) ?? Number(month),
    day: parseInt(day, 10),
    year: year && Number(year.padStart(4, "20")),
  };
}

/** The schedule's first day on this weekday, day of the month, or both, in the
 * month and year if the text has them. */
function firstDate(
  schedule: Schedule,
  weekday: number | undefined,
  day: number | undefined,
  month: number | undefined,
  year: number | undefined,
) {
  const start = parseLocalDate(schedule.start_date);
  if (!start.ok || (weekday === undefined && day === undefined))
    return undefined;
  for (let offset = 0; offset <= 400; offset++) {
    const date = addLocalDays(start.value, offset);
    if (!date.ok) break;
    const iso = formatLocalDate(date.value);
    if (iso > schedule.end_date) break;
    if (
      (day === undefined || date.value.day === day) &&
      (month === undefined || date.value.month === month) &&
      (year === undefined || date.value.year === year) &&
      (weekday === undefined || localWeekday(date.value) === weekday)
    )
      return iso;
  }
  return undefined;
}

const shiftLabel = (t: ShiftTemplate) => {
  const paid = formatHours(t.paid_minutes);
  return shiftNameHasClock(t.name, t.start_time, t.end_time)
    ? `${t.name} (${paid})`
    : `${t.name} · ${t.start_time}–${t.end_time} (${paid})`;
};

/** The shift this schedule already pairs with a position most often, or one
 * named after the position, such as "Project 0900–1730" for Project. */
function usualShift(
  positionId: string,
  positionName: string,
  roster: AssignmentIndex,
  shifts: readonly ShiftTemplate[],
) {
  const counts = new Map<string, number>();
  for (const row of roster.rows)
    if (row.shift_position_id === positionId)
      counts.set(
        row.shift_template_id,
        (counts.get(row.shift_template_id) ?? 0) + 1,
      );
  let best = "";
  for (const [id, count] of counts)
    if (shifts.some((t) => t.id === id) && count > (counts.get(best) ?? 0))
      best = id;
  if (best) return best;
  const name = positionName.toLowerCase() + " ";
  return shifts.find((t) => t.name.toLowerCase().startsWith(name))?.id ?? "";
}

/** Whether a shift in this schedule starts the day after its schedule date,
 * going by its row on this day, or else its first row, preferring this
 * position. */
function usuallyNextDay(
  roster: AssignmentIndex,
  shiftId: string,
  date: string,
  positionId: string,
) {
  const nearness = (row: Assignment) =>
    (row.schedule_date === date ? 2 : 0) +
    (row.shift_position_id === positionId ? 1 : 0);
  let nearest: Assignment | undefined;
  for (const row of roster.rows)
    if (
      row.shift_template_id === shiftId &&
      (!nearest || nearness(row) > nearness(nearest))
    )
      nearest = row;
  return nearest?.coverage_start_offset_snapshot === 1;
}

/** The single item of a list, or none when there is a choice to make. */
const only = <T,>(items: readonly T[]) =>
  items.length === 1 ? items[0] : undefined;

/** A one-off shift on one day of a draft, outside its coverage. */
export function AddShift({
  schedule,
  roster,
  initialDate,
  initialEmployeeId = "",
  busy,
  feedback,
  onReload,
  onAdd,
  onClose,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  initialDate: string;
  initialEmployeeId?: string;
  busy: boolean;
  feedback: Feedback | null;
  onReload: () => void;
  onAdd: (request: Request) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const quickErrorId = useId();
  const positions = useCommandQuery("active", () => listPositions("active"));
  const templates = useCommandQuery("active", () =>
    listShiftTemplates("active"),
  );
  // One ID per dialog: a confirmation after warnings resends the same shift.
  const [assignmentId] = useState(() => crypto.randomUUID());
  const [initial] = useState({
    date: initialDate,
    positionId: "",
    shiftId: "",
    employeeId: initialEmployeeId,
  });
  const [fields, setFields] = useState(initial);
  const { date, positionId, shiftId, employeeId } = fields;
  // The values set outside quick add. A field returns to its own when the
  // quick-add text stops naming one, as when "7" becomes "7:00".
  const [chosen, setChosen] = useState(fields);
  // What the quick-add text says about a field without settling it. The text
  // is unfinished when that can be a word half typed, as "Mar" is in "Maria".
  const [unsettled, setUnsettled] = useState({
    date: "",
    employeeId: "",
    unfinished: false,
  });
  function choose(change: Partial<typeof fields>) {
    setFields({ ...fields, ...change });
    setChosen({ ...chosen, ...change });
    setUnsettled({
      ...unsettled,
      date: "date" in change ? "" : unsettled.date,
      employeeId: "employeeId" in change ? "" : unsettled.employeeId,
    });
  }
  const [quickText, setQuickText] = useState("");
  const { requestClose, confirmation } = useDialogDraft(
    quickText.trim() !== "" ||
      date !== initial.date ||
      positionId !== initial.positionId ||
      shiftId !== initial.shiftId ||
      employeeId !== initial.employeeId,
    "the extra shift",
    onClose,
  );
  const activePositions = useMemo(
    () => (positions.data ?? []).filter(isActive),
    [positions.data],
  );
  const shifts = useMemo(
    () => (templates.data ?? []).filter(isActive),
    [templates.data],
  );
  const staff = useMemo(
    () =>
      [...roster.employeesById.values()].sort((a, b) =>
        a.display_name.localeCompare(b.display_name),
      ),
    [roster],
  );
  const dayCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of roster.rows) {
      if (row.schedule_date === date && row.assigned_employee_id) {
        counts.set(
          row.assigned_employee_id,
          (counts.get(row.assigned_employee_id) ?? 0) + 1,
        );
      }
    }
    return counts;
  }, [roster.rows, date]);

  const selectedPos = activePositions.find((p) => p.id === positionId);
  const selectedShift = shifts.find((t) => t.id === shiftId);
  const selectedStaff = staff.find((e) => e.id === employeeId);
  const error = positions.error || templates.error;
  const inRange =
    Boolean(date) && date >= schedule.start_date && date <= schedule.end_date;
  const quickError = [unsettled.employeeId, unsettled.date]
    .filter(Boolean)
    .join(" ");
  const ready =
    inRange && Boolean(selectedPos) && Boolean(selectedShift) && !quickError;

  const choosesTiming =
    selectedShift !== undefined && !isOvernightShift(selectedShift);
  // A timing picked by hand holds until the day, position or shift changes.
  const timingKey = [date, positionId, shiftId].join("/");
  const [timing, setTiming] = useState({ key: "", nextDay: false });
  const nextDay =
    choosesTiming &&
    (timing.key === timingKey
      ? timing.nextDay
      : usuallyNextDay(roster, shiftId, date, positionId));

  // Like the other record fields, the date error is read out on leaving the
  // field, not while the date is being typed.
  const [dateTouched, setDateTouched] = useState(false);
  const dateError =
    date !== "" && !inRange
      ? `Choose a date between ${displayLocalDate(schedule.start_date)} and ${displayLocalDate(schedule.end_date)}.`
      : "";
  useAnnouncement(dateTouched ? dateError : "");
  const [quickTouched, setQuickTouched] = useState(false);
  useAnnouncement(quickTouched ? quickError : "");
  const shownQuickError =
    quickTouched || !unsettled.unfinished ? quickError : "";

  function add() {
    if (!ready || busy) return;
    onAdd({
      schedule_id: schedule.id,
      expected_schedule_revision: schedule.revision,
      assignment_id: assignmentId,
      schedule_date: date,
      shift_position_id: positionId,
      shift_template_id: shiftId,
      starts_next_day: nextDay,
      employee_id: employeeId || null,
    });
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    add();
  }

  const sameDayCount = selectedStaff
    ? (dayCounts.get(selectedStaff.id) ?? 0)
    : 0;

  // #32 Natural-Language Quick-Add Shift Parser (syncs straight into form fields)
  function applyQuickText(raw: string) {
    setQuickText(raw);
    setQuickTouched(false);
    const typed = words(raw);
    const open = typed.includes("open") || typed.includes("unassigned");
    // "Jan 5" is a date before Jan is a person, but not inside a longer name.
    const longNames = [
      ...(open ? [] : fullNames(typed, staff, staffNames)),
      ...fullNames(typed, shifts, shiftNames),
      ...fullNames(typed, activePositions, positionNames),
    ].filter(({ size }) => size > 1);
    const years = [schedule.start_date, schedule.end_date].map((day) =>
      day.slice(0, 4),
    );
    let left = joinDates(
      typed,
      (i) => longNames.some(({ at, size }) => i >= at && i < at + size),
      // The 2000 in "Jan 5 2000" is the start of a shift if there is one.
      (word) =>
        years.includes(word) ||
        (/^(19|20)\d{2}$/.test(word) &&
          !shifts.some((s) => s.start_time === word)),
    );
    // Every word is read once: a match takes its words out of what is left.
    function take<T>(match: Match<T> | undefined) {
      if (match) left = match.rest;
      return match?.record;
    }

    // 1. Full names, then a word or two of a name that fits only one record.
    let people = open ? [] : namedInFull(left, staff, staffNames);
    let person = take(only(people));
    const withShift = left;
    let shift = take(only(namedInFull(left, shifts, shiftNames)));
    let position = take(
      only(namedInFull(left, activePositions, positionNames)),
    );
    // A shift such as "T3 0900–1730" also names its position.
    position ??= only(
      namedInFull(withShift, activePositions, positionNames),
    )?.record;
    if (!open && people.length === 0) {
      people = namedInPart(left, staff, staffNames);
      person = take(only(people));
    }
    position ??= take(only(namedInPart(left, activePositions, positionNames)));
    // Without a person, a word that nothing here is called may be a name typed
    // wrong or that of somebody inactive. A month in a text with a day is part
    // of its date.
    const known = new Set(
      [
        ...shifts.flatMap((s) => [s.name, s.display_label ?? ""]),
        ...activePositions.flatMap(positionNames),
      ].flatMap(words),
    );
    const hasDay = left.some((word) => dayWord.test(word));
    // "An" and "To" are small words, unless somebody here is called that.
    const staffWords = new Set(
      staff.flatMap((e) => nameWords(e, staffNames)).flat(),
    );
    const isSmall = (word: string) =>
      smallWords.has(word) &&
      (reservedWords.has(word) || meridiem.test(word) || !staffWords.has(word));
    const stranger =
      open || people.length > 0
        ? undefined
        : left.find(
            (word) =>
              /^[\p{L}\p{M}]{2,}$/u.test(word) &&
              !isSmall(word) &&
              !known.has(word) &&
              !(hasDay && MONTH_WORDS.has(word)),
          );
    // "May 5 T3" names somebody called May when it names nobody else.
    if (!open && people.length === 0 && !stranger) {
      const apart = left.flatMap((word) =>
        slashDate.test(word) ? [word] : word.split("/"),
      );
      people = namedInFull(apart, staff, staffNames);
      if (people.length === 0) people = namedInPart(apart, staff, staffNames);
      if (people.length > 0) left = apart;
      person = take(only(people));
    }
    // Of several people the text fits, the one already chosen is meant.
    person ??= people.find((m) => m.record.id === chosen.employeeId)?.record;

    // "7 pm" is one clock time, not the 7th. Joined after the names are out, so
    // "Unit 4 PM" keeps its 4, and only as typed: "Fri 7 T3 PM" is the 7th.
    left = left.map((word, i) => {
      const next = left[i + 1] ?? "";
      return clockHour.test(word) &&
        meridiem.test(next) &&
        typed.some((w, at) => w === word && typed[at + 1] === next)
        ? word + next
        : word;
    });

    // 2. A shift by start time, by time of day, or the position's usual one.
    // Only clock-like words ("7:00", "0700", "7a") are times; a bare "17"
    // is a day of the month.
    if (!shift) {
      const clocks = left
        .filter((word) => clockToken.test(word))
        .map(parseFlexibleTime);
      const starting = shifts.filter((s) => clocks.includes(s.start_time));
      const inPeriod = (starting.length > 0 ? starting : shifts).filter(
        (s) =>
          (left.includes("night") && s.is_night_shift) ||
          (left.includes("day") && s.time_of_day === "day") ||
          ((left.includes("eve") || left.includes("evening")) &&
            s.time_of_day === "evening"),
      );
      const fits = inPeriod.length > 0 ? inPeriod : starting;
      const usual =
        position && usualShift(position.id, position.name, roster, shifts);
      const usualFit = (fits.length > 0 ? fits : shifts).find(
        (s) => s.id === usual,
      );
      // Of several day shifts, "Day" can still name "Day 0645–1515".
      shift =
        usualFit ??
        only(fits) ??
        only(inPeriod.filter((s) => words(s.name).includes(s.time_of_day)));
    }

    // 3. A date: ISO, or a weekday, a day of the month, or both, and the month
    // of that day.
    const iso = /\b\d{4}-\d{2}-\d{2}\b/.exec(raw)?.[0];
    const weekdaysIn = (text: readonly string[]) => [
      ...new Set(text.flatMap((word) => weekdayWords.get(word) ?? [])),
    ];
    // A shift such as "Wednesday T2" names its day unless the text has another.
    const weekdays = weekdaysIn(left).length
      ? weekdaysIn(left)
      : weekdaysIn(withShift);
    const dates = left.filter((word) => word.includes("/")).map(dateParts);
    const days = [
      ...new Set([
        ...dates.map(({ day }) => day),
        ...left
          .filter((word) => dayWord.test(word))
          .map((word) => parseInt(word, 10)),
      ]),
    ];
    // A month apart from its day, as in "Dec Thu 17", unless it is part of a name
    // several people share.
    const looseMonths = left
      .filter(
        (word) =>
          word !== stranger && people.every(({ rest }) => rest.includes(word)),
      )
      .flatMap((word) => MONTH_WORDS.get(word) ?? []);
    const months = [
      ...new Set([...dates.map(({ month }) => month), ...looseMonths]),
    ];
    const dateYears = [...new Set(dates.flatMap(({ year }) => year || []))];
    const monthOnly = looseMonths.length > 0 && days.length === 0;
    const oneDate =
      !monthOnly &&
      [weekdays, days, months, dateYears].every((parts) => parts.length <= 1);
    const named = iso
      ? parseLocalDate(iso).ok && iso
      : oneDate &&
        firstDate(schedule, weekdays[0], days[0], months[0], dateYears[0]);
    // A person or date the text leaves open stays empty. Going back to the
    // chosen one would add the shift for somebody else or on another day.
    const unclearPerson = Boolean(stranger) || (!person && people.length > 1);
    const unclearDate =
      !named && Boolean(iso || weekdays.length || days.length || monthOnly);

    setFields({
      date: named || (unclearDate ? "" : chosen.date),
      positionId: position?.id ?? chosen.positionId,
      shiftId: shift?.id ?? chosen.shiftId,
      employeeId:
        open || unclearPerson ? "" : (person?.id ?? chosen.employeeId),
    });
    setUnsettled({
      date: unclearDate
        ? "No single day of this schedule fits that date. Check it, or choose the date below."
        : "",
      employeeId: stranger
        ? `“${capitalize(stranger)}” is not clear. Type the full name of an active employee, or “open”, or choose the employee below.`
        : unclearPerson
          ? `${people.length} people fit that name. Type more of it, or choose the employee below.`
          : "",
      unfinished: Boolean(stranger) || MONTH_WORDS.has(typed.at(-1) ?? ""),
    });
  }

  return (
    <ModalDialog
      className="dialog add-shift-dialog"
      aria-labelledby={titleId}
      busy={busy}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      <div className="add-shift-head">
        <h2 id={titleId} tabIndex={-1}>
          Add extra shift
        </h2>
        <span className="fine-print">
          {displayLocalDate(schedule.start_date)} –{" "}
          {displayLocalDate(schedule.end_date)}
        </span>
      </div>
      <p className="field-help">
        Adds a one-off shift on a single day of this draft (for example a
        Project day or second shift of a double) without changing your weekly
        needs.
      </p>

      {/* #32 Single-Line Natural-Language Quick-Add Bar */}
      <div className="nlp-quick-box">
        <label htmlFor="nlp-quick-add">
          Quick add (type staff, position, day and shift, then press Enter)
        </label>
        <input
          id="nlp-quick-add"
          type="text"
          className="nlp-quick-input"
          placeholder="e.g. Maria T3 Thu 17 Day  or  Open Buyer Fri 18"
          value={quickText}
          disabled={!positions.data || !templates.data}
          // Unlike disabling it, this keeps focus here if the add is refused.
          readOnly={busy}
          aria-invalid={shownQuickError ? true : undefined}
          aria-describedby={shownQuickError ? quickErrorId : undefined}
          onChange={(e) => applyQuickText(e.target.value)}
          onBlur={() => setQuickTouched(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              setQuickTouched(true);
              add();
            }
          }}
        />
        {shownQuickError && (
          <span id={quickErrorId} className="field-error">
            {shownQuickError}
          </span>
        )}
      </div>

      {/* Live magnet preview */}
      <div
        className="add-shift-preview"
        style={
          selectedShift
            ? colorStyle("--swatch", selectedShift.color_hex)
            : undefined
        }
      >
        <div className="add-shift-preview-main">
          <strong>
            {selectedStaff
              ? selectedStaff.display_name
              : unsettled.employeeId
                ? "Choose an employee"
                : "Open shift"}
            {selectedPos
              ? ` · ${selectedPos.display_label ?? selectedPos.name}`
              : ""}
          </strong>
          <span className="fine-print">
            {inRange ? displayLocalDate(date) : "Pick a date in range"}
            {inRange && nextDay
              ? `, starts ${displayLocalDate(moveDate(date, 1))}`
              : ""}
            {selectedShift
              ? ` · ${shiftLabel(selectedShift)}`
              : " · Choose a position and shift"}
          </span>
        </div>
        {selectedStaff
          ? inRange && (
              <span className={sameDayCount > 0 ? "tag tag-warn" : "tag"}>
                {sameDayCount > 0
                  ? `Already working ${sameDayCount} shift${sameDayCount === 1 ? "" : "s"}`
                  : "No other shift this day"}
              </span>
            )
          : !unsettled.employeeId && <span className="tag">Unassigned</span>}
      </div>

      {error ? (
        <LoadError
          message={error}
          onRetry={() => {
            positions.reload();
            templates.reload();
          }}
        />
      ) : (
        <form id="add-shift-form" onSubmit={submit}>
          <fieldset disabled={busy} className="emp-plain-fieldset">
            <div className="fields add-shift-fields">
              <label>
                Date
                <input
                  type="date"
                  required
                  min={schedule.start_date}
                  max={schedule.end_date}
                  aria-invalid={date !== "" && !inRange ? true : undefined}
                  value={date}
                  onChange={(e) => choose({ date: e.target.value })}
                  onBlur={() => setDateTouched(true)}
                />
                {dateError && <span className="field-error">{dateError}</span>}
              </label>
              <label>
                Position
                <select
                  required
                  value={positionId}
                  onChange={(e) => {
                    const position = activePositions.find(
                      (p) => p.id === e.target.value,
                    );
                    const usual =
                      position &&
                      usualShift(position.id, position.name, roster, shifts);
                    choose({
                      positionId: e.target.value,
                      ...(usual && { shiftId: usual }),
                    });
                  }}
                >
                  <option value="" disabled>
                    {positions.data ? "Choose a position" : "Loading…"}
                  </option>
                  {activePositions.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Shift
                <select
                  required
                  value={shiftId}
                  onChange={(e) => choose({ shiftId: e.target.value })}
                >
                  <option value="" disabled>
                    {templates.data ? "Choose a shift" : "Loading…"}
                  </option>
                  {shifts.map((t) => (
                    <option value={t.id} key={t.id}>
                      {shiftLabel(t)}
                    </option>
                  ))}
                </select>
              </label>
              {choosesTiming && (
                <label>
                  Timing
                  <select
                    value={nextDay ? timings[2].value : timings[0].value}
                    onChange={(e) =>
                      setTiming({
                        key: timingKey,
                        nextDay: e.target.value === timings[2].value,
                      })
                    }
                  >
                    {[timings[0], timings[2]].map((t) => (
                      <option value={t.value} key={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Employee
                <select
                  value={employeeId}
                  onChange={(e) => choose({ employeeId: e.target.value })}
                >
                  <option value="">Leave open</option>
                  {staff.map((e) => {
                    const working = dayCounts.get(e.id) ?? 0;
                    return (
                      <option value={e.id} key={e.id}>
                        {e.display_name}
                        {working > 0
                          ? ` (working ${working} shift${working === 1 ? "" : "s"} this day)`
                          : ""}
                      </option>
                    );
                  })}
                </select>
              </label>
            </div>
          </fieldset>
        </form>
      )}

      <div className="notice notice-warn add-shift-undo-note">
        <p>Adding an extra shift clears the current board undo history.</p>
      </div>

      {feedback?.failed && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={onReload}
          reloadLabel="Reload schedule"
        />
      )}

      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={requestClose}
        >
          Cancel
        </button>
        <button
          type="submit"
          form="add-shift-form"
          className="btn btn-primary"
          disabled={!ready}
          aria-disabled={busy || undefined}
        >
          {busy ? "Adding…" : "Add shift"}
        </button>
      </div>
    </ModalDialog>
  );
}
