import { TimeInput, StatusAndNotesFields } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useEffect, useId, useState, type RefObject } from "react";
import {
  restrictionKindLabels,
  timeOfDayLabels,
  type RestrictionData,
  type RestrictionKind,
} from "../lib/employees";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import { useRevealOnMount } from "../lib/reveal";
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";

function timeWindowBars(start: string | null, end: string | null) {
  if (!start || !end || start === end) return [];
  const s = parseLocalTime(start);
  const e = parseLocalTime(end);
  if (!s.ok || !e.ok) return [];
  const sm = localTimeMinutes(s.value);
  const em = localTimeMinutes(e.value);
  if (em > sm) {
    return [{ left: (sm / 1440) * 100, width: ((em - sm) / 1440) * 100 }];
  }
  return [
    { left: (sm / 1440) * 100, width: ((1440 - sm) / 1440) * 100 },
    { left: 0, width: (em / 1440) * 100 },
  ];
}

export function RestrictionForm({
  formRef,
  edits,
  initial,
  isNew = false,
  busy,
  onSave,
  onSaveMany,
  onCancel,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  edits: DraftSwitch;
  initial: RestrictionData;
  isNew?: boolean;
  busy: boolean;
  onSave: (data: RestrictionData) => void;
  onSaveMany?: ((items: readonly RestrictionData[]) => void) | undefined;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  const [selectedDays, setSelectedDays] = useState<readonly Weekday[]>(() => [
    initial.weekday ?? "monday",
  ]);
  const endHelpId = useId();
  const kindLabelId = useId();
  const shiftLabelId = useId();
  const dayLabelId = useId();
  useRevealOnMount(formRef);
  // Opening the form disables the button that opened it, so focus moves here.
  // The line above already scrolls to the form.
  useEffect(() => {
    formRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [formRef]);

  function changeKind(kind: RestrictionKind) {
    if (kind === data.restriction_kind) return;
    const byTime = kind === "recurring_day_time_block";
    setData((d) => ({
      ...d,
      restriction_kind: kind,
      time_of_day: byTime ? null : "day",
      weekday: byTime ? (selectedDays[0] ?? "monday") : null,
      start_time: byTime ? "0900" : null,
      end_time: byTime ? "1700" : null,
    }));
  }

  function toggleDay(day: Weekday) {
    if (!isNew || !onSaveMany) {
      setSelectedDays([day]);
      setData((d) => ({ ...d, weekday: day }));
      return;
    }
    const has = selectedDays.includes(day);
    if (has && selectedDays.length === 1) return;
    const next = has
      ? selectedDays.filter((d) => d !== day)
      : [...selectedDays, day];
    const ordered = mondayFirst.filter((d) => next.includes(d));
    setSelectedDays(ordered);
    setData((d) => ({ ...d, weekday: ordered[0] ?? "monday" }));
  }

  const bars = timeWindowBars(data.start_time, data.end_time);
  const recurring = data.restriction_kind === "recurring_day_time_block";
  const multiDay =
    isNew && recurring && !!onSaveMany && selectedDays.length > 1;

  return (
    <form
      ref={formRef}
      className="panel-quiet emp-restriction-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (multiDay && onSaveMany) {
          onSaveMany(selectedDays.map((day) => ({ ...data, weekday: day })));
        } else {
          onSave(data);
        }
      }}
    >
      <fieldset className="form-section" disabled={busy}>
        <legend>
          {isNew ? "New time restriction" : "Edit time restriction"}
        </legend>
        <div className="fields">
          <div className="field-group span-all">
            <span className="field-label" id={kindLabelId}>
              Restrict by
            </span>
            <div
              className="segmented"
              role="group"
              aria-labelledby={kindLabelId}
            >
              {(["time_of_day_block", "recurring_day_time_block"] as const).map(
                (kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={data.restriction_kind === kind}
                    onClick={() => changeKind(kind)}
                  >
                    {restrictionKindLabels[kind]}
                  </button>
                ),
              )}
            </div>
          </div>

          {!recurring ? (
            <div className="field-group span-all">
              <span className="field-label" id={shiftLabelId}>
                Shift type
              </span>
              <div
                className="segmented"
                role="group"
                aria-labelledby={shiftLabelId}
              >
                {(["day", "evening", "night"] as const).map((tod) => (
                  <button
                    key={tod}
                    type="button"
                    aria-pressed={(data.time_of_day ?? "day") === tod}
                    onClick={() => setData((d) => ({ ...d, time_of_day: tod }))}
                  >
                    {timeOfDayLabels[tod]}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="field-group span-all">
                <span className="field-label" id={dayLabelId}>
                  {isNew && onSaveMany
                    ? "Weekdays (pick one or more)"
                    : "Weekday"}
                </span>
                <div
                  className="weekday-choices"
                  role="group"
                  aria-labelledby={dayLabelId}
                >
                  {mondayFirst.map((day) => {
                    const active =
                      isNew && onSaveMany
                        ? selectedDays.includes(day)
                        : (data.weekday ?? "monday") === day;
                    return (
                      <button
                        key={day}
                        type="button"
                        className="btn btn-sm"
                        aria-pressed={active}
                        onClick={() => toggleDay(day)}
                      >
                        {weekdayLabels[day].slice(0, 3)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label>
                Start time
                <TimeInput
                  value={data.start_time}
                  showPresets
                  onChange={(time) =>
                    setData((d) => ({ ...d, start_time: time }))
                  }
                />
              </label>
              <div className="emp-field">
                <label>
                  End time
                  <TimeInput
                    value={data.end_time}
                    start={data.start_time}
                    describedBy={endHelpId}
                    showPresets
                    onChange={(time) =>
                      setData((d) => ({ ...d, end_time: time }))
                    }
                  />
                </label>
                <p id={endHelpId} className="field-help">
                  An end time before the start time ends the next day.
                </p>
              </div>
              {bars.length > 0 && (
                <div className="span-all emp-block-clock" aria-hidden="true">
                  <div className="emp-block-clock-track">
                    {bars.map((bar, i) => (
                      <span
                        key={i}
                        className="emp-block-clock-fill"
                        style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                      />
                    ))}
                  </div>
                  <div className="emp-block-clock-ticks">
                    <span>0000</span>
                    <span>0600</span>
                    <span>1200</span>
                    <span>1800</span>
                    <span>2400</span>
                  </div>
                </div>
              )}
            </>
          )}

          <StatusAndNotesFields
            value={data}
            rows={2}
            onChange={(patch) =>
              setData((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy
            ? "Saving…"
            : multiDay
              ? `Save ${selectedDays.length} restrictions`
              : "Save restriction"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => edits.change(onCancel)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
