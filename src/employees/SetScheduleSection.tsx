import { useCommandQuery } from "../hooks/useCommandQuery";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { DirtyBar } from "../components/DirtyBar";
import { LoadError, RecordFeedback } from "../RecordControls";
import { weekdayNames } from "../lib/calendar";
import type { Employee } from "../lib/employees";
import { isActive, statusSuffix } from "../lib/records";
import {
  getSetSchedule,
  updateSetSchedule,
  type SetSchedule,
} from "../lib/setSchedules";
import { listShiftTemplates, type ShiftTemplate } from "../lib/shiftTemplates";

interface Draft {
  repeat_weeks: 1 | 2;
  days: readonly (string | null)[];
}

const templateLabel = (t: ShiftTemplate) => t.name + statusSuffix(t);

function setShiftCount({ days }: SetSchedule) {
  const count = days.filter(Boolean).length;
  return count === 0
    ? "Not set"
    : `${count} set ${count === 1 ? "shift" : "shifts"}`;
}

/** The employee's standing pattern: one shift or none for each weekday. */
export function SetScheduleSection({
  employee,
  edits,
}: {
  employee: Employee;
  edits: DraftSwitch;
}) {
  const saved = useCommandQuery(employee.id, () => getSetSchedule(employee.id));
  const templates = useCommandQuery("all", () => listShiftTemplates("all"));
  const mutation = useRecordMutation();
  useOtherScreenChanges(() => {
    templates.reload();
    if (!edits.dirty) saved.reload();
  });
  // Keep the last read while refreshing so an open draft stays mounted.
  const schedule = saved.stale ? null : saved.data;
  const error = saved.error || templates.error;
  return (
    <section>
      <header>
        <h3>Set schedule</h3>
        <span className="muted">{schedule && setShiftCount(schedule)}</span>
      </header>
      {error ? (
        <LoadError
          message={error}
          onRetry={() => {
            saved.reload();
            templates.reload();
          }}
        />
      ) : !schedule || !templates.data ? (
        <p role="status">Loading set schedule…</p>
      ) : (
        <SetScheduleForm
          // A new revision replaces the draft with what was saved.
          key={schedule.revision}
          employee={employee}
          saved={schedule}
          templates={templates.data}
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
                onSuccess: saved.reload,
              },
            )
          }
        />
      )}
      <RecordFeedback
        feedback={mutation.feedback}
        busy={mutation.busy}
        onReload={() => {
          mutation.setFeedback(null);
          saved.reload();
        }}
        reloadLabel="Reload the saved set schedule and discard edits"
      />
    </section>
  );
}

function SetScheduleForm({
  employee,
  saved,
  templates,
  edits,
  busy,
  onSave,
}: {
  employee: Employee;
  saved: SetSchedule;
  templates: readonly ShiftTemplate[];
  edits: DraftSwitch;
  busy: boolean;
  onSave: (draft: Draft) => void;
}) {
  const initial: Draft = { repeat_weeks: saved.repeat_weeks, days: saved.days };
  const [draft, setDraft] = useGuardedDraft(initial, edits);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const readOnly = employee.archived_at !== null;
  const byId = new Map(templates.map((t) => [t.id, t]));
  // Inactive shifts are listed only where the saved schedule still uses them.
  const choices = (current: string | null) =>
    templates.filter((t) => isActive(t) || t.id === current);
  function setRepeat(repeat_weeks: 1 | 2) {
    setDraft((d) => ({
      repeat_weeks,
      // Two weeks start as a copy of the one-week pattern.
      days: repeat_weeks === 2 ? [...d.days, ...d.days] : d.days.slice(0, 7),
    }));
  }
  function setDay(day: number, id: string) {
    setDraft((d) => ({
      ...d,
      days: d.days.map((value, i) => (i === day ? id || null : value)),
    }));
  }
  const weeks = draft.repeat_weeks === 2 ? [0, 1] : [0];
  return (
    <form
      className="set-schedule"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !busy) onSave(draft);
      }}
    >
      <DirtyBar
        dirty={dirty && !readOnly}
        busy={busy}
        saveLabel="Save set schedule"
        onDiscard={() => setDraft(initial)}
      />
      <p className="muted">
        Generation offers {employee.display_name} these shifts first. Time off,
        restrictions, and work rules still apply.
      </p>
      <label>
        Repeats
        <select
          value={draft.repeat_weeks}
          disabled={readOnly || busy}
          onChange={(e) => setRepeat(e.target.value === "2" ? 2 : 1)}
        >
          <option value={1}>Every week</option>
          <option value={2}>Every two weeks</option>
        </select>
      </label>
      {draft.repeat_weeks === 2 && (
        <p className="muted">
          Week 1 is the week that holds the two-week pay period start in
          Settings.
        </p>
      )}
      {weeks.map((week) => (
        <fieldset key={week} className="set-schedule-week">
          {weeks.length > 1 && <legend>Week {week + 1}</legend>}
          {weekdayNames.map((name, weekday) => {
            const day = week * 7 + weekday;
            const current = draft.days[day] ?? null;
            return (
              <label key={name}>
                {name}
                <select
                  value={current ?? ""}
                  disabled={readOnly || busy}
                  onChange={(e) => setDay(day, e.target.value)}
                >
                  <option value="">No set shift</option>
                  {current && !byId.has(current) && (
                    <option value={current}>Shift not found</option>
                  )}
                  {choices(current).map((t) => (
                    <option key={t.id} value={t.id}>
                      {templateLabel(t)}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </fieldset>
      ))}
      {!readOnly && dirty && (
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save set schedule"}
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            disabled={busy}
            onClick={() => setDraft(initial)}
          >
            Discard
          </button>
        </div>
      )}
      {readOnly && (
        <p className="muted">Archived employees can&rsquo;t be changed.</p>
      )}
    </form>
  );
}
