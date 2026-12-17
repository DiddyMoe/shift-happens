import { displayLocalDateTime } from "../lib/localDateTime";
import { ModalDialog } from "../components/ModalDialog";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { MONTH_NAMES } from "../lib/calendar";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import { formatHours } from "../lib/duration";
import { Link } from "react-router";
import {
  DirtySwitchDialog,
  HowItWorks,
  LoadError,
  RecordNameField,
} from "../RecordControls";
import {
  commandOutcome,
  exclusionLabels,
  generateSchedule,
  getGenerationReadiness,
  warningLabels,
  type GenerationReadiness,
  type GenerationResult,
  type GenerationWarning,
  type PartialMinimumPeriod,
} from "../lib/generation";
import type { AppError } from "../lib/ipc";
import {
  inclusiveEnd,
  localToday,
  calendarMonthRange,
  currentLocalCalendarMonth,
  displayLocalDate,
  localDateOrdinal,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";
import { scrollIntoViewGently } from "../lib/reveal";
import { useAnnouncement } from "../lib/announce";
import { capitalize } from "../lib/text";

function suggestedMonthName(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!match) return "";
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const label = MONTH_NAMES[monthIndex];
  return label ? `${label} ${year}` : "";
}

function PartialPeriods({
  periods,
}: {
  periods: readonly PartialMinimumPeriod[];
}) {
  if (!periods.length)
    return (
      <p className="gen-check-detail">
        All employee minimums apply to complete periods in this range.
      </p>
    );
  return (
    <details className="gen-check-detail">
      <summary>Some minimum periods extend past these dates</summary>
      <p>
        These pay periods or workweeks are only partly inside this schedule, so
        full minimum targets won&rsquo;t be forced into the visible days.
        Maximum hour limits still apply.
      </p>
      <ul className="bullets gen-periods">
        {periods.map((p) => (
          <li key={`${p.period}/${displayLocalDate(p.start_date)}`}>
            {p.period === "week" ? "Workweek" : "Two-week pay period"}:{" "}
            <span className="display">
              {displayLocalDate(p.start_date)} to{" "}
              {inclusiveEnd(p.end_exclusive)}
            </span>
            , <span className="display">{p.employee_count}</span> employee rule
            {p.employee_count === 1 ? "" : "s"}.
          </li>
        ))}
      </ul>
    </details>
  );
}
function CapacityReview({ ready }: { ready: GenerationReadiness }) {
  const { peak, gaps, paid_minutes, daily_shortfalls } = ready.capacity;
  const minimumOpen = daily_shortfalls.reduce((sum, day) => sum + day.open, 0);
  const staff = ready.active_employee_count;
  const first = gaps[0];
  const detail = (gap: (typeof gaps)[number]) => (
    <div className="gen-gap" key={gap.at}>
      <strong>{displayLocalDateTime(gap.at)}</strong> · {gap.required} needed at
      once, at least {gap.required - staff} short.
      <div className="cluster">
        {gap.coverage_dates.map((date) => (
          <Link
            className="gen-check-link"
            key={date}
            to={`/positions-coverage?date=${date}`}
          >
            Review {displayLocalDate(date)} coverage
          </Link>
        ))}
      </div>
    </div>
  );
  return (
    <li>
      <div className="gen-check-head">
        <h4>Staffing capacity</h4>
        {(first || minimumOpen > 0) && (
          <span className="tag tag-warn">Staffing shortfall</span>
        )}
      </div>
      <p className="gen-check-detail">
        {ready.planned_slot_count}{" "}
        {ready.planned_slot_count === 1 ? "shift" : "shifts"} ·{" "}
        {formatHours(paid_minutes)} paid · {peak} needed at peak
      </p>
      <p className="gen-check-detail">
        <Link to="/employees">
          {staff} active {staff === 1 ? "employee" : "employees"}
        </Link>
      </p>
      {minimumOpen > 0 && (
        <>
          <p className="gen-check-detail">
            At least {minimumOpen} {minimumOpen === 1 ? "shift" : "shifts"} will
            stay open. The generator assigns each employee at most once per
            operational day.
          </p>
          <details className="gen-check-detail">
            <summary>Over daily limit ({daily_shortfalls.length})</summary>
            <div className="gen-gap-list">
              {daily_shortfalls.map(({ date, open }) => (
                <div className="gen-gap" key={date}>
                  <Link
                    className="gen-check-link"
                    to={`/positions-coverage?date=${date}`}
                  >
                    {displayLocalDate(date)}
                  </Link>{" "}
                  · {open + staff} shifts, at least {open} open
                </div>
              ))}
            </div>
          </details>
        </>
      )}
      {first
        ? detail(first)
        : minimumOpen === 0 && (
            <p className="gen-check-detail">
              Peak demand fits within active headcount.
            </p>
          )}
      {gaps.length > 1 && (
        <details className="gen-check-detail">
          <summary>Other peak shortages ({gaps.length - 1})</summary>
          <div className="gen-gap-list">{gaps.slice(1).map(detail)}</div>
        </details>
      )}
      <p className="gen-check-detail">
        {first &&
          minimumOpen > 0 &&
          "Peak shortages can include the same shifts. "}
        {first &&
          "Peak times include overnight hours after the last scheduled day. "}
        Leave, eligibility and rest rules can leave more shifts open.
      </p>
    </li>
  );
}
/** Plain names for the analysis limits generation can reach. */
const limitLabels: Readonly<Record<string, string>> = {
  assignments: "Shifts",
  candidate_evaluations: "Staff checks",
  daily_totals: "Daily totals",
  diagnostics: "Problems found",
  employee_rows: "Staff records",
  evaluation_windows: "Rule checks",
  expanded_intervals: "Time blocks",
  planned_slots: "Shifts to fill",
  position_days: "Position days",
  resolved_holidays: "Holidays",
  schedule_days: "Schedule days",
  source_rows: "Source records",
};
const words = (key: string) => capitalize(key.replaceAll("_", " "));
/** The context key is a schedule date or, for a bad setting, its key. */
function keyDetail(key: string): string {
  return parseLocalDate(key).ok
    ? `Date: ${displayLocalDate(key)}`
    : `Setting: ${words(key)}`;
}
function FatalDetails({ error }: { error: AppError }) {
  const c = error.context;
  return (
    <div className="notice notice-error">
      <p>{error.message}</p>
      {c.key && <p>{keyDetail(c.key)}</p>}
      {c.limit_kind && (
        <p>
          {limitLabels[c.limit_kind] ?? words(c.limit_kind)}:{" "}
          <span className="display">{c.observed_count}</span> found; limit{" "}
          <span className="display">{c.limit}</span>.
        </p>
      )}
      {c.dependency_ids && (
        <ul className="bullets">
          {c.dependency_ids.map((id, i) => (
            <li key={id}>{c.dependency_names?.[i] ?? id}</li>
          ))}
        </ul>
      )}
      {c.omitted_source_id_count ? (
        <p>
          <span className="display">{c.omitted_source_id_count}</span> more
          records not shown.
        </p>
      ) : null}
      {error.code === "two_week_anchor_required" ? (
        <Link className="btn btn-sm" to="/settings?tab=rules">
          Set two-week pay period start in Settings
        </Link>
      ) : error.code === "holiday_collision" ? (
        <Link className="btn btn-sm" to="/holidays">
          Resolve holiday collisions in Holidays
        </Link>
      ) : (
        <div className="cluster">
          <Link
            className="btn btn-sm"
            to={
              c.key && parseLocalDate(c.key).ok
                ? `/positions-coverage?date=${c.key}`
                : "/positions-coverage"
            }
          >
            Review coverage
          </Link>
          <Link className="btn btn-sm" to="/employees">
            Review employee rules
          </Link>
          <Link className="btn btn-sm" to="/settings?tab=rules">
            Review settings
          </Link>
        </div>
      )}
    </div>
  );
}
function WarningDetail({ warning }: { warning: GenerationWarning }) {
  const { slot, facts } = warning.context;
  const excessMinutes = facts?.excess_minutes;
  return (
    <li>
      <strong>{warningLabels[warning.code]}</strong>
      {slot && (
        <p>
          <span className="display">
            {displayLocalDate(slot.schedule_date)}
          </span>
          , slot <span className="display">{slot.slot_index}</span>,{" "}
          <span className="display">
            {displayLocalDateTime(slot.actual_start)} –{" "}
            {displayLocalDateTime(slot.actual_end)}
          </span>
        </p>
      )}
      {typeof excessMinutes === "number" && (
        <p>
          Over by <span className="display">{formatHours(excessMinutes)}</span>{" "}
          paid.
        </p>
      )}
      {facts?.exclusion_counts &&
        typeof facts.exclusion_counts === "object" &&
        !Array.isArray(facts.exclusion_counts) && (
          <dl className="finding-facts">
            {Object.entries(facts.exclusion_counts).map(([code, count]) => (
              <div key={code} className="finding-fact-chip">
                <dt>{exclusionLabels[code] ?? code.replaceAll("_", " ")}</dt>
                <dd>
                  {typeof count === "number" ? count : JSON.stringify(count)}
                </dd>
              </div>
            ))}
          </dl>
        )}
    </li>
  );
}

/**
 * Generates a complete draft in a modal. On success the workspace opens the
 * new draft underneath while this dialog shows the result; "Open draft"
 * closes it and "Show issues" opens the draft's issues.
 */
export function GenerateDialog({
  hasUnsavedNotes,
  onCreated,
  onClose,
}: {
  hasUnsavedNotes: boolean;
  onCreated: (result: GenerationResult) => void;
  /** `next` is what follows the dialog: the new draft, its issues, or
   * nothing (canceled). */
  onClose: (next: "draft" | "issues" | null) => void;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [month, setMonth] = useState(currentLocalCalendarMonth);
  const [mode, setMode] = useState<"month" | "custom">("month");
  const [customName, setCustomName] = useState<string | null>(null);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [makeCurrent, setMakeCurrent] = useState(true);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const outcome = useRef<HTMLDivElement>(null);
  const [fatal, setFatal] = useState<AppError | null>(null);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<GenerationResult | null>(null);
  const [warningPage, setWarningPage] = useState(0);
  const monthRange = calendarMonthRange(month);
  const [start, end] =
    mode === "custom"
      ? [customStart, customEnd]
      : monthRange.ok
        ? [monthRange.value.start_date, monthRange.value.end_date]
        : ["", ""];
  const suggestedName =
    mode === "month"
      ? suggestedMonthName(month)
      : start && end
        ? `${start} to ${end}`
        : "";
  const name = customName ?? suggestedName;
  const [initialMonth] = useState(month);
  const dirty =
    !result &&
    (month !== initialMonth ||
      name !== suggestedName ||
      !!customStart ||
      !!customEnd ||
      !makeCurrent);
  const { requestClose, confirmation } = useDialogDraft(
    dirty,
    "the new schedule",
    () => onClose(result ? "draft" : null),
  );
  const parsedStart = parseLocalDate(start);
  const parsedEnd = parseLocalDate(end);
  const dayCount =
    parsedStart.ok && parsedEnd.ok
      ? localDateOrdinal(parsedEnd.value) -
        localDateOrdinal(parsedStart.value) +
        1
      : 0;
  const validRange = dayCount >= 1 && dayCount <= 370;
  // Re-entering a range after editing a date must wait for a fresh read,
  // even if it matches the last completed request.
  const readiness = useAsyncQuery(
    validRange && !result ? start + "/" + end : null,
    async () => commandOutcome(await getGenerationReadiness(start, end)),
    250,
  );
  useOtherScreenChanges(readiness.reload);
  const shownReadiness = validRange && !readiness.error ? readiness.data : null;
  const readinessStale = shownReadiness !== null && readiness.loading;
  const shownReady = shownReadiness?.data;
  const ready = readiness.currentData?.data;
  // Bring a failure into view; it renders below the form.
  useEffect(() => {
    if (!fatal && !message) return;
    scrollIntoViewGently(outcome.current);
  }, [fatal, message]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !ready || !name.trim() || !validRange) return;
    submitting.current = true;
    setBusy(true);
    setFatal(null);
    setMessage("");
    setResult(null);
    setWarningPage(0);
    try {
      const outcome = commandOutcome(
        await generateSchedule({
          name,
          start_date: start,
          end_date: end,
          make_current: makeCurrent,
          expected_current_setting_revision: makeCurrent
            ? ready.current_setting_revision
            : null,
        }),
      );
      if (!mounted.current) return;
      if (outcome.error) {
        setFatal(outcome.error);
        readiness.reload();
      } else {
        setResult(outcome.data);
        onCreated(outcome.data);
        queueMicrotask(() => titleRef.current?.focus());
      }
    } catch (error) {
      if (mounted.current) {
        setMessage(errorText(error));
        readiness.reload();
      }
    } finally {
      submitting.current = false;
      if (mounted.current) {
        setBusy(false);
      }
    }
  }
  const details = useMemo(
    () =>
      result?.details_truncated
        ? result.warnings.filter(
            (w) => w.code !== "generation_warning_output_limit_exceeded",
          )
        : (result?.warnings ?? []),
    [result],
  );
  const pageCount = Math.ceil(details.length / 50);
  useAnnouncement(
    busy ? "Building and saving the draft… Keep this window open." : null,
  );
  useAnnouncement(fatal?.message, "assertive", fatal);
  useAnnouncement(message || null, "assertive");
  useAnnouncement(
    result
      ? `${result.schedule.name} was saved and is open behind this dialog.${
          result.made_current
            ? " It is now your current schedule."
            : " Your current schedule selection is unchanged."
        }${
          result.details_truncated
            ? ` Details are available for ${details.length.toLocaleString()} of ${result.total_warning_count.toLocaleString()} warnings.`
            : ""
        }`
      : null,
    "polite",
    result,
  );
  function applyPreset(preset: "next_month" | "2w" | "4w") {
    if (preset === "next_month") {
      const now = new Date();
      setMode("month");
      // Day 1 of the following month; the Date constructor rolls December over.
      setMonth(
        currentLocalCalendarMonth(
          new Date(now.getFullYear(), now.getMonth() + 1, 1),
        ),
      );
      return;
    }
    const today = localToday();
    const last = moveDate(today, preset === "2w" ? 13 : 27);
    if (!last) return;
    setMode("custom");
    setCustomStart(today);
    setCustomEnd(last);
  }

  return (
    <ModalDialog
      className="dialog gen-dialog"
      aria-labelledby="gen-title"
      busy={busy}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      <div className="gen-studio-shell">
        <div className="gen-studio-head">
          <div>
            <h2 id="gen-title" ref={titleRef} tabIndex={-1}>
              {result ? "Draft created" : "Generate a draft"}
            </h2>
            {!result && (
              <p className="fine-print" style={{ margin: "2px 0 0" }}>
                Review coverage and staffing capacity before creating
                assignments.
              </p>
            )}
          </div>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={busy}
            onClick={requestClose}
          >
            Close
          </button>
        </div>
        <div className="gen-studio-body">
          {result ? (
            <section className="gen-result" aria-label="Generation result">
              <div className="notice notice-success">
                <p>
                  <strong>{result.schedule.name}</strong> was saved and is open
                  behind this dialog.
                  {result.made_current
                    ? " It is now your current schedule."
                    : " Your current schedule selection is unchanged."}
                </p>
              </div>
              <div className="kpi-strip">
                <div className="kpi-tile">
                  <span className="kpi-label">Shifts</span>
                  <strong className="kpi-value">
                    {result.assignment_count}
                  </strong>
                </div>
                <div className="kpi-tile is-ok">
                  <span className="kpi-label">Assigned</span>
                  <strong className="kpi-value">{result.assigned_count}</strong>
                </div>
                <div
                  className={`kpi-tile${result.open_count > 0 ? " is-warn" : ""}`}
                >
                  <span className="kpi-label">Open</span>
                  <strong className="kpi-value">{result.open_count}</strong>
                </div>
                <div
                  className={`kpi-tile${result.total_warning_count > 0 ? " is-warn" : ""}`}
                >
                  <span className="kpi-label">Warnings</span>
                  <strong className="kpi-value">
                    {result.total_warning_count}
                  </strong>
                </div>
              </div>
              {result.details_truncated && (
                <p className="notice notice-error">
                  Details are available for {details.length.toLocaleString()} of{" "}
                  {result.total_warning_count.toLocaleString()} warnings. All
                  shift assignments were saved. Open Issues to check the current
                  schedule.
                </p>
              )}
              <p className="fine-print">
                These notes explain choices made while building the draft. Open
                Issues to check the schedule against your current rules.
              </p>
              {result.total_warning_count > 0 && (
                <div className="gen-warnings">
                  <h3>Warning summary</h3>
                  <ul className="ruled-list gen-warning-counts">
                    {Object.entries(result.warning_counts).map(
                      ([code, count]) => (
                        <li key={code}>
                          <span>
                            {warningLabels[code as keyof typeof warningLabels]}
                          </span>{" "}
                          <span className="display">{count}</span>
                        </li>
                      ),
                    )}
                  </ul>
                  {(() => {
                    const reasons = new Map<string, number>();
                    for (const w of details) {
                      const ex = w.context.facts?.exclusion_counts;
                      if (ex && typeof ex === "object" && !Array.isArray(ex)) {
                        for (const [k, v] of Object.entries(ex)) {
                          if (typeof v === "number" && v > 0) {
                            reasons.set(k, (reasons.get(k) ?? 0) + v);
                          }
                        }
                      }
                    }
                    const ranked = [...reasons.entries()]
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 5);
                    if (ranked.length === 0) return null;
                    return (
                      <div style={{ marginTop: 10 }}>
                        <div
                          className="fine-print"
                          style={{ fontWeight: 700, marginBottom: 4 }}
                        >
                          Top reasons candidates were excluded
                        </div>
                        <ul className="ruled-list gen-warning-counts">
                          {ranked.map(([code, total]) => (
                            <li key={code}>
                              <span>
                                {exclusionLabels[code] ??
                                  code.replaceAll("_", " ")}
                              </span>
                              <span className="display">{total}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })()}
                  <details>
                    <summary>Warning details ({details.length})</summary>
                    <ul className="finding-list is-warning">
                      {details
                        .slice(warningPage * 50, (warningPage + 1) * 50)
                        .map((warning) => (
                          <WarningDetail
                            key={warning.warning_id}
                            warning={warning}
                          />
                        ))}
                    </ul>
                    {pageCount > 1 && (
                      <div className="cluster gen-pager">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={warningPage === 0}
                          onClick={() => setWarningPage((v) => v - 1)}
                        >
                          Previous
                        </button>
                        <span className="muted">
                          Page{" "}
                          <span className="display">{warningPage + 1}</span> of{" "}
                          <span className="display">{pageCount}</span>
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={warningPage + 1 >= pageCount}
                          onClick={() => setWarningPage((v) => v + 1)}
                        >
                          Next
                        </button>
                      </div>
                    )}
                  </details>
                </div>
              )}
            </section>
          ) : (
            <form
              id="gen-form"
              className="gen-layout"
              onSubmit={(event) => void submit(event)}
              aria-busy={busy}
            >
              <div className="gen-form">
                <fieldset disabled={busy}>
                  <legend className="visually-hidden">Draft details</legend>
                  <div className="stack gen-fields">
                    <RecordNameField
                      label="Schedule name"
                      autoFocus
                      value={name}
                      onChange={setCustomName}
                      placeholder="e.g., May 2026"
                    />
                    <div className="gen-mode">
                      <span className="gen-mode-label" id="gen-mode-label">
                        Dates
                      </span>
                      <div
                        className="segmented"
                        role="group"
                        aria-labelledby="gen-mode-label"
                      >
                        {(
                          [
                            ["month", "Calendar month"],
                            ["custom", "Custom range"],
                          ] as const
                        ).map(([value, text]) => (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={mode === value}
                            onClick={() => {
                              setMode(value);
                              if (
                                value === "custom" &&
                                !customStart &&
                                !customEnd &&
                                monthRange.ok
                              ) {
                                setCustomStart(monthRange.value.start_date);
                                setCustomEnd(monthRange.value.end_date);
                              }
                            }}
                          >
                            {text}
                          </button>
                        ))}
                      </div>
                      <div className="gen-presets pill-row">
                        <span className="fine-print">Quick fill:</span>
                        <button
                          type="button"
                          className="pill"
                          onClick={() => applyPreset("next_month")}
                        >
                          Next month
                        </button>
                        <button
                          type="button"
                          className="pill"
                          onClick={() => applyPreset("2w")}
                        >
                          Next 2 weeks
                        </button>
                        <button
                          type="button"
                          className="pill"
                          onClick={() => applyPreset("4w")}
                        >
                          Next 4 weeks
                        </button>
                      </div>
                    </div>
                    {mode === "month" ? (
                      <label className="gen-month">
                        Calendar month
                        <input
                          type="month"
                          min="0001-01"
                          max="9999-12"
                          required
                          value={month}
                          onChange={(event) => setMonth(event.target.value)}
                        />
                      </label>
                    ) : (
                      <div className="fields-2">
                        <label>
                          Start date
                          <input
                            type="date"
                            min="0001-01-01"
                            max="9999-12-31"
                            required
                            value={customStart}
                            onChange={(event) =>
                              setCustomStart(event.target.value)
                            }
                          />
                        </label>
                        <label>
                          End date
                          <input
                            type="date"
                            min="0001-01-01"
                            max="9999-12-31"
                            required
                            value={customEnd}
                            onChange={(event) =>
                              setCustomEnd(event.target.value)
                            }
                          />
                        </label>
                      </div>
                    )}
                    <p className="gen-range" aria-live="polite">
                      Date range:{" "}
                      <strong className="display">
                        {start ? displayLocalDate(start) : "Choose a start"} –{" "}
                        {end ? displayLocalDate(end) : "Choose an end"}
                      </strong>
                      {validRange ? (
                        <>
                          {" "}
                          (<strong className="display">{dayCount}</strong>{" "}
                          {dayCount === 1 ? "day" : "days"})
                        </>
                      ) : (
                        ". Choose dates spanning 1–370 days."
                      )}
                    </p>
                    <div className="fluent-row gen-current-toggle">
                      <div>
                        <strong id="gen-current-label">
                          Make this my current schedule
                        </strong>
                        <span className="fine-print">
                          Opens this draft by default on the Schedule board.
                        </span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={makeCurrent}
                        aria-labelledby="gen-current-label"
                        className="fluent-switch"
                        onClick={() => setMakeCurrent((v) => !v)}
                      />
                    </div>
                    {hasUnsavedNotes && (
                      <div className="notice notice-warn">
                        <label className="choice-line">
                          <input type="checkbox" required />
                          <span>
                            Discard unsaved shift notes on the open schedule
                            when the new draft opens
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                </fieldset>
                {busy && (
                  <p className="status-line">
                    Building and saving the draft… Keep this window open.
                  </p>
                )}
                <div ref={outcome} className="gen-outcome">
                  {fatal && <FatalDetails error={fatal} />}
                  {message && <p className="notice notice-error">{message}</p>}
                </div>
              </div>
              <div className="gen-readiness panel-quiet" aria-live="polite">
                <div className="gen-readiness-header">
                  <h3>Readiness</h3>
                  {readinessStale && (
                    <span className="fine-print">Rechecking…</span>
                  )}
                </div>
                {readiness.loading && !shownReadiness && (
                  <p className="status-line">
                    Checking settings, coverage, holidays and employee rules…
                  </p>
                )}
                {!validRange && (
                  <p className="muted">
                    Choose a valid range to check readiness.
                  </p>
                )}
                <div
                  className={readinessStale ? "is-refreshing" : undefined}
                  inert={readinessStale || busy}
                  aria-busy={readinessStale || busy}
                >
                  {shownReadiness?.error && (
                    <FatalDetails error={shownReadiness.error} />
                  )}
                  {readiness.error && (
                    <LoadError
                      message={readiness.error}
                      onRetry={readiness.reload}
                    />
                  )}
                  {shownReady &&
                    (() => {
                      const peak = shownReady.capacity.peak;
                      const staff = shownReady.active_employee_count;
                      const hasGap =
                        shownReady.capacity.gaps.length > 0 ||
                        shownReady.capacity.daily_shortfalls.length > 0;
                      const blockedAnchor =
                        shownReady.two_week_anchor_required &&
                        !shownReady.two_week_anchor_date;
                      const noSlots = shownReady.planned_slot_count === 0;
                      const verdictTone =
                        blockedAnchor || noSlots
                          ? "is-danger"
                          : hasGap
                            ? "is-warn"
                            : "is-ok";
                      const verdictLabel =
                        blockedAnchor || noSlots
                          ? "Action needed"
                          : hasGap
                            ? "Ready with shortages"
                            : "Ready to generate";
                      const capRatio =
                        peak > 0
                          ? Math.min(100, Math.round((staff / peak) * 100))
                          : 100;
                      return (
                        <>
                          <div className={`gen-verdict-banner ${verdictTone}`}>
                            <div className="gen-verdict-top">
                              <strong>{verdictLabel}</strong>
                              <span className="display">
                                {shownReady.planned_slot_count}{" "}
                                {shownReady.planned_slot_count === 1
                                  ? "shift"
                                  : "shifts"}{" "}
                                ·{" "}
                                {formatHours(shownReady.capacity.paid_minutes)}
                              </span>
                            </div>
                            <div className="gen-cap-meter">
                              <div className="gen-cap-meta">
                                <span>Peak demand vs. active staff</span>
                                <strong className="display">
                                  {peak} peak / {staff} staff
                                </strong>
                              </div>
                              <div className="gen-cap-track" aria-hidden="true">
                                <span
                                  className={`gen-cap-fill${peak > staff ? " is-short" : ""}`}
                                  style={{ width: `${capRatio}%` }}
                                />
                              </div>
                            </div>
                          </div>
                          <ul className="gen-checklist">
                            <li>
                              <div className="gen-check-head">
                                <h4>Coverage templates</h4>
                                {shownReady.planned_slot_count > 0 ? (
                                  <span className="tag tag-ok">Configured</span>
                                ) : (
                                  <span className="tag tag-warn">No slots</span>
                                )}
                              </div>
                              <Link
                                className="gen-check-link"
                                to="/positions-coverage"
                              >
                                Positions &amp; coverage
                              </Link>
                              {shownReady.adjusted_dates.length > 0 && (
                                <details className="gen-check-detail">
                                  <summary>
                                    Date exceptions applied (
                                    {shownReady.adjusted_dates.length})
                                  </summary>
                                  <div className="gen-gap-list cluster">
                                    {shownReady.adjusted_dates.map((date) => (
                                      <Link
                                        className="gen-check-link"
                                        key={date}
                                        to={`/positions-coverage?date=${date}`}
                                      >
                                        {displayLocalDate(date)}
                                      </Link>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </li>
                            <CapacityReview ready={shownReady} />
                            {shownReady.two_week_anchor_required && (
                              <li>
                                <div className="gen-check-head">
                                  <h4>Two-week pay period start</h4>
                                  {shownReady.two_week_anchor_date ? (
                                    <span className="tag tag-ok">Set</span>
                                  ) : (
                                    <span className="tag tag-warn">
                                      Not set
                                    </span>
                                  )}
                                </div>
                                <p className="gen-check-detail">
                                  {shownReady.two_week_anchor_date ? (
                                    <>
                                      Starts on{" "}
                                      <span className="display">
                                        {displayLocalDate(
                                          shownReady.two_week_anchor_date,
                                        )}
                                      </span>
                                      .
                                    </>
                                  ) : (
                                    "Not configured yet."
                                  )}
                                </p>
                                <Link
                                  className="gen-check-link"
                                  to="/settings?tab=rules"
                                >
                                  Settings
                                </Link>
                              </li>
                            )}
                            <li>
                              <div className="gen-check-head">
                                <h4>Minimum periods</h4>
                                {shownReady.partial_minimum_periods.length >
                                0 ? (
                                  <span className="tag tag-warn">Partial</span>
                                ) : (
                                  <span className="tag tag-ok">Complete</span>
                                )}
                              </div>
                              <PartialPeriods
                                periods={shownReady.partial_minimum_periods}
                              />
                            </li>
                          </ul>
                        </>
                      );
                    })()}
                </div>
              </div>
            </form>
          )}
          {!result && (
            <div className="gen-scope">
              <HowItWorks label="How draft generation works">
                <p>
                  Hours, minimums, maximums, and overtime count only this
                  schedule, not other schedules or external payroll systems. If
                  minimum targets exceed available shifts, some targets may
                  remain unmet.
                </p>
                <p>
                  Overlap, rest, recovery, and consecutive-day checks evaluate
                  shifts inside these dates using scheduled clock time (with no
                  daylight-saving adjustment).
                </p>
                <p>
                  Automatic drafting never schedules two shifts on the same day,
                  violates minimum rest or recovery settings, or exceeds
                  consecutive workday limits. Any shift that cannot be filled
                  within those rules stays open so you can review and assign it
                  manually.
                </p>
              </HowItWorks>
            </div>
          )}
        </div>
        <div className="gen-studio-footer">
          <span className="fine-print">
            {result
              ? `${result.assigned_count} assigned · ${result.open_count} open`
              : shownReady
                ? `${shownReady.planned_slot_count} ${shownReady.planned_slot_count === 1 ? "shift" : "shifts"} · Saves as a draft (does not publish)`
                : "Saves as a draft (does not publish)"}
          </span>
          <div className="cluster">
            {result ? (
              <>
                <button
                  type="button"
                  className="btn"
                  aria-haspopup="dialog"
                  onClick={() => onClose("issues")}
                >
                  Show issues
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onClose("draft")}
                >
                  Open draft
                </button>
              </>
            ) : (
              <>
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
                  form="gen-form"
                  className="btn btn-primary"
                  disabled={busy || !ready || !name.trim() || !validRange}
                >
                  {busy ? "Generating…" : "Generate draft"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}
