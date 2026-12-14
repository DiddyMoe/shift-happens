import { shortWeekdays } from "../lib/calendar";
import { useMemo } from "react";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionWithSlot,
} from "../lib/board";
import { handoffTimeline } from "../lib/handoffTimeline";
import { moveDate } from "../lib/localDate";
import { magnetStyle } from "../lib/magnetColor";
import { OnDuty } from "./OnDuty";
import type { Assignment, Schedule } from "../lib/schedules";
import type { AssignmentIssue } from "../lib/validation";

function clock(minutes: number) {
  const time = minutes % 1440;
  return (
    String(Math.floor(time / 60)).padStart(2, "0") +
    ":" +
    String(time % 60).padStart(2, "0") +
    (minutes >= 2880 ? "⁺²" : minutes >= 1440 ? "⁺¹" : "")
  );
}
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
    <>
      <div
        className="segmented handoff-mode"
        role="group"
        aria-label="Handoff view"
      >
        <button
          type="button"
          aria-pressed={!props.clockMode}
          onClick={() => props.onClockMode(false)}
        >
          Operational day
        </button>
        <button
          type="button"
          aria-pressed={props.clockMode}
          onClick={() => props.onClockMode(true)}
        >
          On duty at…
        </button>
      </div>
      <OnDuty {...props} />
      {!props.clockMode && <OperationalDay {...props} />}
    </>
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
  const y = (count: number) => 96 - (count * 78) / max;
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
  // Stagger labels for brief overlaps without changing the intervals they describe.
  const labelEnds: number[] = [];
  const badges = segments
    .filter((s) => s.required > 0)
    .map((s) => {
      const center = Math.max(4, Math.min(96, percent((s.start + s.end) / 2)));
      let level = labelEnds.findIndex((last) => last + 8 <= center);
      if (level < 0) level = labelEnds.length;
      labelEnds[level] = center;
      return { s, center, level };
    });
  const midnight = (
    <span
      className="handoff-midnight"
      aria-hidden="true"
      style={{ left: midnightPct + "%" }}
    />
  );
  return (
    <div className="handoff">
      <div className="handoff-days" role="group" aria-label="Operational day">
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
              title={`${d.date} · ${assigned} of ${rows.length} slots assigned`}
              disabled={!d.inRange}
              aria-pressed={date === d.date}
              onClick={() => onDate(d.date)}
            >
              <strong>
                {shortWeekdays[d.weekday]} {Number(d.date.slice(-2))}
              </strong>
              <span>
                {assigned}/{rows.length}{" "}
                {problems > 0 && (
                  <b className={error ? "is-error" : "is-warn"}>
                    {error ? "!" : "▲"} {problems}
                  </b>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div className="handoff-main">
        <header>
          <h3>
            {date} · {clock(start)} – {clock(end)}
          </h3>
          <span>
            Required ━　<b>Distinct staff</b>　<em>▧ Shortfall</em>
          </span>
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
                <strong>Staffing</strong>
                <div
                  className="handoff-plot"
                  style={{
                    height: `calc(clamp(108px,14dvh,190px) + ${Math.max(0, labelEnds.length - 1) * 22}px)`,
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
                      const x = percent(s.start),
                        width = percent(s.end) - x;
                      return (
                        <g key={s.start}>
                          <rect
                            x={x}
                            width={width}
                            y={y(s.validCovered)}
                            height={96 - y(s.validCovered)}
                            fill="var(--ok-soft)"
                          />
                          <rect
                            x={x}
                            width={width}
                            y={y(s.required)}
                            height={y(s.validCovered) - y(s.required)}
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
                  {badges.map(({ s, center, level }) => {
                    const missing = s.gap?.shift;
                    const label = `${clock(s.start)}–${clock(s.end)} · ${s.validCovered} of ${s.required} covered${missing ? " · " + s.gap?.reason + " · " + positionWithSlot(missing) : ""}`;
                    return (
                      <button
                        type="button"
                        key={s.start}
                        className={`handoff-ratio${missing ? " is-gap" : ""}`}
                        style={{ left: center + "%", top: 25 + level * 22 }}
                        title={label}
                        aria-label={label}
                        disabled={!missing || disabled || !onSelect}
                        onClick={() => missing && onSelect?.(missing)}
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
                </div>
              </div>
              {lanes.map((lane) => (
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
                    {lane.bars.map(
                      ({ assignment: a, track, leftPct, widthPct }) => {
                        const issue = issues?.get(a.id);
                        const name = isOpen(a) ? "Open" : employeeLabel(a);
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
                            className={`handoff-bar ${isOpen(a) ? "is-open" : ""} ${issue?.severity ?? ""}`}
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
                              {name} {a.locked && "🔒"} {a.notes && "✎"}
                            </strong>
                            <small>{boardShiftClock(a)}</small>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="handoff-issues">
          {!coverageNotice && !flagged.length && (
            <span>No shift issues reported</span>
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
