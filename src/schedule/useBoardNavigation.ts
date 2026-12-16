import { useMemo, useState } from "react";
import { useLocalToday } from "../hooks/useLocalToday";
import { assignmentsInRange } from "../lib/board";
import type { Weekday } from "../lib/ipc";
import {
  addLocalDays,
  moveDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { weekdayOffset } from "../lib/calendar";
import { anchoredTwoWeekRange } from "../lib/schedulingPolicy";

import type { BoardView, BoardHorizon } from "./useBoardPreferences";

export interface BoardDay {
  date: string;
  weekday: number;
  inRange: boolean;
  startsWeek: boolean;
}

export function useBoardNavigation({
  assignments,
  startDate,
  endDate,
  view,
  horizon,
  effectiveWorkweekStart,
  twoWeekAnchorDate,
  selectedId,
  focusRequest,
  focusShift,
  previewAnchor,
}: {
  assignments: readonly Assignment[];
  startDate: string;
  endDate: string;
  view: BoardView;
  horizon: BoardHorizon;
  effectiveWorkweekStart: Weekday;
  twoWeekAnchorDate: string | null;
  selectedId: string;
  focusRequest: number;
  focusShift: Assignment | undefined;
  previewAnchor: string | undefined;
}) {
  const today = useLocalToday();

  const horizonDays =
    view === "handoff" || horizon === "1w"
      ? 7
      : horizon === "2w"
        ? 14
        : horizon === "4w"
          ? 28
          : 42;

  const [clockMode, setClockMode] = useState(false);
  const onClock = view === "handoff" && clockMode;
  const visibleEnd = useMemo(() => {
    if (!onClock) return endDate;
    // Final-day shifts can start or finish tomorrow. Midnight ends are exclusive.
    const tomorrow = moveDate(endDate, 1);
    return tomorrow &&
      assignmentsInRange(assignments, endDate, endDate).some(
        (a) => a.actual_end_datetime > tomorrow + "T00:00:00",
      )
      ? tomorrow
      : endDate;
  }, [assignments, endDate, onClock]);

  const range = useMemo(() => {
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(visibleEnd);
    if (!start.ok || !end.ok) return null;

    let originDate = start.value;
    if (horizonDays === 7) {
      const back = weekdayOffset(start.value, effectiveWorkweekStart);
      const shifted = addLocalDays(start.value, -back);
      if (shifted.ok) originDate = shifted.value;
    } else {
      const tw = anchoredTwoWeekRange(
        startDate,
        twoWeekAnchorDate,
        effectiveWorkweekStart,
      );
      if (tw) {
        const parsedTw = parseLocalDate(tw.start);
        if (parsedTw.ok) originDate = parsedTw.value;
      }
    }

    const origin = localDateOrdinal(originDate);
    const span = localDateOrdinal(end.value) - origin;
    if (span < 0) return null;
    const totalDays =
      localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1;
    const pages = Math.max(1, Math.floor(span / horizonDays) + 1);
    return {
      origin,
      originDate,
      pages,
      totalDays,
      start: startDate,
      end: visibleEnd,
    };
  }, [
    startDate,
    visibleEnd,
    horizonDays,
    effectiveWorkweekStart,
    twoWeekAnchorDate,
  ]);

  const pageOf = (date: string | null | undefined) => {
    if (!range || !date) return null;
    const parsed = parseLocalDate(date);
    if (!parsed.ok) return null;
    const offset = localDateOrdinal(parsed.value) - range.origin;
    const p = Math.floor(offset / horizonDays);
    return p >= 0 && p < range.pages ? p : null;
  };

  const focusDate = focusShift?.schedule_date;
  const [anchor, setAnchor] = useState(() =>
    focusDate && focusDate >= startDate && focusDate <= endDate
      ? focusDate
      : today >= startDate && today <= endDate
        ? today
        : startDate,
  );
  // Changing between the operational day and the clock can change the
  // selected shift's date. Don't follow it again on manual date navigation.
  if (anchor > visibleEnd) setAnchor(visibleEnd);
  const focusKey = `${focusRequest}:${selectedId}:${focusDate}`;
  const [wasOnClock, setWasOnClock] = useState(onClock);
  const [followed, setFollowed] = useState(focusKey);
  if (focusKey !== followed || onClock !== wasOnClock) {
    setWasOnClock(onClock);
    setFollowed(focusKey);
    // A mode switch should translate the selected shift's day only when
    // the manager is still viewing that day. Preserve manual navigation.
    const onSelectedDay = wasOnClock
      ? focusShift &&
        focusShift.actual_start_datetime.slice(0, 10) <= anchor &&
        focusShift.actual_end_datetime > anchor + "T00:00:00"
      : anchor === focusDate;
    if (
      (focusKey !== followed || onSelectedDay) &&
      focusShift &&
      focusDate &&
      focusDate >= startDate &&
      focusDate <= endDate
    ) {
      if (onClock) {
        // Follow the actual interval, which can start on the next civil day.
        // Stay on a carry-in's day when the shift is already on this clock.
        const start = focusShift.actual_start_datetime.slice(0, 10);
        if (
          start <= visibleEnd &&
          (start > anchor ||
            focusShift.actual_end_datetime <= anchor + "T00:00:00")
        ) {
          setAnchor(start);
        }
      } else setAnchor(focusDate);
    }
  }

  const [followedPreview, setFollowedPreview] = useState(previewAnchor);
  if (previewAnchor !== followedPreview) {
    setFollowedPreview(previewAnchor);
    if (previewAnchor) setAnchor(previewAnchor);
  }
  const shownPage = range
    ? Math.min(Math.max(pageOf(anchor) ?? 0, 0), range.pages - 1)
    : 0;

  const jumpToPage = (pageIndex: number) => {
    if (!range) return;
    const clamped = Math.min(Math.max(pageIndex, 0), range.pages - 1);
    const value = addLocalDays(range.originDate, clamped * horizonDays);
    if (value.ok) {
      const iso = formatLocalDate(value.value);
      setAnchor(iso < range.start ? range.start : iso);
    }
  };
  const movePage = (step: number) => jumpToPage(shownPage + step);

  const pageOptions = useMemo(() => {
    if (!range) return [];
    const unit =
      horizonDays === 7
        ? "Week"
        : horizonDays === 14
          ? "Period"
          : horizonDays === 28
            ? "4-Week"
            : "6-Week";
    const list: { index: number; label: string }[] = [];
    for (let p = 0; p < range.pages; p += 1) {
      const firstDay = addLocalDays(range.originDate, p * horizonDays);
      const lastDay = addLocalDays(
        range.originDate,
        p * horizonDays + horizonDays - 1,
      );
      const a = firstDay.ok ? formatLocalDate(firstDay.value) : range.start;
      const b = lastDay.ok ? formatLocalDate(lastDay.value) : range.end;
      list.push({ index: p, label: `${unit} ${p + 1} · ${a} to ${b}` });
    }
    return list;
  }, [range, horizonDays]);

  const todayInRange = today >= startDate && today <= visibleEnd;

  const days = useMemo(() => {
    if (!range) return [];
    const result: BoardDay[] = [];
    for (let d = 0; d < horizonDays; d += 1) {
      const value = addLocalDays(range.originDate, shownPage * horizonDays + d);
      if (!value.ok) continue;
      const date = formatLocalDate(value.value);
      result.push({
        date,
        weekday: localWeekday(value.value),
        startsWeek: d > 0 && d % 7 === 0,
        inRange: date >= range.start && date <= range.end,
      });
    }
    return result;
  }, [range, shownPage, horizonDays]);

  const firstVisible = days.find((d) => d.inRange)?.date;
  const lastVisible = days.filter((d) => d.inRange).at(-1)?.date;
  const handoffAssignments = useMemo(() => {
    if (view !== "handoff" || !firstVisible || !lastVisible) return [];
    // Coverage can spill into the next calendar day. Include both sides
    // of a week boundary when checking for operational-day double bookings.
    const first = moveDate(firstVisible, -1) || firstVisible;
    const last = onClock
      ? lastVisible
      : moveDate(lastVisible, 1) || lastVisible;
    return assignmentsInRange(assignments, first, last);
  }, [view, assignments, firstVisible, lastVisible, onClock]);

  return {
    today,
    todayInRange,
    range,
    shownPage,
    jumpToPage,
    movePage,
    pageOptions,
    anchor,
    setAnchor,
    clockMode,
    setClockMode,
    days,
    firstVisible,
    lastVisible,
    handoffAssignments,
  };
}
