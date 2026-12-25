import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { PeriodSwitch } from "../components/PeriodSwitch";
import {
  WeekTiles,
  type WeekTick,
  type WeekTile,
} from "../components/WeekTiles";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { firstShiftHref, shiftsSentence } from "../inbox/requestText";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { affectedShifts, useRequestChecks } from "../inbox/useRequestChecks";
import {
  useRequestDecisions,
  type RequestRow,
} from "../inbox/useRequestDecisions";
import { daysBetween, rangeText } from "../inbox/words";
import { useAnnouncement } from "../lib/announce";
import { EMPTY_ATTENTION } from "../lib/attentionSignals";
import {
  archiveEntry,
  entryData,
  saveEntry,
  updatePto,
  type Entry,
  type PtoEntry,
} from "../lib/availabilityPto";
import { useRecordMutation } from "../hooks/useRecordMutation";
import type { Employee } from "../lib/employees";
import { moveDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { isActive } from "../lib/records";
import { scrollIntoViewGently } from "../lib/reveal";
import type { Assignment, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { Popover } from "../Popover";
import { LoadError, RecordFeedback } from "../RecordControls";
import { AddChooser } from "./AddChooser";
import { AnswerBar } from "./AnswerBar";
import { EntryEditor } from "./EntryEditor";
import { draftOf, entryKinds, type EntryKind } from "./entryKinds";
import {
  approvedWindows,
  lastTouchedDate,
  overlappingCoworkers,
} from "./intervalPreview";
import { RequestList, type Answer } from "./RequestList";
import {
  awayWindows,
  requestDates,
  requestEffect,
  type Surroundings,
} from "./requestEffect";
import {
  barsByPerson,
  nightStaffAway,
  nightStaffWindows,
  peopleByDay,
  withAnswers,
  type NightHours,
} from "./timeOffBars";
import {
  TimeOffCalendar,
  type CalendarDay,
  type CalendarTarget,
} from "./TimeOffCalendar";
import {
  daysFrom,
  scheduleByDate,
  weekText,
  type Home,
  type WeekWindow,
} from "./timeOffWeeks";
import { useEntryEditor } from "./useEntryEditor";
import {
  requestSpan,
  useEntriesBetween,
  useRequests,
  useShifts,
} from "./useTimeOffData";

/** The usual night, until a loaded schedule says otherwise. */
const NIGHT_HOURS: NightHours = { start_time: "2200", end_time: "0600" };

const touches = (entry: Entry, from: string, to: string) =>
  entry.start_date <= to && lastTouchedDate(entry) >= from;

/** The shifts of the schedule that owns each date, by date and by person. */
function indexShifts(
  loaded: ReadonlyMap<string, readonly Assignment[]> | null,
  owners: ReadonlyMap<string, Schedule>,
) {
  const byDate = new Map<string, Assignment[]>();
  const byPerson = new Map<string, Map<string, Assignment[]>>();
  let nightHours: NightHours | null = null;
  for (const [plan, shifts] of loaded ?? [])
    for (const shift of shifts) {
      const { schedule_date: date, assigned_employee_id: person } = shift;
      if (owners.get(date)?.id !== plan) continue;
      byDate.set(date, [...(byDate.get(date) ?? []), shift]);
      if (shift.shift_night_snapshot)
        nightHours ??= {
          start_time: shift.shift_start_snapshot,
          end_time: shift.shift_end_snapshot,
        };
      if (!person || shift.open_shift) continue;
      const own = byPerson.get(person) ?? new Map<string, Assignment[]>();
      own.set(date, [...(own.get(date) ?? []), shift]);
      byPerson.set(person, own);
    }
  return { byDate, byPerson, nightHours: nightHours ?? NIGHT_HOURS };
}

/** The calendar with everyone's time off, and the requests beside it. */
export function TimeOffView({
  today,
  home,
  schedules,
  schedulesKnown,
  view,
  staff,
  visible,
  highlightedId,
  link,
  search,
  onSearch,
  onWeeks,
  onWeek,
  onPage,
  onShow,
  onShowAll,
}: {
  today: string;
  home: Home;
  schedules: readonly Schedule[];
  /** False when they could not be read. */
  schedulesKnown: boolean;
  view: WeekWindow;
  /** Everyone on file. The totals count the active ones. */
  staff: readonly Employee[];
  /** The rows of the calendar. */
  visible: readonly Employee[];
  highlightedId: string | null;
  /** The day an address points at. Each one is followed once. */
  link: CalendarTarget | null;
  search: string;
  onSearch: (value: string) => void;
  onWeeks: (weeks: PeriodWeeks) => void;
  onWeek: (date: string) => void;
  /** Earlier or later weeks than the tiles show. */
  onPage: (direction: -1 | 1) => void;
  /** Makes sure a person has a row, and goes to a date unless it is null. */
  onShow: (employeeId: string, date: string | null) => void;
  /** Clears the search and filter. */
  onShowAll: () => void;
}) {
  const table = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const focusAfter = useFocusAfterRender();

  const requests = useRequests(staff);
  const { pending } = requests;
  const summary = useMemo(
    () => ({ ...EMPTY_ATTENTION, pendingPto: pending }),
    [pending],
  );
  const decisions = useRequestDecisions(pending);
  const { rows, busy } = decisions;
  const { checkFor } = useRequestChecks(summary, rows);
  const answers = useMemo(() => rows.map((row) => row.entry), [rows]);

  // The tiles always include the days below them.
  const strip = useMemo(
    () => daysFrom(view.tilesStart, view.tiles * 7),
    [view.tilesStart, view.tiles],
  );
  const stripDates = useMemo(() => strip.map((day) => day.date), [strip]);
  const lastDate = stripDates.at(-1) ?? "";
  const saved = useEntriesBetween(
    stripDates[0] ?? "",
    // The last night ends the morning after.
    moveDate(lastDate, 1) || lastDate,
    true,
  );
  const entries = useMemo<readonly Entry[] | null>(
    () =>
      saved.data && [
        ...saved.data.availability,
        ...withAnswers(saved.data.pto, answers),
      ],
    [saved.data, answers],
  );
  const span = requestSpan(answers);
  const around = useEntriesBetween(span.from, span.to, false);
  const nearby = useMemo<readonly Entry[] | null>(
    () =>
      around.data &&
      [
        ...around.data.availability,
        ...withAnswers(around.data.pto, answers),
      ].sort((a, b) => a.start_date.localeCompare(b.start_date)),
    [around.data, answers],
  );

  const owners = useMemo(
    () =>
      scheduleByDate(
        [...new Set([...stripDates, ...answers.flatMap(requestDates)])],
        schedules,
        home.schedule,
      ),
    [stripDates, answers, schedules, home.schedule],
  );
  const loadedShifts = useShifts([...new Set(owners.values())]);
  const { byDate, byPerson, nightHours } = useMemo(
    () => indexShifts(loadedShifts.data, owners),
    [loadedShifts.data, owners],
  );
  const shiftsOn = useCallback<Surroundings["shiftsOn"]>(
    (date) => {
      const plan = owners.get(date);
      if (!plan) return schedulesKnown ? "none" : null;
      return loadedShifts.data?.has(plan.id) ? (byDate.get(date) ?? []) : null;
    },
    [owners, schedulesKnown, loadedShifts.data, byDate],
  );

  const names = useMemo(
    () => new Map(staff.filter(isActive).map((e) => [e.id, e.display_name])),
    [staff],
  );
  const nightStaff = useMemo(
    () =>
      new Set(
        staff
          .filter((e) => isActive(e) && e.can_work_night_shift)
          .map((e) => e.id),
      ),
    [staff],
  );

  const first = Math.max(0, daysBetween(view.tilesStart, view.start));
  const last = first + view.weeks * 7;
  const days = useMemo(
    () =>
      strip.slice(first, last).map((day, i, shown): CalendarDay => {
        const plan = owners.get(day.date)?.id;
        const before = shown[i - 1];
        return {
          ...day,
          className: [
            day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
            i > 0 && i % 7 === 0 ? "is-week" : "",
            before && owners.get(before.date)?.id !== plan ? "is-cut" : "",
            day.date === today ? "is-today" : "",
          ]
            .filter(Boolean)
            .join(" "),
        };
      }),
    [strip, first, last, owners, today],
  );
  const bars = useMemo(
    () =>
      entries &&
      barsByPerson(
        entries,
        days.map((day) => day.date),
      ),
    [entries, days],
  );
  const stripPeople = useMemo(
    () => entries && peopleByDay(entries, stripDates, (id) => names.has(id)),
    [entries, stripDates, names],
  );
  const people = useMemo(
    () => stripPeople && stripPeople.slice(first, last),
    [stripPeople, first, last],
  );
  const night = useMemo(
    () =>
      entries && nightStaff.size > 0
        ? {
            total: nightStaff.size,
            away: nightStaffAway(
              nightStaffWindows(entries, nightStaff),
              days.map((day) => day.date),
              nightHours,
            ),
          }
        : null,
    [entries, days, nightStaff, nightHours],
  );

  const weeksNotice = entries
    ? ""
    : saved.error
      ? "Time off for these dates couldn't be loaded."
      : "Loading time off…";
  useAnnouncement(weeksNotice);
  const tiles = useMemo(
    () =>
      Array.from({ length: view.tiles }, (_, week): WeekTile => {
        const from = week * 7;
        const start = stripDates[from] ?? "";
        const end = stripDates[from + 6] ?? start;
        const title = weekText(start, end);
        const { schedule } = home;
        const outside =
          schedule !== null &&
          (end < schedule.start_date || start > schedule.end_date);
        const own = stripPeople?.slice(from, from + 7);
        if (!own)
          return {
            key: start,
            title,
            sub: saved.error ? "Not loaded" : "Checking…",
            outside,
          };
        const away = new Set(own.flatMap((day) => [...day.off, ...day.away]))
          .size;
        const waiting = rows.filter(
          (row) => row.status === "requested" && touches(row.entry, start, end),
        ).length;
        const awayText = away
          ? `${plural(away, "person", "people")} away`
          : "nobody away";
        const mark = (on: boolean, tick: WeekTick) => (on ? tick : "off");
        return {
          key: start,
          title,
          sub: waiting
            ? `${waiting} waiting`
            : away
              ? `${away} away`
              : "Nobody away",
          alert: waiting > 0,
          outside,
          label: `${title}: ${waiting ? `${waiting} waiting for an answer, ` : ""}${awayText}`,
          ticks: [
            own.map((day) => mark(day.off.length + day.away.length > 0, "on")),
            own.map((day) => mark(day.asked.length > 0, "alert")),
          ],
        };
      }),
    [view.tiles, stripDates, home, stripPeople, saved.error, rows],
  );

  // Built once for all requests. Doing it again for each one is slow when there
  // are many.
  const windows = useMemo(
    () => nearby && awayWindows(nearby, names, nightStaff),
    [nearby, names, nightStaff],
  );
  const asked = useMemo(
    () =>
      approvedWindows(
        rows.flatMap((row) => (row.status === "requested" ? [row.entry] : [])),
        (id) => names.has(id),
      ),
    [rows, names],
  );
  // A failed read counts as done: the sentence then says what is missing.
  const surroundings = useMemo<Surroundings | null>(
    () =>
      windows || around.error
        ? { windows, asked, names, nightStaff, nightHours, shiftsOn }
        : null,
    [windows, asked, around.error, names, nightStaff, nightHours, shiftsOn],
  );
  const effects = useMemo(
    () =>
      new Map(
        rows.map((row) => {
          const { entry, status } = row;
          const check = checkFor(entry);
          if (status === "requested")
            return [
              entry.id,
              {
                text: surroundings
                  ? requestEffect(entry, check, surroundings)
                  : "Checking the schedule…",
                href: null,
              },
            ];
          if (status === "denied") return [entry.id, { text: "", href: null }];
          if (!check || check === "skipped")
            return [entry.id, { text: "Checking the schedule…", href: null }];
          const { shifts } = check;
          return [
            entry.id,
            {
              text:
                shifts?.length === 0 ? "" : shiftsSentence(entry, shifts, true),
              href: firstShiftHref(shifts ?? []),
            },
          ];
        }),
      ),
    [rows, checkFor, surroundings],
  );
  const planHref = (row: RequestRow) => effects.get(row.entry.id)?.href ?? null;
  // Read actual intervals across every non-archived plan, including carry-in
  // from the previous night. One impact read per person covers the strip.
  const candidates = useMemo(() => {
    const people = new Map<string, PtoEntry>();
    if (!windows) return people;
    for (const { entry, status } of rows) {
      if (status !== "requested") continue;
      const check = checkFor(entry);
      if (!check || check === "skipped" || !check.shifts) continue;
      if (check.shifts.length || overlappingCoworkers(entry, windows.off))
        people.set(entry.employee_id, entry);
    }
    return people;
  }, [rows, windows, checkFor]);
  const firstDate = stripDates[0] ?? "";
  const impact = useAsyncQuery(
    firstDate && candidates.size && schedulesKnown
      ? JSON.stringify([
          firstDate,
          lastDate,
          [...candidates.keys()],
          schedules.map((p) => [p.id, p.revision]),
        ])
      : null,
    async () =>
      new Map(
        await Promise.all(
          [...candidates].map(
            async ([id, entry]) =>
              [
                id,
                await affectedShifts({
                  ...entry,
                  start_date: firstDate,
                  end_date: moveDate(lastDate, 1) || lastDate,
                  is_full_day: true,
                  start_time: null,
                  end_time: null,
                }),
              ] as const,
          ),
        ),
      ),
  );
  const shiftsInStrip = impact.currentData;
  const openWindows = useMemo(() => {
    const map = new Map<
      string,
      { start: string; end: string; label: string }
    >();
    if (!stripPeople || !shiftsInStrip || !saved.currentData) return map;
    for (const row of rows) {
      if (row.status !== "requested") continue;
      const { entry } = row;
      const check = checkFor(entry);
      const hasShiftConflict =
        check && check !== "skipped" && (check.shifts?.length ?? 0) > 0;
      const coworkerOverlap = windows
        ? overlappingCoworkers(entry, windows.off)
        : 0;
      if (!hasShiftConflict && coworkerOverlap === 0) continue;
      const len = daysBetween(entry.start_date, entry.end_date) + 1;
      const shifts = shiftsInStrip.get(entry.employee_id);
      if (!shifts || len < 1 || len > stripDates.length) continue;
      const from = entry.start_time ?? "0000";
      const to = entry.end_time ?? "0000";
      const clock = (date: string, time: string) =>
        `${date}T${time.slice(0, 2)}:${time.slice(2)}:00`;
      const occupied = stripDates.map((d) => {
        const start = clock(d, from);
        const end = clock(to <= from ? moveDate(d, 1) : d, to);
        return (
          end <= start ||
          shifts.some(
            (shift) =>
              shift.actual_start_datetime < end &&
              shift.actual_end_datetime > start,
          )
        );
      });
      let best: {
        start: string;
        end: string;
        dist: number;
        away: number;
      } | null = null;
      for (let i = 0; i + len <= stripDates.length; i++) {
        const start = stripDates[i]!;
        const end = stripDates[i + len - 1]!;
        if (start === entry.start_date && end === entry.end_date) continue;
        if (start < today) continue;
        let empBusy = false;
        let maxAway = 0;
        for (let k = i; k < i + len; k++) {
          if (occupied[k]) {
            empBusy = true;
            break;
          }
          const p = stripPeople[k];
          if (p) {
            const away =
              p.off.filter((id) => id !== entry.employee_id).length +
              p.away.filter((id) => id !== entry.employee_id).length;
            if (away > maxAway) maxAway = away;
          }
        }
        if (empBusy) continue;
        const dist = Math.abs(daysBetween(entry.start_date, start));
        if (
          !best ||
          maxAway < best.away ||
          (maxAway === best.away && dist < best.dist)
        ) {
          best = { start, end, dist, away: maxAway };
        }
      }
      if (best && (best.away === 0 || best.away < coworkerOverlap)) {
        map.set(entry.id, {
          start: best.start,
          end: best.end,
          label: `${rangeText(best.start, best.end)}${best.away === 0 ? " · 0 off" : ` · ${best.away} off`}`,
        });
      }
    }
    return map;
  }, [
    rows,
    stripDates,
    stripPeople,
    checkFor,
    windows,
    shiftsInStrip,
    saved.currentData,
    today,
  ]);
  /** Nothing to move, nobody off, and not at the same time as another one. */
  const clear = useMemo(() => {
    if (!windows) return [];
    const free = rows.filter((row) => {
      if (row.status !== "requested") return false;
      const check = checkFor(row.entry);
      return (
        check &&
        check !== "skipped" &&
        check.shifts?.length === 0 &&
        overlappingCoworkers(row.entry, windows.off) === 0
      );
    });
    const together = approvedWindows(
      free.map((row) => row.entry),
      () => true,
    );
    return free.filter(
      (row) => overlappingCoworkers(row.entry, together) === 0,
    );
  }, [rows, checkFor, windows]);

  /* ---------- Showing a request in the calendar ---------- */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{
    entryId: string | null;
    employeeId: string;
  } | null>(null);
  const [followed, setFollowed] = useState<CalendarTarget | null>(null);
  if (link && link !== followed && requests.data) {
    setFollowed(link);
    const own = rows.filter((row) => row.entry.employee_id === link.employeeId);
    const request =
      own.find((row) => row.entry.start_date === link.date) ??
      own.find((row) => touches(row.entry, link.date, link.date));
    setSelectedId(request?.entry.id ?? null);
    setReveal({
      entryId: request?.entry.id ?? null,
      employeeId: link.employeeId,
    });
  }
  const revealed = useRef<typeof reveal>(null);
  const ready = entries !== null;
  useEffect(() => {
    if (!reveal || !ready || revealed.current === reveal) return;
    revealed.current = reveal;
    const find = (name: string, id: string) =>
      table.current?.querySelector<HTMLElement>(
        `[${name}="${CSS.escape(id)}"]`,
      );
    scrollIntoViewGently(
      (reveal.entryId && find("data-entry", reveal.entryId)) ||
        find("data-person", reveal.employeeId),
    );
  }, [reveal, ready]);
  useEffect(() => {
    if (highlightedId)
      scrollIntoViewGently(
        table.current?.querySelector<HTMLElement>(
          `[data-person="${CSS.escape(highlightedId)}"]`,
        ),
      );
  }, [highlightedId]);
  function show(row: RequestRow) {
    const { entry } = row;
    const inWeeks = touches(
      entry,
      days[0]?.date ?? "",
      days.at(-1)?.date ?? "",
    );
    // Other weeks or a search can hide a selected request. Then show it again.
    if (
      entry.id === selectedId &&
      inWeeks &&
      visible.some((e) => e.id === entry.employee_id)
    ) {
      setSelectedId(null);
      return;
    }
    onShow(entry.employee_id, inWeeks ? null : entry.start_date);
    setSelectedId(entry.id);
    setReveal({ entryId: entry.id, employeeId: entry.employee_id });
  }

  /* ---------- Answers ---------- */
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const reloadEntries = () => {
    requests.reload();
    saved.reload();
    around.reload();
  };
  const inCard = (id: string, part: string) =>
    list.current?.querySelector<HTMLElement>(
      `[data-request="${CSS.escape(id)}"] ${part}`,
    );
  function decide(row: RequestRow, status: Answer) {
    decisions.change(row, status, () => {
      setAnswered([row.entry.id]);
      reloadEntries();
      // Approve and Deny make way for Undo.
      focusAfter(
        () => inCard(row.entry.id, "[data-undo]") ?? listTitle.current,
        true,
      );
    });
  }
  function undo(row: RequestRow) {
    decisions.change(row, "requested", () => {
      setAnswered([]);
      reloadEntries();
      focusAfter(
        () => inCard(row.entry.id, "[data-approve]") ?? listTitle.current,
        true,
      );
    });
  }
  /** One after the other, so each keeps its own Undo. A failure stops it. */
  function approveAll([row, ...rest]: readonly RequestRow[], done: string[]) {
    if (!row) return;
    decisions.change(row, "approved", () => {
      const ids = [...done, row.entry.id];
      setAnswered(ids);
      // The button goes away as soon as fewer than two are left.
      focusAfter(() => listTitle.current, true);
      if (rest.length) queueMicrotask(() => approveAll(rest, ids));
      else reloadEntries();
    });
  }
  const justAnswered = rows.filter(
    (row) => row.status !== "requested" && answered.includes(row.entry.id),
  );
  const single = justAnswered.length === 1 ? justAnswered[0] : undefined;
  const closeAnswer = useCallback(
    (byHand: boolean) => {
      setAnswered([]);
      if (byHand) focusAfter(() => listTitle.current, true);
    },
    [focusAfter],
  );

  /* ---------- Quick-save and request window moves ---------- */
  const quickAction = useRecordMutation();
  const [quickUndo, setQuickUndo] = useState<
    | { kind: "created"; entry: Entry; label: string; employeeName: string }
    | {
        kind: "moved";
        entry: PtoEntry;
        prevStart: string;
        prevEnd: string;
        employeeName: string;
      }
    | null
  >(null);

  function quickSaveEntry(
    kind: EntryKind,
    employeeId: string,
    from: string,
    to: string,
  ) {
    const empName =
      staff.find((e) => e.id === employeeId)?.display_name ?? "Employee";
    const payload = draftOf(kind, employeeId, from, to);
    void quickAction.run(() => saveEntry(null, payload), {
      success: "",
      onSuccess: (created) => {
        setAnswered([]);
        setQuickUndo({
          kind: "created",
          entry: created,
          label: kind.label,
          employeeName: empName,
        });
        reloadEntries();
      },
    });
  }

  function moveRequestWindow(row: RequestRow, start: string, end: string) {
    const prevStart = row.entry.start_date;
    const prevEnd = row.entry.end_date;
    void quickAction.run(
      async () => {
        const moved = { ...row.entry, start_date: start, end_date: end };
        if ((await affectedShifts(moved)).length) {
          impact.reload();
          throw new Error(
            "The schedule changed. Choose another time off window.",
          );
        }
        return updatePto(row.entry, {
          ...entryData(moved),
          status: moved.status,
        });
      },
      {
        success: "",
        onSuccess: (updated) => {
          setAnswered([]);
          setQuickUndo({
            kind: "moved",
            entry: updated,
            prevStart,
            prevEnd,
            employeeName: row.employeeName,
          });
          onShow(row.entry.employee_id, start);
          setSelectedId(updated.id);
          reloadEntries();
        },
      },
    );
  }

  function undoQuickAction() {
    if (!quickUndo || quickAction.busy) return;
    if (quickUndo.kind === "created") {
      const target = quickUndo.entry;
      void quickAction.run(() => archiveEntry(target), {
        success: "",
        onSuccess: () => {
          setQuickUndo(null);
          reloadEntries();
        },
      });
    } else {
      const { entry, prevStart, prevEnd } = quickUndo;
      void quickAction.run(
        () =>
          updatePto(entry, {
            ...entryData(entry),
            status: entry.status,
            start_date: prevStart,
            end_date: prevEnd,
          }),
        {
          success: "",
          onSuccess: () => {
            setQuickUndo(null);
            reloadEntries();
          },
        },
      );
    }
  }

  /* ---------- Adding and editing ---------- */
  const opened = useRef<string | null>(null);
  const editor = useEntryEditor(() => {
    // Forget an answer given here once its entry is saved from the editor.
    const row = rows.find(({ entry }) => entry.id === opened.current);
    if (row && !pending.some(({ entry }) => entry === row.entry))
      decisions.forget(row.entry.id);
    reloadEntries();
  });
  const { draft, open } = editor;
  const [chooser, setChooser] = useState<{
    employeeId: string;
    from: string;
    to: string;
    at: { x: number; y: number };
    /** A shortcut or link can leave for another page or address. */
    place: string;
  } | null>(null);
  const { key: place, search: address } = useLocation();
  if (chooser && chooser.place !== place) setChooser(null);
  const adding = useMemo(
    () =>
      chooser && {
        employeeId: chooser.employeeId,
        anchorDate: chooser.from,
        hoverDate: chooser.to,
      },
    [chooser],
  );
  // A dialog opened over the editor, such as the Inbox, can link to this same
  // page. The editor was for the view before the link, so it closes, unless a
  // save still has to show its result there. The form has already asked about
  // unsaved edits.
  const [lastAddress, setLastAddress] = useState(address);
  if (address !== lastAddress) {
    setLastAddress(address);
    if (!editor.busy) {
      if (draft) editor.close();
      editor.setConfirmation(null);
    }
  }
  /** The cell, bar or button to return to. */
  const origin = useRef<HTMLElement | null>(null);
  const rememberOrigin = useCallback(() => {
    origin.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
  }, []);
  const seenLink = useRef<CalendarTarget | null>(null);
  const linkedToDay = useRef(false);
  useEffect(() => {
    if (link !== seenLink.current) {
      seenLink.current = link;
      linkedToDay.current = link !== null;
    }
    if (draft || chooser || editor.busy || saved.loading) return;
    const from = origin.current;
    const linked = linkedToDay.current;
    origin.current = null;
    linkedToDay.current = false;
    if (!from && !linked) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== from) return;
    if (from?.isConnected) {
      from.focus();
      return;
    }
    // A saved entry can move to another cell or leave the page, and a link can
    // replace the focused cell or the list. The grid's tab stop is then the
    // same day, or the linked one.
    const cell = table.current?.querySelector<HTMLElement>(
      "tbody [tabindex='0']",
    );
    (cell ?? listTitle.current)?.focus({ preventScroll: true });
    cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  const add = useCallback(
    (
      employeeId: string,
      from: string,
      to: string,
      at: { x: number; y: number },
    ) => {
      rememberOrigin();
      setChooser({ employeeId, from, to, at, place });
    },
    [rememberOrigin, place],
  );
  const openEntry = useCallback(
    (entry: Entry) => {
      // An answer that is being saved changes the entry's revision.
      if (busy) return;
      rememberOrigin();
      opened.current = entry.id;
      open(entry, entryData(entry));
    },
    [busy, rememberOrigin, open],
  );
  function openNew(
    kind: EntryKind,
    employeeId: string,
    from: string,
    to: string,
  ) {
    opened.current = null;
    open(null, draftOf(kind, employeeId, from, to));
  }
  const newDate =
    days.find((day) => day.date === today)?.date ?? days[0]?.date ?? today;
  const onlyPerson = visible.length === 1 ? (visible[0]?.id ?? "") : "";

  const waiting = rows.filter((row) => row.status === "requested").length;
  const collapseRail =
    rows.length === 0 &&
    requests.data !== null &&
    !requests.error &&
    !decisions.feedback;
  return (
    <>
      <div className="week-bar off-weeks">
        <button
          type="button"
          className="btn off-turn"
          aria-label="Earlier weeks"
          title="Earlier weeks"
          onClick={() => onPage(-1)}
        >
          ‹
        </button>
        <WeekTiles
          tiles={tiles}
          shown={(key) =>
            key >= view.start && key < moveDate(view.start, view.weeks * 7)
          }
          onSelect={onWeek}
        />
        <button
          type="button"
          className="btn off-turn"
          aria-label="Later weeks"
          title="Later weeks"
          onClick={() => onPage(1)}
        >
          ›
        </button>
        <PeriodSwitch value={view.weeks} onChange={onWeeks} />
        {staff.length > 0 && (
          <Popover
            label="+ Add time off"
            className="btn btn-primary btn-sm off-add-top"
            align="right"
            panelLabel="What to add"
          >
            {entryKinds.map((kind) => (
              <button
                key={kind.label}
                type="button"
                className="menu-item"
                onClick={() =>
                  openNew(kind, highlightedId ?? onlyPerson, newDate, newDate)
                }
              >
                <span
                  className={`off-swatch is-${kind.looks}`}
                  aria-hidden="true"
                />
                <span className="menu-item-label">{kind.label}</span>
              </button>
            ))}
          </Popover>
        )}
        {collapseRail && (
          <span className="tag tag-ok" role="status">
            0 pending requests
          </span>
        )}
        {waiting > 0 && (
          <button
            type="button"
            className="btn off-jump"
            onClick={() => {
              listTitle.current?.focus({ preventScroll: true });
              listTitle.current?.scrollIntoView({ block: "start" });
            }}
          >
            {waiting} waiting for an answer ↓
          </button>
        )}
      </div>
      {!draft && (
        <RecordFeedback
          feedback={editor.feedback ?? quickAction.feedback}
          busy={editor.busy || quickAction.busy}
          onReload={reloadEntries}
          reloadLabel="Reload"
        />
      )}
      {saved.error && (
        <LoadError message={saved.error} onRetry={saved.reload} />
      )}
      {impact.error && (
        <LoadError
          message="Couldn’t check alternative dates for time off."
          onRetry={impact.reload}
        />
      )}
      {loadedShifts.error && (
        <LoadError
          message="The shifts behind the calendar couldn't be loaded. Time off is still shown."
          onRetry={loadedShifts.reload}
        />
      )}
      <div className={`off-columns${collapseRail ? " is-rail-collapsed" : ""}`}>
        <TimeOffCalendar
          tableRef={table}
          staff={visible}
          names={names}
          days={days}
          bars={bars}
          people={people}
          activeStaffCount={names.size}
          night={night}
          shifts={byPerson}
          selectedId={selectedId}
          highlightedId={highlightedId}
          target={link}
          adding={adding}
          search={search}
          onSearch={onSearch}
          notice={weeksNotice}
          onAdd={add}
          onOpen={openEntry}
          onShowAll={onShowAll}
        />
        {!collapseRail && (
          <RequestList
            listRef={list}
            titleRef={listTitle}
            rows={rows}
            loaded={requests.data !== null}
            error={requests.error}
            onRetry={requests.reload}
            busy={busy || quickAction.busy}
            feedback={decisions.feedback}
            onReload={() => {
              decisions.forget();
              reloadEntries();
              listTitle.current?.focus();
            }}
            effectOf={(row) => effects.get(row.entry.id)?.text ?? ""}
            suggestionOf={(row) => openWindows.get(row.entry.id) ?? null}
            onJumpWindow={(row, start) => {
              onShow(row.entry.employee_id, start);
              setSelectedId(row.entry.id);
            }}
            onMoveWindow={moveRequestWindow}
            scheduleHrefOf={planHref}
            selectedId={selectedId}
            onSelect={show}
            onDecide={decide}
            onUndo={undo}
            onOpen={(row) => openEntry(row.entry)}
            clear={clear.length}
            onApproveClear={() => approveAll(clear, [])}
            addButton={null}
          />
        )}
      </div>
      {justAnswered.length > 0 && (
        <AnswerBar
          key={answered.join()}
          busy={busy}
          onUndo={single ? () => undo(single) : null}
          onClose={closeAnswer}
        >
          {single ? (
            <>
              {single.status === "approved" ? "Approved" : "Denied"}{" "}
              {single.employeeName},{" "}
              {rangeText(single.entry.start_date, single.entry.end_date)}.{" "}
              {effects.get(single.entry.id)?.text}{" "}
              {planHref(single) && (
                <Link to={planHref(single)!}>Open the schedule</Link>
              )}
            </>
          ) : (
            `Approved ${justAnswered.length} requests. Each card has its own Undo.`
          )}
        </AnswerBar>
      )}
      {quickUndo && justAnswered.length === 0 && (
        <AnswerBar
          key={quickUndo.entry.id + quickUndo.entry.revision}
          busy={quickAction.busy}
          onUndo={undoQuickAction}
          onClose={() => setQuickUndo(null)}
        >
          {quickUndo.kind === "created" ? (
            <>
              Added {quickUndo.label.toLowerCase()} for {quickUndo.employeeName}
              ,{" "}
              {rangeText(quickUndo.entry.start_date, quickUndo.entry.end_date)}.{" "}
              <button
                type="button"
                className="btn-link"
                style={{ color: "inherit" }}
                onClick={() => {
                  const e = quickUndo.entry;
                  setQuickUndo(null);
                  openEntry(e);
                }}
              >
                Edit hours or notes
              </button>
            </>
          ) : (
            <>
              Moved {quickUndo.employeeName}&rsquo;s request to{" "}
              {rangeText(quickUndo.entry.start_date, quickUndo.entry.end_date)}.
            </>
          )}
        </AnswerBar>
      )}
      {chooser && (
        <AddChooser
          name={
            staff.find((e) => e.id === chooser.employeeId)?.display_name ??
            "Employee"
          }
          from={chooser.from}
          to={chooser.to}
          at={chooser.at}
          busy={quickAction.busy}
          onClose={() => setChooser(null)}
          onQuickSave={(kind) => {
            const target = chooser;
            setChooser(null);
            quickSaveEntry(kind, target.employeeId, target.from, target.to);
          }}
          onChooseDetails={(kind) => {
            const target = chooser;
            setChooser(null);
            openNew(kind, target.employeeId, target.from, target.to);
          }}
        />
      )}
      <EntryEditor
        editor={editor}
        employees={staff}
        coworkerCount={
          !windows || !draft?.row || !("status" in draft.row)
            ? undefined
            : answers.includes(draft.row)
              ? overlappingCoworkers(draft.row, windows.off)
              : undefined
        }
      />
    </>
  );
}
