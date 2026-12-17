import { useEffect, useState, type RefObject } from "react";
import { RecordNameField, SaveStatusPill } from "../RecordControls";
import { DirtyBar } from "../components/DirtyBar";
import { RecordStatusTag } from "../components/RecordStatusTag";
import type { Feedback } from "../lib/recordFeedback";
import {
  TimeInput,
  NotesInput,
  ActiveStatusField,
  DisplayLabelField,
} from "../components/RecordFields";
import { formatHours, hoursText } from "../lib/duration";
import type { TimeOfDay } from "../lib/employees";
import type { ShiftTemplate, ShiftTemplateData } from "../lib/shiftTemplates";
import {
  LUNCH_THRESHOLD_MINUTES,
  UNPAID_LUNCH_MINUTES,
  previewShiftTime,
} from "../lib/shiftTime";
import { BoardColorField } from "./BoardColorField";
import { PaidTimePreview } from "./PaidTimePreview";
import { useAnnouncement } from "../lib/announce";

const NIGHT_MISMATCH =
  "Time of day is Night, but “Count as night shift” is off.";

const categories: readonly { value: TimeOfDay; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "evening", label: "Evening" },
  { value: "night", label: "Night" },
];
const lunchPolicy = `Shifts of ${hoursText(LUNCH_THRESHOLD_MINUTES)} hours or more include a ${formatHours(UNPAID_LUNCH_MINUTES)} unpaid lunch; shorter shifts have none.`;

export function ShiftTemplateForm({
  initial,
  row,
  busy,
  feedback,
  headingRef,
  onSave,
  onClose,
  onArchive,
  onDirtyChange,
  formRef,
}: {
  initial: ShiftTemplateData;
  row: ShiftTemplate | null;
  busy: boolean;
  feedback?: Feedback | null | undefined;
  /** The form's heading, which takes focus after a save. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  onSave: (data: ShiftTemplateData) => void;
  onClose: () => void;
  onArchive: () => void;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  formRef: RefObject<HTMLFormElement | null>;
}) {
  const [data, setData] = useState(initial);
  // Only new templates follow the category until the manager sets the flag.
  const [nightOverride, setNightOverride] = useState(false);
  function chooseNightFlag(value: boolean) {
    setNightOverride(true);
    setData((d) => ({ ...d, is_night_shift: value }));
  }
  const nightMismatch = data.time_of_day === "night" && !data.is_night_shift;
  // Read aloud when an edit causes it, not each time a saved template opens.
  useAnnouncement(
    nightMismatch &&
      (data.time_of_day !== initial.time_of_day ||
        data.is_night_shift !== initial.is_night_shift)
      ? NIGHT_MISMATCH
      : "",
  );
  const timesValid = previewShiftTime(data.start_time, data.end_time).ok;
  const archived = row?.archived_at != null;
  const dirty = !archived && JSON.stringify(data) !== JSON.stringify(initial);
  useEffect(() => {
    onDirtyChange?.(dirty);
    // Hiding a tab suspends effects but preserves the edit.
  }, [dirty, onDirtyChange]);
  const change = <K extends keyof ShiftTemplateData>(
    key: K,
    value: ShiftTemplateData[K],
  ) => setData((d) => ({ ...d, [key]: value }));
  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        if (timesValid) onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            {row ? row.name : "New shift template"}
          </h2>
        </div>
        <div className="cluster">
          <SaveStatusPill dirty={dirty} feedback={feedback ?? null} />
          {row && <RecordStatusTag record={row} />}
          <button
            className="btn btn-quiet btn-sm"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
      {archived && (
        <p className="notice notice-info">
          This template is archived and can&rsquo;t be edited.
        </p>
      )}
      <DirtyBar
        dirty={dirty}
        busy={busy}
        saveLabel="Save template"
        onDiscard={() => {
          setData(initial);
          setNightOverride(false);
        }}
        saveDisabled={!timesValid}
      />
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Name and status</legend>
        <div className="fields">
          <RecordNameField
            value={data.name}
            onChange={(name) => change("name", name)}
          />
          <DisplayLabelField
            value={data.display_label}
            onChange={(label) => change("display_label", label)}
          />
          <ActiveStatusField
            value={data.active_status}
            onChange={(status) => change("active_status", status)}
          />
        </div>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Times</legend>
        <div className="tpl-times">
          <div className="stack">
            <div className="fields-2">
              <label>
                Start time
                <TimeInput
                  value={data.start_time}
                  showPresets
                  onChange={(time) => change("start_time", time ?? "")}
                />
              </label>
              <label>
                End time
                <TimeInput
                  value={data.end_time}
                  start={data.start_time}
                  showPresets
                  onChange={(time) => change("end_time", time ?? "")}
                />
              </label>
            </div>
            <p className="fine-print">{lunchPolicy}</p>
          </div>
          <PaidTimePreview
            start={data.start_time}
            end={data.end_time}
            colorHex={data.color_hex}
            savedPaidMinutes={row?.paid_minutes ?? null}
          />
        </div>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Time of day &amp; scheduling rules</legend>
        <div className="tpl-rules-card">
          <div className="fluent-row">
            <div>
              <strong>Time of day</strong>
              <span className="field-help">
                Groups this shift under Day, Evening, or Night coverage.
              </span>
            </div>
            <div className="segmented" role="group" aria-label="Time of day">
              {categories.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  disabled={busy || archived}
                  aria-pressed={data.time_of_day === c.value}
                  onClick={() =>
                    setData((d) => ({
                      ...d,
                      time_of_day: c.value,
                      is_night_shift:
                        row === null && !nightOverride
                          ? c.value === "night"
                          : d.is_night_shift,
                    }))
                  }
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <div className="fluent-row">
            <div>
              <strong>Require minimum rest after this shift</strong>
              <span className="field-help">
                Applies the minimum rest set in Settings during generation, even
                when the general rest rule is off.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              className="fluent-switch"
              disabled={busy || archived}
              aria-checked={data.requires_recovery_after_shift}
              aria-label="Require minimum rest after this shift"
              onClick={() =>
                change(
                  "requires_recovery_after_shift",
                  !data.requires_recovery_after_shift,
                )
              }
            />
          </div>
          <div className="fluent-row">
            <div>
              <strong>Count as night shift</strong>
              <span className="field-help">
                Checks employee night-shift eligibility and tracks night share
                in fairness views.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              className="fluent-switch"
              disabled={busy || archived}
              aria-checked={data.is_night_shift}
              aria-label="Count as night shift"
              onClick={() => chooseNightFlag(!data.is_night_shift)}
            />
          </div>
        </div>
        {nightMismatch && (
          <p className="notice notice-warn">
            <span>
              {NIGHT_MISMATCH}{" "}
              <button
                type="button"
                className="btn-link"
                onClick={() => chooseNightFlag(true)}
              >
                Enable night-shift rules
              </button>
            </span>
          </p>
        )}
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Board color</legend>
        <BoardColorField
          color={data.color_hex}
          title={data.display_label ?? data.name}
          time={
            data.start_time && data.end_time
              ? `${data.start_time}–${data.end_time}`
              : "0700–1930"
          }
          onChange={(color) => change("color_hex", color)}
        />
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Notes</legend>
        <NotesInput
          value={data.notes}
          onChange={(text) => change("notes", text || null)}
        />
      </fieldset>
      {!archived && (
        <div className="form-actions">
          <button
            className="btn btn-primary"
            type="submit"
            disabled={busy || !timesValid}
          >
            {busy ? "Saving…" : "Save template"}
          </button>
          {row && (
            <>
              <span className="spacer" />
              <button
                className="btn btn-danger"
                type="button"
                disabled={busy}
                onClick={onArchive}
              >
                Archive template
              </button>
            </>
          )}
        </div>
      )}
    </form>
  );
}
