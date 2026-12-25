import { shortWeekdays } from "../lib/calendar";
import { useCallback, useMemo, useRef, useState } from "react";
import { CircadianDial, type DialSlice } from "../components/CircadianDial";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionWithSlot,
} from "../lib/board";
import { handoffTimeline } from "../lib/handoffTimeline";
import { dayTitle, handoffWeeks } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import { minutesClock } from "../lib/localTime";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import { HandoffWeeks } from "./HandoffWeeks";
import { LockIcon, NoteIcon } from "./Magnet";
import { OnDuty } from "./OnDuty";
import type { Assignment, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { AssignmentIssue } from "../lib/validation";

const clock = (minutes: number) =>
  minutesClock(minutes).replace(":", "") +
  (minutes >= 2880 ? "⁺²" : minutes >= 1440 ? "⁺¹" : "");

function periods(start: number, end: number) {
  const result = [];
  for (let t = start; t < end;) {
    const hour = (t / 60) % 24;
    const [label, until] =
      hour < 7
        ? (["Night", 7] as const)
        : hour < 15
          ? (["Day", 15] as const)
          : hour < 23
            ? (["Evening", 23] as const)
            : (["Night", 31] as const);
    const next = Math.min(end, t + (until - hour) * 60);
    result.push({ label, t, next });
    t = next;
  }
  return result;
}

/** Short overlaps between shifts that start at different times. The bars are
 * sorted by start, then end. Many shifts can share a zone, so it is listed
 * once. */
function handoffZones(bars: readonly { start: number; end: number }[]) {
  const shifts = bars.filter(
    (bar, i) =>
      bar.start !== bars[i - 1]?.start || bar.end !== bars[i - 1]?.end,
  );
  const zones = new Map<
    string,
    { key: string; start: number; end: number; label: string }
  >();
  for (const [i, shift] of shifts.entries()) {
    for (const later of shifts.slice(i + 1)) {
      if (later.start >= shift.end) break;
      if (later.start === shift.start) continue; // parallel slots, not a handoff
      const start = later.start;
      const end = Math.min(shift.end, later.end);
      const minutes = end - start;
      if (minutes < 10 || minutes > 120) continue;
      const key = `${start}-${end}`;
      zones.set(key, {
        key,
        start,
        end,
        label: `Handoff overlap ${clock(start)}–${clock(end)} (${minutes} min)`,
      });
    }
  }
  return [...zones.values()];
}

type HandoffProps = {
  /** Shifts of the schedules beside this one are shown, but cannot be opened. */
  scheduleId: string;
  positionRank: (id: string) => number;
  startDate: string;
  endDate: string;
  today: string;
  todayInRange: boolean;
  schedules: readonly Schedule[];
  clockMode: boolean;
  onClockMode: (clock: boolean) => void;
  /** One day is shown hour by hour and not the calendar. */
  dayOpen: boolean;
  onDayOpen: (open: boolean) => void;
  days: readonly { date: string; weekday: number; inRange: boolean }[];
  date: string;
  assignments: readonly Assignment[];
  issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  coverageNotice: string | undefined;
  selectedId: string;
  focusRequest: number;
  onDate: (date: string) => void;
  onSelect: ((a: Assignment) => void) | undefined;
  onNext: (() => void) | undefined;
};

export function DayHandoffView({
  weeks,
  firstDate,
  lastDate,
  ...props
}: HandoffProps & {
  /** How many weeks are shown, and their first and last dates. */
  weeks?: PeriodWeeks;
  firstDate?: string;
  lastDate?: string;
}) {
  const {
    days,
    date,
    assignments,
    positionRank,
    startDate,
    endDate,
    coverageNotice,
    clockMode,
    onClockMode,
    dayOpen,
    onDayOpen,
    onDate,
  } = props;
  const inDay = dayOpen || clockMode;
  const back = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  // Shared clock cursor so switching between Hour by hour and On duty stays synchronized.
  const [sharedMinute, setSharedMinute] = useState<number | null>(null);

  // The days are new objects whenever the chosen date moves. Dates that are
  // given stay the same, and so do all the drawn days.
  const ownDays = firstDate && lastDate ? null : days;
  const dates = useMemo(() => {
    if (ownDays) return ownDays.map((d) => d.date);
    const range: string[] = [];
    for (
      let at: string | null | undefined = firstDate;
      at && lastDate && at <= lastDate && range.length < 42;
      at = moveDate(at, 1)
    )
      range.push(at);
    return range;
  }, [ownDays, firstDate, lastDate]);
  const model = useMemo(
    () =>
      inDay
        ? null
        : handoffWeeks(dates, assignments, positionRank, startDate, endDate),
    [inDay, dates, assignments, positionRank, startDate, endDate],
  );
  // The single day keeps a strip of the seven days around it.
  const weekDays = useMemo(() => {
    const index = days.findIndex((d) => d.date === date);
    const from = Math.max(0, Math.floor(index / 7) * 7);
    return days.slice(from, from + 7);
  }, [days, date]);

  const openDay = useCallback(
    (day: string) => {
      onDate(day);
      onDayOpen(true);
      focusAfterRender(() => back.current);
    },
    [onDate, onDayOpen, focusAfterRender],
  );
  function showWeeks() {
    onDayOpen(false);
    if (clockMode) onClockMode(false);
    // The day can be the morning after the last one, or a neighboring
    // schedule's. Its heading is then missing or disabled.
    const day = date < startDate ? startDate : date > endDate ? endDate : date;
    const find = (selector: string) =>
      shell.current?.querySelector<HTMLElement>(selector);
    focusAfterRender(
      () =>
        find(`[data-day="${day}"] h3 button:enabled`) ??
        find("[data-day] h3 button:enabled") ??
        find("[data-day] button:enabled"),
    );
  }

  const shownWeeks =
    weeks ?? PERIOD_WEEKS.find((n) => n * 7 >= dates.length) ?? 6;
  return (
    <div className={`handoff-shell${inDay ? "" : " is-weeks"}`} ref={shell}>
      {inDay && (
        <div className="handoff-day-head">
          <button type="button" className="btn" ref={back} onClick={showWeeks}>
            ‹ Back to {shownWeeks === 1 ? "the week" : "the weeks"}
          </button>
          <h2>{dayTitle(date)}</h2>
          <div className="segmented" role="group" aria-label="Show the day as">
            <button
              type="button"
              aria-pressed={!clockMode}
              onClick={() => {
                onDayOpen(true);
                onClockMode(false);
              }}
            >
              Hour by hour
            </button>
            <button
              type="button"
              aria-pressed={clockMode}
              onClick={() => {
                onDayOpen(true);
                onClockMode(true);
              }}
            >
              On duty
            </button>
          </div>
        </div>
      )}
      {/* Always mounted so prior-schedule choice persists, but queries only run when clockMode is active. */}
      <OnDuty
        {...props}
        days={weekDays}
        sharedMinute={sharedMinute}
        onSharedMinute={setSharedMinute}
      />
      {model && (
        <>
          {coverageNotice && (
            <p className="notice notice-warn">{coverageNotice}</p>
          )}
          {model.unreadable > 0 && (
            <p className="notice notice-error">
              {plural(model.unreadable, "shift")} left out because the stored
              times cannot be read.
            </p>
          )}
          <HandoffWeeks
            model={model}
            weeks={shownWeeks}
            date={date}
            startDate={startDate}
            issues={props.issues}
            selectedId={props.selectedId}
            focusRequest={props.focusRequest}
            onOpenDay={openDay}
            onSelect={props.onSelect}
          />
        </>
      )}
      {inDay && !clockMode && (
        <OperationalDay
          {...props}
          days={weekDays}
          sharedMinute={sharedMinute}
          onSharedMinute={setSharedMinute}
        />
      )}
    </div>
  );
}

function OperationalDay({
  scheduleId,
  positionRank,
  days,
  date,
  assignments,
  issues,
  coverageNotice,
  selectedId,
  onDate,
  onSelect,
  onNext,
  sharedMinute,
  onSharedMinute,
}: HandoffProps & {
  sharedMinute: number | null;
  onSharedMinute: (minute: number | null) => void;
}) {
  const fixed = (a: Assignment) => !onSelect || a.schedule_id !== scheduleId;
  const [hoverMinute, setHoverMinute] = useState<number | null>(null);
  const [scrubPinned, setScrubPinned] = useState(false);
  const [showAllTransfers, setShowAllTransfers] = useState(false);
  const [showDial, setShowDial] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= 1360,
  );
  const scrubMinute = hoverMinute ?? sharedMinute;
  // The time from the slider, a preset or "Jump to gap". The pointer passes
  // over the plot on its way to the shifts, so the plot gives this time back.
  const shownDay = useRef<HTMLButtonElement>(null);

  const byDate = useMemo(() => {
    const groups = new Map<
      string,
      {
        rows: Assignment[];
        assigned: number;
        problems: number;
        error: boolean;
      }
    >();
    for (const assignment of assignments) {
      const day = assignment.schedule_date;
      let group = groups.get(day);
      if (!group) {
        group = { rows: [], assigned: 0, problems: 0, error: false };
        groups.set(day, group);
      }
      group.rows.push(assignment);
      const open = isOpen(assignment);
      const issue = issues?.get(assignment.id);
      if (!open) group.assigned++;
      if (open || issue) group.problems++;
      if (issue?.severity === "error") group.error = true;
    }
    return groups;
  }, [assignments, issues]);

  const model = useMemo(
    () =>
      handoffTimeline(
        date,
        byDate.get(date)?.rows ?? [],
        positionRank,
        issues,
        [
          byDate.get(moveDate(date, -1))?.rows ?? [],
          byDate.get(moveDate(date, 1))?.rows ?? [],
        ],
      ),
    [date, byDate, positionRank, issues],
  );
  // Moving the playhead renders this view again, but the zones stay the same.
  const zonesByLane = useMemo(
    () =>
      new Map(model?.lanes.map((lane) => [lane.id, handoffZones(lane.bars)])),
    [model],
  );

  const dialSlices = useMemo<readonly DialSlice[]>(() => {
    if (!model) return [];
    const seen = new Set<string>();
    const list: DialSlice[] = [];
    for (const lane of model.lanes) {
      for (const bar of lane.bars) {
        if (seen.has(bar.assignment.id)) continue;
        seen.add(bar.assignment.id);
        const a = bar.assignment;
        list.push({
          id: a.id,
          label: isOpen(a) ? `Open ${positionWithSlot(a)}` : employeeLabel(a),
          startMin: bar.start,
          endMin: bar.end,
          category: timeOfDayOf(a),
          paidMinutes: a.shift_paid_minutes_snapshot,
          selected: a.id === selectedId,
          open: isOpen(a),
          subtitle: positionWithSlot(a),
        });
      }
    }
    return list;
  }, [model, selectedId]);

  // Detect explicit Outgoing -> Incoming handoff transfers per position lane.
  const allTransfers = useMemo(() => {
    if (!model) return [];
    const list: {
      key: string;
      lane: string;
      at: number;
      from: Assignment;
      to: Assignment;
    }[] = [];
    for (const lane of model.lanes) {
      const sorted = [...lane.bars].sort((a, b) => a.start - b.start);
      for (let i = 0; i < sorted.length; i++) {
        const outBar = sorted[i]!;
        for (let j = i + 1; j < sorted.length; j++) {
          const inBar = sorted[j]!;
          if (inBar.start === outBar.start) continue;
          const gap = inBar.start - outBar.end;
          if (gap >= -90 && gap <= 30) {
            list.push({
              key: `${outBar.assignment.id}->${inBar.assignment.id}`,
              lane: lane.name,
              at: inBar.start,
              from: outBar.assignment,
              to: inBar.assignment,
            });
            break;
          }
        }
      }
    }
    return list.sort((a, b) => a.at - b.at);
  }, [model]);
  const transfers = showAllTransfers ? allTransfers : allTransfers.slice(0, 6);

  if (!model)
    return (
      <p className="notice notice-error">
        Unable to display the shift times for this day.
      </p>
    );

  const { start, end, percent, midnightPct, segments, lanes } = model;
  const max = Math.max(1, ...segments.map((s) => s.required));
  const y = (count: number) => 94 - (count * 76) / max;

  // Clamp scrubber to the active operational day span when active.
  const activeScrub =
    scrubMinute !== null
      ? Math.max(start, Math.min(end - 15, scrubMinute))
      : null;

  const currentSegment =
    activeScrub !== null
      ? segments.find((s) => s.start <= activeScrub && activeScrub < s.end)
      : undefined;

  function chooseMinute(minute: number | null) {
    setHoverMinute(null);
    onSharedMinute(minute);
  }
  function showAllHours() {
    setScrubPinned(false);
    chooseMinute(null);
  }

  // Hovering the timeline moves the playhead, so this text is shown, not
  // announced. The slider carries it for keyboard and screen reader users.
  const scrubText =
    activeScrub === null
      ? null
      : `At ${clock(activeScrub)} · ${
          currentSegment
            ? `${currentSegment.validCovered}/${currentSegment.required} on duty`
            : "nobody on duty"
        }${currentSegment?.gap ? ` · ${currentSegment.gap.reason}` : ""}`;

  const firstGap = segments.find((s) => s.gap !== null);

  const activeAtScrub =
    activeScrub !== null
      ? lanes.flatMap((lane) =>
          lane.bars
            .filter((b) => b.start <= activeScrub && activeScrub < b.end)
            .map((b) => ({ lane: lane.name, assignment: b.assignment })),
        )
      : [];

  const flagged: Assignment[] = [];
  for (const lane of lanes)
    for (const { assignment } of lane.bars)
      if (isOpen(assignment) || issues?.has(assignment.id))
        flagged.push(assignment);

  const ticks = Array.from(
    { length: Math.ceil((end - start) / 120) },
    (_, i) => start + 120 * i,
  );
  const required = segments
    .map(
      (s) =>
        `${percent(s.start)},${y(s.required)} ${percent(s.end)},${y(s.required)}`,
    )
    .join(" ");

  // Show only shortfall callouts on the curve (eliminates cluttered staggered ratio badges).
  const gapCallouts = segments
    .filter((s) => s.gap !== null && s.required > 0)
    .map((s) => ({
      s,
      center: Math.max(5, Math.min(95, percent((s.start + s.end) / 2))),
    }));

  const detected = new Set<number>();
  for (const lane of lanes) {
    for (const b of lane.bars) {
      if (b.start >= start && b.start < end) detected.add(b.start);
      if (b.end > start && b.end < end) detected.add(b.end);
    }
  }
  for (const seg of segments) {
    if (seg.gap && seg.start >= start && seg.start < end) {
      detected.add(seg.start);
    }
  }
  const sortedPresets = [...detected].sort((a, b) => a - b);
  const presets =
    sortedPresets.length > 0
      ? sortedPresets.slice(0, 6).map((min) => ({
          label: clock(min),
          min,
          hasGap: segments.some(
            (seg) => seg.gap !== null && seg.start <= min && min < seg.end,
          ),
        }))
      : [
          { label: "0700", min: 7 * 60, hasGap: false },
          { label: "1500", min: 15 * 60, hasGap: false },
          { label: "1900", min: 19 * 60, hasGap: false },
        ].filter((p) => p.min >= start && p.min < end);

  const midnight = (
    <span
      className="handoff-midnight"
      aria-hidden="true"
      style={{ left: midnightPct + "%" }}
    />
  );

  const playhead =
    activeScrub !== null ? (
      <span
        className="handoff-playhead"
        aria-hidden="true"
        style={{ left: percent(activeScrub) + "%" }}
      />
    ) : null;

  return (
    <div className="handoff-unified">
      {/* Compact Horizontal 7-Day Strip (reclaims 108px horizontal timeline width) */}
      <div className="handoff-day-strip" role="group" aria-label="Day">
        {days.map((d) => {
          const {
            rows = [],
            assigned = 0,
            problems = 0,
            error,
          } = byDate.get(d.date) ?? {};
          return (
            <button
              type="button"
              key={d.date}
              className="handoff-day-pill"
              title={`${dayTitle(d.date)} · ${assigned} of ${plural(rows.length, "shift")} filled`}
              disabled={!d.inRange}
              ref={date === d.date ? shownDay : undefined}
              aria-pressed={date === d.date}
              onClick={() => onDate(d.date)}
            >
              <strong>
                {shortWeekdays[d.weekday]} {Number(d.date.slice(-2))}
              </strong>
              <span className="handoff-day-ratio">
                {assigned}/{rows.length}
                {problems > 0 && (
                  <b className={error ? "is-error" : "is-warn"}>
                    <span aria-hidden="true">
                      {" "}
                      {error ? "!" : "▲"}
                      {problems}
                    </span>
                    <span className="visually-hidden">
                      , {plural(problems, "issue")}
                      {error ? ", with errors" : ""}
                    </span>
                  </b>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="handoff-main">
        {/* Live 24h Interactive Scrubber Header */}
        <header className="handoff-scrubber-bar">
          <div className="handoff-scrubber-status">
            <h3>
              {clock(start)}–{clock(end)}
            </h3>
            {activeScrub !== null ? (
              <span className="cluster" style={{ gap: 6 }}>
                <span
                  className={`handoff-live-badge${currentSegment?.gap ? " is-gap" : " is-ok"}`}
                >
                  {scrubText}
                </span>
                {scrubPinned && (
                  <button
                    type="button"
                    className="pill is-selected"
                    title="Unpin time cursor so moving over the chart scrubs again"
                    onClick={() => setScrubPinned(false)}
                  >
                    Pinned · Unpin
                  </button>
                )}
              </span>
            ) : (
              <span className="handoff-legend-inline">
                Required ━　<b>Covered</b>　<em>▧ Shortfall</em>　⇄ Handoff
              </span>
            )}
          </div>

          <div className="handoff-scrubber-controls">
            <input
              type="range"
              className="handoff-scrubber-slider"
              min={start}
              max={Math.max(start, end - 15)}
              step={15}
              value={
                activeScrub ?? Math.min(end - 15, Math.max(start, 14 * 60 + 30))
              }
              aria-label="Time of day"
              aria-valuetext={scrubText ?? "The whole day"}
              onChange={(e) => chooseMinute(Number(e.target.value))}
            />
            <div className="handoff-presets">
              {presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-pressed={activeScrub === p.min}
                  onClick={() => {
                    if (activeScrub === p.min) showAllHours();
                    else chooseMinute(p.min);
                  }}
                >
                  {p.label}
                </button>
              ))}
              {firstGap && (
                <button
                  type="button"
                  className="btn btn-sm handoff-gap-btn"
                  onClick={() => chooseMinute(firstGap.start)}
                >
                  Jump to gap ({clock(firstGap.start)})
                </button>
              )}
              {activeScrub !== null && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    showAllHours();
                    // This button goes away with the chosen time.
                    shownDay.current?.focus();
                  }}
                >
                  All hours
                </button>
              )}
              <button
                type="button"
                className={`btn btn-sm${showDial ? " btn-primary" : " btn-quiet"}`}
                aria-pressed={showDial}
                onClick={() => setShowDial((v) => !v)}
              >
                24h dial
              </button>
            </div>
          </div>
        </header>

        {allTransfers.length > 0 && (
          <div
            className="handoff-transfers"
            role="region"
            aria-label="Shift handoff transfers"
          >
            <span className="handoff-transfers-label">Handoffs</span>
            {transfers.map((tr) => (
              <button
                key={tr.key}
                type="button"
                className="pill handoff-transfer-pill"
                aria-pressed={activeScrub === tr.at}
                title={`Jump timeline to ${clock(tr.at)} handoff for ${tr.lane}`}
                onClick={() => {
                  chooseMinute(tr.at);
                  setScrubPinned(true);
                }}
              >
                <b>{clock(tr.at)}</b> {tr.lane}:{" "}
                {isOpen(tr.from) ? "Open" : employeeLabel(tr.from)} →{" "}
                {isOpen(tr.to) ? "Open" : employeeLabel(tr.to)}
              </button>
            ))}
            {allTransfers.length > 6 && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setShowAllTransfers((v) => !v)}
              >
                {showAllTransfers
                  ? "Show fewer"
                  : `+${allTransfers.length - 6} more`}
              </button>
            )}
          </div>
        )}

        {coverageNotice && (
          <p className="notice notice-warn">{coverageNotice}</p>
        )}
        {model.crossDayOverlap && (
          <p className="notice notice-warn">
            Someone has shifts on two days that overlap. While they overlap, the
            person counts on the earlier day only.
          </p>
        )}
        <div
          className={`handoff-body-grid${showDial && dialSlices.length > 0 ? " has-dial" : ""}`}
        >
          <div className="handoff-lanes-col">
            {!lanes.length ? (
              <p className="notice notice-info">No shifts on this day.</p>
            ) : (
              <div
                className="handoff-scroll"
                role="region"
                aria-label="Hourly staffing"
                tabIndex={0}
              >
                <div className="handoff-grid">
                  <div className="handoff-line">
                    <strong>Coverage</strong>
                    <div
                      className="handoff-plot"
                      style={{ cursor: "ew-resize" }}
                      onMouseMove={(e) => {
                        if (scrubPinned) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const ratio = Math.max(
                          0,
                          Math.min(1, (e.clientX - rect.left) / rect.width),
                        );
                        const raw = start + ratio * (end - start);
                        const snapped = Math.max(
                          start,
                          Math.min(end - 15, Math.round(raw / 15) * 15),
                        );
                        setHoverMinute(snapped);
                      }}
                      onMouseLeave={() => {
                        if (!scrubPinned) setHoverMinute(null);
                      }}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const ratio = Math.max(
                          0,
                          Math.min(1, (e.clientX - rect.left) / rect.width),
                        );
                        const raw = start + ratio * (end - start);
                        const snapped = Math.max(
                          start,
                          Math.min(end - 15, Math.round(raw / 15) * 15),
                        );
                        setHoverMinute(null);
                        onSharedMinute(snapped);
                        setScrubPinned((p) => !p);
                      }}
                    >
                      <svg
                        viewBox="0 0 100 100"
                        preserveAspectRatio="none"
                        role="img"
                        aria-label="Covered staff compared with required staff"
                      >
                        <defs>
                          <pattern
                            id="shortfall"
                            patternUnits="userSpaceOnUse"
                            width="1.4"
                            height="8"
                          >
                            <rect
                              width="1.4"
                              height="8"
                              fill="var(--danger-soft)"
                            />
                            <path
                              d="M0 8L1.4 0"
                              stroke="var(--danger)"
                              strokeWidth=".24"
                            />
                          </pattern>
                        </defs>
                        {segments.map((s) => {
                          const x = percent(s.start);
                          const width = percent(s.end) - x;
                          return (
                            <g key={s.start}>
                              <rect
                                x={x}
                                width={width}
                                y={y(s.validCovered)}
                                height={94 - y(s.validCovered)}
                                fill="var(--ok-soft)"
                              />
                              <rect
                                x={x}
                                width={width}
                                y={y(s.required)}
                                height={Math.max(
                                  0,
                                  y(s.validCovered) - y(s.required),
                                )}
                                fill="url(#shortfall)"
                              />
                            </g>
                          );
                        })}
                        <polyline
                          points={required}
                          fill="none"
                          stroke="var(--ink)"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                      {midnight}
                      {playhead}
                      {gapCallouts.map(({ s, center }) => {
                        const missing = s.gap!.shift;
                        const label = `${clock(s.start)}–${clock(s.end)} · ${s.validCovered}/${s.required} · ${s.gap!.reason} · ${positionWithSlot(missing)}`;
                        return (
                          <button
                            type="button"
                            key={s.start}
                            className="handoff-ratio is-gap"
                            style={{ left: center + "%" }}
                            title={label}
                            aria-label={label}
                            disabled={fixed(missing)}
                            onClick={(e) => {
                              // Opening the shift must not also pin the plot.
                              e.stopPropagation();
                              onSelect?.(missing);
                            }}
                          >
                            {s.validCovered}/{s.required}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="handoff-line">
                    <strong>Position</strong>
                    <div className="handoff-axis">
                      {periods(start, end).map((b) => (
                        <span
                          key={b.t}
                          title={b.label}
                          style={{
                            left: percent(b.t) + "%",
                            width: percent(b.next) - percent(b.t) + "%",
                          }}
                        >
                          {b.next - b.t < 105 ? b.label[0] : b.label}
                        </span>
                      ))}
                      {ticks.map((t) => (
                        <small
                          key={t}
                          style={{ left: percent(t) + "%" }}
                          title={clock(t)}
                        >
                          {clock(t).slice(0, 2)}
                        </small>
                      ))}
                      {midnight}
                      {playhead}
                    </div>
                  </div>

                  {lanes.map((lane) => {
                    const zones = zonesByLane.get(lane.id) ?? [];
                    return (
                      <div className="handoff-line" key={lane.id}>
                        <strong>{lane.name}</strong>
                        <div
                          className="handoff-lane"
                          style={{
                            height: `calc(var(--lane-height) * ${lane.ends.length})`,
                          }}
                        >
                          {ticks.map((t) => (
                            <i key={t} style={{ left: percent(t) + "%" }} />
                          ))}
                          {midnight}
                          {zones.map((zone) => (
                            <span
                              key={zone.key}
                              className="handoff-overlap-band"
                              style={{
                                left: percent(zone.start) + "%",
                                width:
                                  percent(zone.end) - percent(zone.start) + "%",
                              }}
                              title={zone.label}
                              aria-hidden="true"
                            >
                              <span className="handoff-overlap-glyph">⇄</span>
                            </span>
                          ))}
                          {playhead}
                          {lane.bars.map(
                            ({
                              assignment: a,
                              track,
                              leftPct,
                              widthPct,
                              start: barStart,
                              end: barEnd,
                            }) => {
                              const issue = issues?.get(a.id);
                              const name = isOpen(a)
                                ? "Open"
                                : employeeLabel(a);
                              const isAtPlayhead =
                                activeScrub === null ||
                                (barStart <= activeScrub &&
                                  activeScrub < barEnd);
                              const title = [
                                positionWithSlot(a),
                                name,
                                boardShiftClock(a),
                                a.locked ? "Locked" : "",
                                a.notes,
                                ...(issue?.messages ?? []),
                              ]
                                .filter(Boolean)
                                .join(" · ");
                              return (
                                <button
                                  type="button"
                                  key={a.id}
                                  data-shift={a.id}
                                  className={[
                                    "handoff-bar",
                                    `is-tod ${timeOfDayClass[timeOfDayOf(a)]}`,
                                    isOpen(a) ? "is-open" : "",
                                    issue?.severity ?? "",
                                    activeScrub !== null && !isAtPlayhead
                                      ? "is-scrub-dimmed"
                                      : "",
                                    activeScrub !== null && isAtPlayhead
                                      ? "is-scrub-active"
                                      : "",
                                  ]
                                    .filter(Boolean)
                                    .join(" ")}
                                  style={{
                                    top: `calc(var(--lane-height) * ${track} + 3px)`,
                                    left: leftPct + "%",
                                    width: widthPct + "%",
                                  }}
                                  title={title}
                                  aria-label={title}
                                  aria-pressed={a.id === selectedId}
                                  disabled={fixed(a)}
                                  onClick={() => onSelect?.(a)}
                                >
                                  <strong>
                                    {issue && (
                                      <span aria-hidden="true">
                                        {issue.severity === "error"
                                          ? "! "
                                          : "▲ "}
                                      </span>
                                    )}
                                    {name}
                                    {issue && (
                                      <span className="visually-hidden">
                                        {issue.severity === "error"
                                          ? " (error)"
                                          : " (warning)"}
                                      </span>
                                    )}
                                    {a.locked && <LockIcon />}
                                    {a.notes && <NoteIcon />}
                                  </strong>
                                  <small>{boardShiftClock(a)}</small>
                                </button>
                              );
                            },
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          {showDial && dialSlices.length > 0 && (
            <aside className="handoff-dial-col" aria-label="24-hour clock ring">
              <CircadianDial
                slices={dialSlices}
                title={`24-hour ring · ${dayTitle(date)}`}
                activeMinute={activeScrub}
                coverageSummary={
                  firstGap
                    ? `Gap at ${clock(firstGap.start)}. Click an arc to inspect.`
                    : "All required hours covered. Band marks 0200–0600 low alertness."
                }
                onSelect={(id) => {
                  const match = lanes
                    .flatMap((l) => l.bars)
                    .find((b) => b.assignment.id === id)?.assignment;
                  if (match && !fixed(match)) onSelect?.(match);
                }}
              />
            </aside>
          )}
        </div>

        {/* Live On-Duty Staff Ribbon when Scrubbing */}
        {activeScrub !== null && (
          <div className="handoff-active-ribbon">
            <span className="handoff-active-label">
              On duty at {clock(activeScrub)}:
            </span>
            {activeAtScrub.length === 0 ? (
              <span className="muted">No shifts scheduled at this time.</span>
            ) : (
              activeAtScrub.map(({ lane, assignment }) => {
                const open = isOpen(assignment);
                return (
                  <button
                    key={assignment.id}
                    type="button"
                    className={`pill${open ? " is-warn" : ""}`}
                    disabled={fixed(assignment)}
                    onClick={() => onSelect?.(assignment)}
                  >
                    <strong>{lane}</strong> ·{" "}
                    {open ? "Open" : employeeLabel(assignment)}
                  </button>
                );
              })
            )}
          </div>
        )}

        <div className="handoff-issues">
          {!coverageNotice && !flagged.length && (
            <span className="muted">No shift issues reported</span>
          )}
          {flagged.map((a) => {
            const issue = issues?.get(a.id);
            return (
              <button
                type="button"
                key={a.id}
                title={issue?.messages.join(" · ")}
                className={`pill issue-jump ${issue?.severity === "error" ? "is-danger" : "is-warn"}`}
                disabled={fixed(a)}
                onClick={() => onSelect?.(a)}
              >
                {positionWithSlot(a)} · {isOpen(a) ? "Open" : issue?.labels[0]}
                {issue && issue.labels.length > 1
                  ? ` +${issue.labels.length - 1}`
                  : ""}
              </button>
            );
          })}
          {onNext && (
            <button type="button" className="btn btn-sm" onClick={onNext}>
              Next flagged shift ›
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
