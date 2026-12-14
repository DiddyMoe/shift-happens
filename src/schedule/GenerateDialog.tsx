import { MONTH_NAMES } from "../lib/calendar";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatHours } from "../lib/duration";
import { Link } from "react-router";
import { DirtySwitchDialog, HowItWorks, LoadError } from "../RecordControls";
import { trapDialogFocus } from "../lib/dialogFocus";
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
  addLocalDays,
  inclusiveEnd,
  localToday,
  calendarMonthRange,
  currentLocalCalendarMonth,
  displayLocalDate,
  formatLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";

function nextCalendarMonth(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!match) return ym;
  let year = Number(match[1]);
  let month = Number(match[2]) + 1;
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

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
      <strong>{gap.at.slice(0, 16).replace("T", " ")}</strong> · {gap.required}{" "}
      needed at once, at least {gap.required - staff} short.
      <div className="cluster">
        {gap.coverage_dates.map((date) => (
          <Link
            className="gen-check-link"
            key={date}
            to={`/positions-coverage?date=${date}`}
          >
            Review {date} coverage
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
                    {date}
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
function FatalDetails({ error }: { error: AppError }) {
  const c = error.context;
  return (
    <div className="notice notice-error" role="alert">
      <p>{error.message}</p>
      {c.key && <p>Setting or date: {c.key}</p>}
      {c.limit_kind && (
        <p>
          {c.limit_kind.replaceAll("_", " ")}:{" "}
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
          <span className="display">{slot.schedule_date}</span>, slot{" "}
          <span className="display">{slot.slot_index}</span>,{" "}
          <span className="display">
            {slot.actual_start.replace("T", " ")} –{" "}
            {slot.actual_end.replace("T", " ")}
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
          <details>
            <summary>Why candidates were excluded</summary>
            <ul className="bullets">
              {Object.entries(facts.exclusion_counts).map(([code, count]) => (
                <li key={code}>
                  {exclusionLabels[code] ?? code.replaceAll("_", " ")}:{" "}
                  <span className="display">{String(count)}</span>
                </li>
              ))}
            </ul>
          </details>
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
  const dialog = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [month, setMonth] = useState(currentLocalCalendarMonth);
  const [mode, setMode] = useState<"month" | "custom">("month");
  const [customName, setCustomName] = useState<string | null>(null);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [makeCurrent, setMakeCurrent] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [readiness, setReadiness] = useState<{
    key: string;
    data: GenerationReadiness | null;
    error: AppError | null;
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const outcome = useRef<HTMLDivElement>(null);
  const [fatal, setFatal] = useState<AppError | null>(null);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<GenerationResult | null>(null);
  const [warningPage, setWarningPage] = useState(0);
  const monthRange = calendarMonthRange(month);
  const start =
    mode === "month" && monthRange.ok
      ? monthRange.value.start_date
      : mode === "custom"
        ? customStart
        : "";
  const end =
    mode === "month" && monthRange.ok
      ? monthRange.value.end_date
      : mode === "custom"
        ? customEnd
        : "";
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
  const key = `${start}/${end}/${refresh}`;
  // Generation needs readiness for exactly this range and reload.
  const activeReadiness = readiness?.key === key ? readiness : null;
  const ready = activeReadiness?.data;
  // The last result stays on screen while a recheck runs, dimmed if it is
  // slow and inert so its fix links match what is shown.
  const shownReadiness = validRange ? readiness : null;
  const readinessStale =
    shownReadiness !== null && shownReadiness !== activeReadiness;
  const shownReady = shownReadiness?.data;
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  // Bring a failure into view; it renders below the form.
  useEffect(() => {
    if (!fatal && !message) return;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    outcome.current?.scrollIntoView({
      block: "nearest",
      behavior: reduce ? "auto" : "smooth",
    });
  }, [fatal, message]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let canceled = false;
    if (!validRange) return;
    // Readiness is a read-only preview. Generation repeats it in its committing view.
    const timer = window.setTimeout(() => {
      void getGenerationReadiness(start, end)
        .then((response) => {
          if (!canceled) {
            const outcome = commandOutcome(response);
            setReadiness({ key, ...outcome, message: "" });
          }
        })
        .catch((error: unknown) => {
          if (!canceled)
            setReadiness({
              key,
              data: null,
              error: null,
              message: errorText(error),
            });
        });
    }, 250);
    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [start, end, key, validRange]);
  async function submit(event: FormEvent<HTMLFormElement>) {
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
        setRefresh((v) => v + 1);
      } else {
        setResult(outcome.data);
        onCreated(outcome.data);
        queueMicrotask(() => titleRef.current?.focus());
      }
    } catch (error) {
      if (mounted.current) {
        setMessage(errorText(error));
        setRefresh((v) => v + 1);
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
  function applyPreset(preset: "next_month" | "2w" | "4w") {
    if (preset === "next_month") {
      const next = nextCalendarMonth(currentLocalCalendarMonth());
      setMode("month");
      setMonth(next);
      return;
    }
    const todayParsed = parseLocalDate(localToday());
    if (!todayParsed.ok) return;
    const span = preset === "2w" ? 13 : 27;
    const endRes = addLocalDays(todayParsed.value, span);
    if (!endRes.ok) return;
    const s = formatLocalDate(todayParsed.value);
    const e = formatLocalDate(endRes.value);
    setMode("custom");
    setCustomStart(s);
    setCustomEnd(e);
  }

  return (
    <dialog
      closedby="any"
      ref={dialog}
      className="dialog gen-dialog"
      aria-labelledby="gen-title"
      onKeyDown={trapDialogFocus}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) requestClose();
      }}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      <div className="detail-header" style={{ marginBottom: 14 }}>
        <h2 id="gen-title" ref={titleRef} tabIndex={-1}>
          {result ? "Draft created" : "Generate a draft"}
        </h2>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          disabled={busy}
          onClick={requestClose}
        >
          Close
        </button>
      </div>
      {result ? (
        <section className="gen-result" aria-label="Generation result">
          <div className="notice notice-success" role="status">
            <p>
              <strong>{result.schedule.name}</strong> was saved and is open
              behind this dialog.
              {result.made_current
                ? " It is now your current schedule."
                : " Your current schedule selection is unchanged."}
            </p>
            <dl className="counts">
              <div>
                <dt>shifts</dt>
                <dd>{result.assignment_count}</dd>
              </div>
              <div>
                <dt>assigned</dt>
                <dd>{result.assigned_count}</dd>
              </div>
              <div>
                <dt>open</dt>
                <dd>{result.open_count}</dd>
              </div>
              <div>
                <dt>warnings</dt>
                <dd>{result.total_warning_count}</dd>
              </div>
            </dl>
          </div>
          {result.details_truncated && (
            <p className="notice notice-error" role="alert">
              Details are available for {details.length.toLocaleString()} of{" "}
              {result.total_warning_count.toLocaleString()} warnings. All shift
              assignments were saved. Open Issues to check the current schedule.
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
                {Object.entries(result.warning_counts).map(([code, count]) => (
                  <li key={code}>
                    <span>
                      {warningLabels[code as keyof typeof warningLabels]}
                    </span>{" "}
                    <span className="display">{count}</span>
                  </li>
                ))}
              </ul>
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
                      Page <span className="display">{warningPage + 1}</span> of{" "}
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
                <label>
                  Schedule name
                  <input
                    required
                    autoFocus
                    value={name}
                    onChange={(event) => setCustomName(event.target.value)}
                    placeholder="e.g., May 2026"
                  />
                </label>
                <div className="gen-mode">
                  <span className="gen-mode-label" id="gen-mode-label">
                    Dates
                  </span>
                  <div className="cluster" style={{ gap: 6 }}>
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
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => applyPreset("next_month")}
                    >
                      Next month
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => applyPreset("2w")}
                    >
                      Next 2 weeks
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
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
                        onChange={(event) => setCustomStart(event.target.value)}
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
                        onChange={(event) => setCustomEnd(event.target.value)}
                      />
                    </label>
                  </div>
                )}
                <p className="gen-range" aria-live="polite">
                  Date range:{" "}
                  <strong className="display">
                    {start || "Choose a start"} – {end || "Choose an end"}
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
                <label>
                  <input
                    type="checkbox"
                    checked={makeCurrent}
                    onChange={(event) => setMakeCurrent(event.target.checked)}
                  />
                  Make this my current schedule
                </label>
                {hasUnsavedNotes && (
                  <label className="notice notice-warn">
                    <input type="checkbox" required />
                    Discard unsaved shift notes on the open schedule when the
                    new draft opens
                  </label>
                )}
              </div>
            </fieldset>
            {busy && (
              <p className="status-line" role="status">
                Building and saving the draft… Keep this window open.
              </p>
            )}
            <div ref={outcome} className="gen-outcome">
              {fatal && <FatalDetails error={fatal} />}
              {message && (
                <p className="notice notice-error" role="alert">
                  {message}
                </p>
              )}
            </div>
          </div>
          <div className="gen-readiness panel-quiet" aria-live="polite">
            <div className="gen-readiness-header">
              <h3>Readiness</h3>
              {readinessStale && (
                <span className="fine-print">Rechecking…</span>
              )}
            </div>
            {validRange && !shownReadiness && (
              <p className="status-line" role="status">
                Checking settings, coverage, holidays and employee rules…
              </p>
            )}
            {!validRange && (
              <p className="muted">Choose a valid range to check readiness.</p>
            )}
            <div
              className={readinessStale ? "is-refreshing" : undefined}
              inert={readinessStale || busy}
              aria-busy={readinessStale || busy}
            >
              {shownReadiness?.error && (
                <FatalDetails error={shownReadiness.error} />
              )}
              {shownReadiness?.message && (
                <LoadError
                  message={shownReadiness.message}
                  onRetry={() => setRefresh((v) => v + 1)}
                />
              )}
              {shownReady && (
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
                    <Link className="gen-check-link" to="/positions-coverage">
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
                              {date}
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
                          <span className="tag tag-warn">Not set</span>
                        )}
                      </div>
                      <p className="gen-check-detail">
                        {shownReady.two_week_anchor_date ? (
                          <>
                            Starts on{" "}
                            <span className="display">
                              {shownReady.two_week_anchor_date}
                            </span>
                            .
                          </>
                        ) : (
                          "Not configured yet."
                        )}
                      </p>
                      <Link className="gen-check-link" to="/settings?tab=rules">
                        Settings
                      </Link>
                    </li>
                  )}
                  <li>
                    <div className="gen-check-head">
                      <h4>Minimum periods</h4>
                      {shownReady.partial_minimum_periods.length > 0 ? (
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
              )}
            </div>
          </div>
        </form>
      )}
      {!result && (
        <div className="gen-scope">
          <HowItWorks label="How draft generation works">
            <p>
              Hours, minimums, maximums, and overtime count only this schedule—
              not other schedules or external payroll systems. If minimum
              targets exceed available shifts, some targets may remain unmet.
            </p>
            <p>
              Overlap, rest, recovery, and consecutive-day checks evaluate
              shifts inside these dates using scheduled clock time (with no
              daylight-saving adjustment).
            </p>
            <p>
              Automatic drafting never schedules two shifts on the same day,
              violates minimum rest or recovery settings, or exceeds consecutive
              workday limits. Any shift that cannot be filled within those rules
              stays open so you can review and assign it manually.
            </p>
          </HowItWorks>
        </div>
      )}
      <div className="dialog-actions">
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
    </dialog>
  );
}
