import { useEffect, useRef, type RefObject } from "react";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { DirtyBar } from "../components/DirtyBar";
import { LoadError, RecordFeedback } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayNames } from "../lib/calendar";
import { formatHours } from "../lib/duration";
import type { Employee } from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { isActive, statusSuffix } from "../lib/records";
import {
  getSetSchedule,
  updateSetSchedule,
  type SetSchedule,
} from "../lib/setSchedules";
import { listShiftTemplates, type ShiftTemplate } from "../lib/shiftTemplates";
import { timeOfDayClass } from "../lib/timeOfDay";
import {
  loadWeeklyUsage,
  type WeeklyUsage,
} from "../shift-templates/shiftUsage";
import { hoursSentence } from "./sentences";

interface Draft {
  repeat_weeks: 1 | 2;
  days: readonly (string | null)[];
}

const templateOptionLabel = (t: ShiftTemplate) =>
  `${t.name} (${t.start_time}–${t.end_time})${statusSuffix(t)}`;

/** The employee's standing pattern: one shift or none for each weekday. */
export function SetScheduleSection({
  employee,
  edits,
  workweekStart = "sunday",
}: {
  employee: Employee;
  edits: DraftSwitch;
  workweekStart?: Weekday;
}) {
  const saved = useCommandQuery(employee.id, () => getSetSchedule(employee.id));
  const templates = useCommandQuery("all", () => listShiftTemplates("all"));
  // It only picks the shift of the quick patterns, so the schedule can still be
  // edited when it can't be read.
  const usage = useAsyncQuery("usage", () =>
    loadWeeklyUsage().then(
      ({ shifts }) => shifts,
      (): WeeklyUsage["shifts"] => new Map(),
    ),
  );
  const mutation = useRecordMutation();
  // Reading back a save remounts the form and takes away the Save button, so
  // focus the heading afterwards.
  const heading = useRef<HTMLHeadingElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (saved.loading || templates.loading || usage.loading || !refocus.current)
      return;
    refocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body)
      heading.current?.focus({ preventScroll: true });
  }, [saved.loading, templates.loading, usage.loading]);
  function readBack() {
    refocus.current = true;
    saved.reload();
  }
  useOtherScreenChanges(() => {
    templates.reload();
    usage.reload();
    if (!edits.dirty) saved.reload();
  });
  // Keep the last read while refreshing so an open draft stays mounted.
  const schedule = saved.stale ? null : saved.data;
  const error = saved.error || templates.error;
  const loading = !error && (!schedule || !templates.data || !usage.data);
  useAnnouncement(loading ? "Loading set schedule…" : null);
  return (
    <section>
      {error ? (
        <>
          <header>
            <h3 ref={heading} tabIndex={-1}>
              Set schedule
            </h3>
          </header>
          <LoadError
            message={error}
            onRetry={() => {
              readBack();
              templates.reload();
            }}
          />
        </>
      ) : !schedule || !templates.data || !usage.data ? (
        <>
          <header>
            <h3 ref={heading} tabIndex={-1}>
              Set schedule
            </h3>
          </header>
          <p>Loading set schedule…</p>
        </>
      ) : (
        <SetScheduleForm
          // A new revision replaces the draft with what was saved.
          key={schedule.revision}
          headingRef={heading}
          employee={employee}
          saved={schedule}
          templates={templates.data}
          usage={usage.data}
          workweekStart={workweekStart}
          edits={edits}
          // Stay busy until the saved revision has been read back.
          busy={mutation.busy || saved.loading}
          onSave={(draft) =>
            void mutation.run(
              () =>
                updateSetSchedule(
                  employee.id,
                  schedule.revision,
                  draft.repeat_weeks,
                  draft.days,
                ),
              {
                success: draft.days.some(Boolean)
                  ? "Set schedule saved."
                  : "Set schedule removed.",
                onSuccess: readBack,
              },
            )
          }
          onNothingToSave={() => {
            mutation.setFeedback({
              message: "No changes to save.",
              stale: false,
              failed: false,
            });
            readBack();
          }}
        />
      )}
      <RecordFeedback
        feedback={mutation.feedback}
        busy={mutation.busy}
        onReload={() => {
          mutation.setFeedback(null);
          readBack();
        }}
        reloadLabel="Reload the saved set schedule and discard edits"
      />
    </section>
  );
}

function SetScheduleForm({
  headingRef,
  employee,
  saved,
  templates,
  usage,
  workweekStart,
  edits,
  busy,
  onSave,
  onNothingToSave,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  employee: Employee;
  saved: SetSchedule;
  templates: readonly ShiftTemplate[];
  usage: WeeklyUsage["shifts"];
  workweekStart: Weekday;
  edits: DraftSwitch;
  busy: boolean;
  onSave: (draft: Draft) => void;
  onNothingToSave: () => void;
}) {
  const initial: Draft = { repeat_weeks: saved.repeat_weeks, days: saved.days };
  const [draft, setDraft] = useGuardedDraft(initial, edits);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const readOnly = employee.archived_at !== null;
  const byId = new Map(templates.map((t) => [t.id, t]));
  // Inactive shifts are listed only where the saved schedule still uses them.
  const choices = (current: string | null) =>
    templates.filter((t) => isActive(t) || t.id === current);

  // The week 2 that "Every week" took away, for going back to two weeks. Null
  // when it was no more than a copy of week 1.
  const droppedWeek2 = useRef<Draft["days"] | null>(null);

  function setRepeat(repeat_weeks: 1 | 2) {
    if (repeat_weeks === draft.repeat_weeks) return;
    const week1 = draft.days.slice(0, 7);
    if (repeat_weeks === 1) {
      const week2 = draft.days.slice(7);
      droppedWeek2.current = week2.some((id, day) => id !== week1[day])
        ? week2
        : null;
      setDraft({ repeat_weeks, days: week1 });
    } else {
      // Two weeks start as a copy of the one-week pattern.
      const week2 = droppedWeek2.current ?? week1;
      droppedWeek2.current = null;
      setDraft({ repeat_weeks, days: [...week1, ...week2] });
    }
  }
  /** Starts over from another pattern, without the week 2 of this one. */
  function replaceDraft(next: Draft) {
    droppedWeek2.current = null;
    setDraft(next);
  }
  function setDay(day: number, id: string) {
    setDraft((d) => ({
      ...d,
      days: d.days.map((value, i) => (i === day ? id || null : value)),
    }));
  }
  function copyWeek1To2() {
    setDraft((d) => ({
      ...d,
      days: [...d.days.slice(0, 7), ...d.days.slice(0, 7)],
    }));
  }
  function swapWeeks() {
    setDraft((d) => ({
      ...d,
      days: [...d.days.slice(7, 14), ...d.days.slice(0, 7)],
    }));
  }
  function clearAll() {
    replaceDraft({ ...draft, days: draft.days.map(() => null) });
  }

  const activeTemplates = templates.filter(isActive);
  const canWork: Record<ShiftTemplate["time_of_day"], boolean> = {
    day: employee.can_work_day_shift,
    evening: employee.can_work_evening_shift,
    night: employee.can_work_night_shift,
  };
  // The shift the weekly needs ask for most often. A set shift that is not
  // needed on a day does nothing, and the first by name may be a rare one.
  const perWeek = (t: ShiftTemplate) => usage.get(t.id)?.perWeek ?? 0;
  const workable = activeTemplates
    .filter(
      (t) =>
        canWork[t.time_of_day] &&
        (!t.is_night_shift || employee.can_work_night_shift),
    )
    .sort((a, b) => perWeek(b) - perWeek(a));
  const preferredTemplate =
    workable.find((t) => t.time_of_day === employee.preferred_time_of_day) ??
    workable[0] ??
    activeTemplates[0] ??
    null;

  function applyPreset(repeat_weeks: 1 | 2, dayIndexes: readonly number[]) {
    if (!preferredTemplate) return;
    const len = repeat_weeks * 7;
    const days: (string | null)[] = Array.from({ length: len }, (_, idx) =>
      dayIndexes.includes(idx) ? preferredTemplate.id : null,
    );
    replaceDraft({ repeat_weeks, days });
  }

  const weeks = draft.repeat_weeks === 2 ? [0, 1] : [0];
  const weekStats = weeks.map((week) => {
    const slice = draft.days.slice(week * 7, week * 7 + 7);
    let count = 0;
    let minutes = 0;
    for (const id of slice) {
      if (!id) continue;
      count += 1;
      minutes += byId.get(id)?.paid_minutes ?? 0;
    }
    return { count, minutes };
  });
  const totalShifts = weekStats.reduce((sum, w) => sum + w.count, 0);
  const totalMinutes = weekStats.reduce((sum, w) => sum + w.minutes, 0);

  const headerSummary =
    totalShifts === 0
      ? "Not set"
      : `${totalShifts} set ${totalShifts === 1 ? "shift" : "shifts"}, ${formatHours(totalMinutes)} ${draft.repeat_weeks === 2 ? "every two weeks" : "a week"}`;

  return (
    <>
      <header>
        <h3 ref={headingRef} tabIndex={-1}>
          Set schedule
        </h3>
        <span className="display set-schedule-summary">{headerSummary}</span>
      </header>
      <form
        className="set-schedule"
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty || busy) return;
          // With no shifts before or now, there is nothing to save.
          if (draft.days.some(Boolean) || saved.days.some(Boolean)) {
            onSave(draft);
          } else {
            replaceDraft(initial);
            onNothingToSave();
          }
        }}
      >
        <DirtyBar
          dirty={dirty && !readOnly}
          busy={busy}
          saveLabel="Save set schedule"
          onDiscard={() => replaceDraft(initial)}
        />
        <div className="set-schedule-intro">
          <p className="muted">
            A new draft gives {employee.display_name} these shifts first. Time
            off, restrictions and work rules still apply.
          </p>
          <span className="tag tag-muted">{hoursSentence(employee)}</span>
        </div>
        <div className="set-schedule-bar">
          <div
            className="segmented"
            role="group"
            aria-label="How often it repeats"
          >
            <button
              type="button"
              disabled={readOnly || busy}
              aria-pressed={draft.repeat_weeks === 1}
              onClick={() => setRepeat(1)}
            >
              Every week
            </button>
            <button
              type="button"
              disabled={readOnly || busy}
              aria-pressed={draft.repeat_weeks === 2}
              onClick={() => setRepeat(2)}
            >
              Every two weeks
            </button>
          </div>
          {!readOnly && (
            <div className="cluster" style={{ gap: 6 }}>
              {draft.repeat_weeks === 2 && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={copyWeek1To2}
                  >
                    Copy week 1 to week 2
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={swapWeeks}
                  >
                    Swap weeks
                  </button>
                </>
              )}
              {totalShifts > 0 && (
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  disabled={busy}
                  onClick={(event) => {
                    // This button goes away with the last shift.
                    focusNearestHeading(event);
                    clearAll();
                  }}
                >
                  Clear all
                </button>
              )}
            </div>
          )}
        </div>
        {!readOnly && preferredTemplate && (
          <div
            className="pill-row"
            role="group"
            aria-label="Common patterns"
            style={{ marginBottom: 8 }}
          >
            <span className="fine-print" style={{ alignSelf: "center" }}>
              Quick pattern ({preferredTemplate.name}):
            </span>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => applyPreset(1, [1, 2, 3])}
            >
              Mon–Wed
            </button>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => applyPreset(1, [4, 5, 6])}
            >
              Thu–Sat
            </button>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => applyPreset(2, [1, 2, 5, 6, 7, 10, 11])}
            >
              2-2-3 over two weeks
            </button>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => applyPreset(1, [1, 2, 3, 4])}
            >
              Mon–Thu
            </button>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => applyPreset(1, [1, 2, 3, 4, 5])}
            >
              Mon–Fri
            </button>
          </div>
        )}
        {draft.repeat_weeks === 2 && (
          <p className="field-help" style={{ margin: 0 }}>
            Week 1 is the week that holds the two-week pay period start in
            Rules.
          </p>
        )}
        {weeks.map((week) => {
          const stats = weekStats[week]!;
          return (
            <fieldset key={week} className="set-schedule-week-block">
              <legend className="set-schedule-week-head">
                <span className="set-schedule-week-label">
                  {weeks.length > 1 ? `Week ${week + 1}` : "Each week"}
                </span>
                <span className="display set-schedule-week-total">
                  {stats.count === 0
                    ? "Off"
                    : `${stats.count} ${stats.count === 1 ? "shift" : "shifts"} · ${formatHours(stats.minutes)}`}
                </span>
              </legend>
              <div className="set-schedule-strip">
                {Array.from(
                  { length: 7 },
                  (_, i) => (sundayFirst.indexOf(workweekStart) + i) % 7,
                ).map((weekday) => {
                  const name = weekdayNames[weekday]!;
                  const day = week * 7 + weekday;
                  const current = draft.days[day] ?? null;
                  const chosen = current ? (byId.get(current) ?? null) : null;
                  const isWeekend = weekday === 0 || weekday === 6;
                  return (
                    <div
                      key={name}
                      className={`set-day-card${chosen ? ` has-shift ${timeOfDayClass[chosen.is_night_shift ? "night" : chosen.time_of_day]}` : ""}${isWeekend ? " is-weekend" : ""}`}
                    >
                      <label className="set-day-label">
                        <span className="set-day-head">
                          <span className="set-day-name">
                            {shortWeekdays[weekday]}
                          </span>
                          {chosen && (
                            <span className="display set-day-hours">
                              {formatHours(chosen.paid_minutes)}
                            </span>
                          )}
                        </span>
                        <span className="set-day-clock">
                          {chosen
                            ? `${chosen.start_time}–${chosen.end_time}`
                            : current
                              ? "Missing shift"
                              : "Off"}
                        </span>
                        <select
                          aria-label={`${weeks.length > 1 ? `Week ${week + 1} ` : ""}${name}`}
                          value={current ?? ""}
                          disabled={readOnly || busy}
                          onChange={(e) => setDay(day, e.target.value)}
                        >
                          <option value="">Off</option>
                          {current && !byId.has(current) && (
                            <option value={current}>Shift not found</option>
                          )}
                          {choices(current).map((t) => (
                            <option key={t.id} value={t.id}>
                              {templateOptionLabel(t)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        {readOnly && (
          <p className="muted">Archived people can&rsquo;t be changed.</p>
        )}
      </form>
    </>
  );
}
