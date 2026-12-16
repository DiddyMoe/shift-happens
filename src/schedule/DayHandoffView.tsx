import { shortWeekdays } from "../lib/calendar";
import { useMemo, useState } from "react";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionWithSlot,
} from "../lib/board";
import { handoffTimeline } from "../lib/handoffTimeline";
import { moveDate } from "../lib/localDate";
import { minutesClock } from "../lib/localTime";
import { magnetStyle } from "../lib/magnetColor";
import { LockIcon, NoteIcon } from "./Magnet";
import { OnDuty } from "./OnDuty";
import type { Assignment, Schedule } from "../lib/schedules";
import type { AssignmentIssue } from "../lib/validation";

const clock = (minutes: number) =>
  minutesClock(minutes) +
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

type HandoffProps = {
  positionRank: (id: string) => number;
  startDate: string;
  endDate: string;
  schedules: readonly Schedule[];
  clockMode: boolean;
  onClockMode: (clock: boolean) => void;
  days: readonly { date: string; weekday: number; inRange: boolean }[];
  date: string;
  assignments: readonly Assignment[];
  issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  coverageNotice: string | undefined;
  selectedId: string;
  focusRequest: number;
  disabled: boolean;
  onDate: (date: string) => void;
  onSelect: ((a: Assignment) => void) | undefined;
  onNext: (() => void) | undefined;
};

export function DayHandoffView(props: HandoffProps) {
  return (
    <div className="handoff-shell">
      <div className="handoff-top-bar">
        <div
          className="segmented handoff-mode"
          role="group"
          aria-label="Handoff view mode"
        >
          <button
            type="button"
            aria-pressed={!props.clockMode}
            onClick={() => props.onClockMode(false)}
          >
            24h Timeline &amp; Scrubber
          </button>
          <button
            type="button"
            aria-pressed={props.clockMode}
            onClick={() => props.onClockMode(true)}
          >
            Cross-schedule clock…
          </button>
        </div>
      </div>
      <OnDuty {...props} />
      {!props.clockMode && <OperationalDay {...props} />}
    </div>
  );
}

function OperationalDay({
  positionRank,
  days,
  date,
  assignments,
  issues,
  coverageNotice,
  selectedId,
  disabled,
  onDate,
  onSelect,
  onNext,
}: HandoffProps) {
  const [scrubMinute, setScrubMinute] = useState<number | null>(null);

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

  // Compute handoff overlap zones per lane (brief 15–120 min overlaps between consecutive shifts).
  const laneOverlaps = (bars: (typeof lanes)[number]["bars"]) => {
    const overlaps: { start: number; end: number; label: string }[] = [];
    for (let i = 0; i < bars.length; i++) {
      for (let j = i + 1; j < bars.length; j++) {
        const a = bars[i]!;
        const b = bars[j]!;
        if (a.start === b.start) continue; // parallel same-start slots, not a handoff
        const ovStart = Math.max(a.start, b.start);
        const ovEnd = Math.min(a.end, b.end);
        const dur = ovEnd - ovStart;
        if (dur >= 10 && dur <= 120) {
          overlaps.push({
            start: ovStart,
            end: ovEnd,
            label: `Handoff overlap ${clock(ovStart)}–${clock(ovEnd)} (${dur} min)`,
          });
        }
      }
    }
    return overlaps;
  };

  const presets = [
    { label: "07:15", min: 7 * 60 + 15 },
    { label: "14:30", min: 14 * 60 + 30 },
    { label: "21:15", min: 21 * 60 + 15 },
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
      <div
        className="handoff-day-strip"
        role="group"
        aria-label="Operational day"
      >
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
              title={`${d.date} · ${assigned} of ${rows.length} slots assigned`}
              disabled={!d.inRange}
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
                    {" "}
                    {error ? "!" : "▲"}
                    {problems}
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
            <h3 className="display">
              {date} · {clock(start)} – {clock(end)}
            </h3>
            {activeScrub !== null ? (
              <span
                className={`handoff-live-badge${currentSegment?.gap ? " is-gap" : " is-ok"}`}
                role="status"
              >
                At {clock(activeScrub)} ·{" "}
                {currentSegment
                  ? `${currentSegment.validCovered}/${currentSegment.required} on floor`
                  : "0 on floor"}
                {currentSegment?.gap ? ` · ${currentSegment.gap.reason}` : ""}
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
              aria-label="Scrub operational day timeline"
              aria-valuetext={
                activeScrub !== null ? clock(activeScrub) : "Full day overview"
              }
              onChange={(e) => setScrubMinute(Number(e.target.value))}
            />
            <div className="handoff-presets">
              {presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-pressed={activeScrub === p.min}
                  onClick={() =>
                    setScrubMinute(activeScrub === p.min ? null : p.min)
                  }
                >
                  {p.label}
                </button>
              ))}
              {firstGap && (
                <button
                  type="button"
                  className="btn btn-sm handoff-gap-btn"
                  onClick={() => setScrubMinute(firstGap.start)}
                >
                  Jump to gap ({clock(firstGap.start)})
                </button>
              )}
              {activeScrub !== null && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScrubMinute(null)}
                >
                  All hours
                </button>
              )}
            </div>
          </div>
        </header>

        {coverageNotice && (
          <p role="status" className="notice notice-warn">
            {coverageNotice}
          </p>
        )}
        {model.crossDayOverlap && (
          <p role="status" className="notice notice-warn">
            A staff member is double-booked across operational days. During the
            overlap, staffing counts them on the earlier day only.
          </p>
        )}
        {!lanes.length ? (
          <p className="notice notice-info">
            No shifts on this operational day.
          </p>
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
                <div className="handoff-plot">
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
                        disabled={disabled || !onSelect}
                        onClick={() => onSelect?.(missing)}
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
                const overlaps = laneOverlaps(lane.bars);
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
                      {overlaps.map((ov, idx) => (
                        <span
                          key={`${ov.start}-${idx}`}
                          className="handoff-overlap-band"
                          style={{
                            left: percent(ov.start) + "%",
                            width: percent(ov.end) - percent(ov.start) + "%",
                          }}
                          title={ov.label}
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
                          const name = isOpen(a) ? "Open" : employeeLabel(a);
                          const isAtPlayhead =
                            activeScrub === null ||
                            (barStart <= activeScrub && activeScrub < barEnd);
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
                              className={[
                                "handoff-bar",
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
                                ...magnetStyle(a.shift_color_snapshot),
                                top: `calc(var(--lane-height) * ${track} + 3px)`,
                                left: leftPct + "%",
                                width: widthPct + "%",
                              }}
                              title={title}
                              aria-label={title}
                              aria-pressed={a.id === selectedId}
                              disabled={disabled || !onSelect}
                              onClick={() => onSelect?.(a)}
                            >
                              <strong>
                                {issue?.severity === "error"
                                  ? "! "
                                  : issue
                                    ? "▲ "
                                    : ""}
                                {name}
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

        {/* Live On-Duty Staff Ribbon when Scrubbing */}
        {activeScrub !== null && (
          <div className="handoff-active-ribbon" role="status">
            <span className="handoff-active-label">
              On floor at {clock(activeScrub)}:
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
                    disabled={disabled || !onSelect}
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
                disabled={disabled || !onSelect}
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
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={onNext}
            >
              Next flagged shift ›
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
