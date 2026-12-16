import { useEffect, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { DirtyBar } from "../components/DirtyBar";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { desktopInvoke } from "../lib/ipc";
import { formatHours } from "../lib/duration";
import { moveDate, parseLocalDate } from "../lib/localDate";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";

interface Day {
  date: string;
  template: string;
  holiday: string | null;
  custom: boolean;
  stale_changes: Record<string, number>;
  saved_dates: string[];
  version: string;
  changes: Record<string, number>;
  lines: {
    id: string;
    position: string;
    shift: string;
    start_time: string;
    end_time: string;
    start_offset: number;
    end_offset: number;
    paid_minutes: number;
    base_count: number;
  }[];
}

export function DateCoverage({
  initialDate,
  edits,
  onSavingChange,
}: {
  initialDate: string | null;
  edits: DraftSwitch;
  onSavingChange: (saving: boolean) => void;
}) {
  const today = useLocalToday();
  const [date, setDate] = useState(
    initialDate && parseLocalDate(initialDate).ok ? initialDate : today,
  );
  const parsed = parseLocalDate(date);
  const query = useCommandQuery(parsed.ok ? date : null, () =>
    desktopInvoke<Day>("get_date_coverage", { date }),
  );
  const mutation = useRecordMutation(onSavingChange);
  // A save remounts the editor, so focus its heading once the reload ends.
  const heading = useRef<HTMLHeadingElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (query.loading || !refocus.current) return;
    refocus.current = false;
    heading.current?.focus();
  }, [query.loading]);
  useOtherScreenChanges(() => {
    if (!edits.dirty) query.reload();
  });
  const day = parsed.ok && !query.stale && !query.error ? query.data : null;
  function choose(next: string) {
    if (next === date) return;
    edits.change(() => {
      mutation.setFeedback(null);
      setDate(next);
    });
  }
  const previous = moveDate(date, -1),
    next = moveDate(date, 1);
  function save(changes: Record<string, number>) {
    if (!day) return;
    void mutation.run(
      () =>
        desktopInvoke<null>("update_date_coverage", {
          request: { date, version: day.version, changes },
        }),
      {
        success: Object.keys(changes).length
          ? "Coverage saved for " + date + "."
          : "Default restored for " + date + ".",
        onSuccess: () => {
          refocus.current = true;
          query.reload();
        },
      },
    );
  }
  return (
    <div className="stack">
      <div className="toolbar">
        <label>
          Operational date
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={date}
            disabled={mutation.busy}
            onChange={(e) => choose(e.target.value)}
          />
        </label>
        <div className="cluster">
          <button
            className="btn"
            disabled={!previous || mutation.busy}
            onClick={() => choose(previous)}
          >
            Previous day
          </button>
          <button
            className="btn"
            disabled={!next || mutation.busy}
            onClick={() => choose(next)}
          >
            Next day
          </button>
          <button
            className="btn"
            disabled={date === today || mutation.busy}
            onClick={() => choose(today)}
          >
            Today
          </button>
        </div>
        {!!query.data?.saved_dates.length && (
          <label>
            Saved exceptions
            <select
              value={query.data.saved_dates.includes(date) ? date : ""}
              disabled={mutation.busy}
              onChange={(e) => choose(e.target.value)}
            >
              <option disabled value="">
                Choose a date
              </option>
              {query.data.saved_dates.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <RecordFeedback
        feedback={mutation.feedback}
        busy={mutation.busy}
        onReload={() => {
          mutation.setFeedback(null);
          query.reload();
        }}
      />
      {query.error && (
        <>
          <LoadError message={query.error} onRetry={query.reload} />
          <Link to="/holidays">Review holidays</Link>
        </>
      )}
      {!parsed.ok ? (
        <p>Choose a date to see its coverage.</p>
      ) : day ? (
        <DayEditor
          key={day.date + day.version}
          day={day}
          edits={edits}
          busy={mutation.busy}
          refreshing={query.loading}
          headingRef={heading}
          save={save}
          clearFeedback={() => mutation.setFeedback(null)}
        />
      ) : (
        query.loading && <p role="status">Resolving coverage…</p>
      )}
    </div>
  );
}

function DayEditor({
  day,
  edits,
  busy,
  refreshing,
  headingRef,
  save,
  clearFeedback,
}: {
  day: Day;
  edits: DraftSwitch;
  busy: boolean;
  /** A same-date reload keeps this editor visible but inert. */
  refreshing: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  save: (changes: Record<string, number>) => void;
  clearFeedback: () => void;
}) {
  const initial = day.lines.map((line) =>
    String(day.changes[line.id] ?? line.base_count),
  );
  const [values, setValues] = useGuardedDraft(initial, edits);
  const [confirm, setConfirm] = useState<"reset" | "outdated" | null>(null);
  const [changesOnly, setChangesOnly] = useState(false);
  // A multi-digit edit can temporarily equal the default (e.g. 1 → 12).
  const [editing, setEditing] = useState<number | null>(null);
  const outdated = Object.keys(day.stale_changes).length;
  const stale = outdated > 0;
  const saved = Object.keys(day.changes).length + outdated;
  let missing = outdated;
  const changes: Record<string, number> = {};
  let total = 0,
    minutes = 0;
  let valid = true;
  const items = [];
  for (const [i, line] of day.lines.entries()) {
    const value = values[i] ?? "";
    const count = Number(value);
    const invalid = !/^\d{1,3}$/.test(value) || count > 100;
    if (invalid) valid = false;
    total += count;
    minutes += count * line.paid_minutes;
    // Keep invalid input visible even when it converts to the default count.
    const changed = invalid || count !== line.base_count;
    if (Object.hasOwn(day.stale_changes, line.id)) missing--;
    if (changed) changes[line.id] = count;
    items.push({ line, i, changed, invalid, parsed: invalid ? null : count });
  }
  function edit(index: number, value: string) {
    clearFeedback();
    setValues((old) => old.map((v, i) => (i === index ? value : v)));
  }
  function discard() {
    setValues(initial);
    clearFeedback();
  }
  const count = Object.keys(changes).length;
  return (
    <section
      className={`stack${refreshing ? " is-refreshing" : ""}`}
      inert={refreshing}
      aria-busy={refreshing}
      aria-label="Coverage for one date"
    >
      {!stale && (
        <DirtyBar
          dirty={edits.dirty}
          busy={busy}
          saveLabel={`Save for ${day.date}`}
          saveDisabled={!valid || !total}
          onSave={() => save(changes)}
          onDiscard={discard}
        />
      )}
      <div className="cluster">
        <h3 ref={headingRef} tabIndex={-1} className="pc-title">
          {day.template}
        </h3>
        <span className="tag">
          {day.custom ? "Custom holiday coverage" : "Weekday default"}
        </span>
        {day.holiday && <strong>{day.holiday}</strong>}
        {saved > 0 && <span className="tag tag-warn">Date exception</span>}
      </div>
      <p className="field-help">
        Only new drafts and week copies use these counts. Existing rosters and
        recurring templates stay unchanged. Enter 0 to omit a shift on this
        date.
      </p>
      {stale && (
        <p className="notice notice-warn" role="alert">
          The shift, template or holiday changed. The table previews coverage
          after clearing {outdated} outdated{" "}
          {outdated === 1 ? "count" : "counts"}.
          {missing > 0 &&
            ` ${missing} ${missing === 1 ? "shift is" : "shifts are"} no longer on this template.`}{" "}
          Review these changes before generating a draft.
        </p>
      )}
      <div className="cluster">
        <strong aria-live="polite">
          {valid
            ? `${total} required ${total === 1 ? "shift" : "shifts"} · ${formatHours(minutes)} paid`
            : "Enter whole numbers from 0 to 100."}
        </strong>
        {!stale && (
          <label className="choice-line">
            <input
              type="checkbox"
              checked={changesOnly}
              onChange={(e) => setChangesOnly(e.target.checked)}
            />
            Show only changes ({count})
          </label>
        )}
      </div>
      {day.lines.length === 0 ? (
        <p>Add shifts to this template before editing by date.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Position</th>
                <th scope="col">Shift</th>
                <th scope="col">Default</th>
                <th scope="col">{day.date}</th>
                <th scope="col">{stale ? "Previously saved" : "Change"}</th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ line, i, changed, invalid, parsed }) =>
                changesOnly && !changed && editing !== i ? null : (
                  <tr
                    key={line.id}
                    className={
                      changed && !stale ? "date-row-changed" : undefined
                    }
                  >
                    <th scope="row">{line.position}</th>
                    <td>
                      <div className="date-shift-cell">
                        <strong>{line.shift}</strong>
                        <div className="fine-print display">
                          {line.start_time}–{line.end_time}
                          {line.start_offset
                            ? " · +1d start"
                            : line.end_offset
                              ? " · ☾ overnight"
                              : ""}
                        </div>
                      </div>
                    </td>
                    <td className="display">{line.base_count}</td>
                    <td>
                      <div className="date-stepper">
                        <button
                          type="button"
                          className="cov-step-btn"
                          disabled={
                            busy || stale || (parsed !== null && parsed <= 0)
                          }
                          aria-label={`Decrease ${line.position} ${line.shift} count on ${day.date}`}
                          onClick={() =>
                            edit(
                              i,
                              String(
                                Math.max(0, (parsed ?? line.base_count) - 1),
                              ),
                            )
                          }
                        >
                          −
                        </button>
                        <input
                          className="date-headcount"
                          aria-invalid={invalid}
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          required
                          aria-label={
                            line.position +
                            " " +
                            line.shift +
                            " required staff on " +
                            day.date
                          }
                          disabled={busy || stale}
                          value={values[i]}
                          onFocus={() => setEditing(i)}
                          onBlur={() => setEditing(null)}
                          onChange={(e) => edit(i, e.target.value)}
                        />
                        <button
                          type="button"
                          className="cov-step-btn"
                          disabled={
                            busy || stale || (parsed !== null && parsed >= 100)
                          }
                          aria-label={`Increase ${line.position} ${line.shift} count on ${day.date}`}
                          onClick={() =>
                            edit(
                              i,
                              String(
                                Math.min(100, (parsed ?? line.base_count) + 1),
                              ),
                            )
                          }
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td>
                      {stale ? (
                        day.stale_changes[line.id] !== undefined ? (
                          `${day.stale_changes[line.id]} (outdated)`
                        ) : (
                          (day.changes[line.id] ?? "—")
                        )
                      ) : changed ? (
                        <div className="cluster">
                          {parsed !== null && (
                            <span className="tag tag-warn display">
                              {line.base_count} → {parsed}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-quiet"
                            disabled={busy}
                            onClick={() => edit(i, String(line.base_count))}
                          >
                            Reset
                          </button>
                        </div>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
          {changesOnly && !count && editing === null && (
            <p className="summary-line date-empty-changes">
              No changes from the default.
            </p>
          )}
        </div>
      )}
      {valid && !total && day.lines.length > 0 && (
        <p className="notice notice-error" role="alert">
          Keep at least one required shift on this date.
        </p>
      )}
      <div className="cluster">
        {stale ? (
          count > 0 && (
            <button
              className="btn btn-primary"
              disabled={busy || !total}
              onClick={() => setConfirm("outdated")}
            >
              Clear outdated counts only…
            </button>
          )
        ) : (
          <button
            className="btn btn-primary"
            disabled={busy || !edits.dirty || !valid || !total}
            onClick={() => save(changes)}
          >
            Save for {day.date}
          </button>
        )}
        {edits.dirty && (
          <button className="btn" disabled={busy} onClick={discard}>
            Discard edits
          </button>
        )}
        {!!saved && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => setConfirm("reset")}
          >
            Restore default…
          </button>
        )}
      </div>
      {confirm && (
        <Confirmation
          title={
            confirm === "outdated"
              ? "Clear outdated counts?"
              : "Restore default coverage?"
          }
          busy={busy}
          onCancel={() => setConfirm(null)}
          confirmLabel={
            confirm === "outdated" ? "Clear outdated counts" : "Restore default"
          }
          onConfirm={() => {
            setConfirm(null);
            save(confirm === "outdated" ? day.changes : {});
          }}
        >
          {confirm === "outdated" ? (
            <p>
              Use the preview for {day.date}? This clears {outdated} outdated
              {outdated === 1 ? " count" : " counts"} and keeps {count}{" "}
              unchanged
              {count === 1 ? " exception" : " exceptions"}.
            </p>
          ) : (
            <p>
              Clear all saved changes and pending edits for {day.date} and use{" "}
              {day.template} again?
            </p>
          )}
        </Confirmation>
      )}
    </section>
  );
}
