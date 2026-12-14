import { useEffect, useState, type RefObject } from "react";
import { SaveStatusPill } from "../RecordControls";
import { DirtyBar } from "../components/DirtyBar";
import { RecordStatusTag } from "../components/RecordStatusTag";
import type { Feedback } from "../lib/recordFeedback";
import { NOTES_PLACEHOLDER } from "../lib/appManifest";
import { formatHours, hoursText } from "../lib/duration";
import type { TimeOfDay } from "../lib/employees";
import {
  formatLocalTime,
  fromNativeTimeInput,
  parseLocalTime,
  toNativeTimeInput,
} from "../lib/localTime";
import type { ShiftTemplate, ShiftTemplateData } from "../lib/shiftTemplates";
import {
  LUNCH_THRESHOLD_MINUTES,
  UNPAID_LUNCH_MINUTES,
  previewShiftTime,
} from "../lib/shiftTime";
import { BoardColorField } from "./BoardColorField";
import { PaidTimePreview } from "./PaidTimePreview";

const categories: readonly { value: TimeOfDay; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "evening", label: "Evening" },
  { value: "night", label: "Night" },
];
const lunchPolicy = `Shifts of ${hoursText(LUNCH_THRESHOLD_MINUTES)} hours or more include a ${formatHours(UNPAID_LUNCH_MINUTES)} unpaid lunch; shorter shifts have none.`;

function nativeTime(value: string) {
  const parsed = parseLocalTime(value);
  return parsed.ok ? toNativeTimeInput(parsed.value) : "";
}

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
  saveActionRef,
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
  saveActionRef?: { current: (() => boolean) | null } | undefined;
}) {
  const [data, setData] = useState(initial);
  // Only new templates follow the category until the manager sets the flag.
  const [nightOverride, setNightOverride] = useState(false);
  function chooseNightFlag(value: boolean) {
    setNightOverride(true);
    setData((d) => ({ ...d, is_night_shift: value }));
  }
  const timesValid = previewShiftTime(data.start_time, data.end_time).ok;
  const archived = row?.archived_at != null;
  const dirty = !archived && JSON.stringify(data) !== JSON.stringify(initial);
  useEffect(() => {
    onDirtyChange?.(dirty);
    // Hiding a tab suspends effects but preserves the edit.
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!saveActionRef) return;
    saveActionRef.current = () => {
      if (!timesValid || !data.name.trim()) return false;
      onSave(data);
      return true;
    };
    return () => {
      saveActionRef.current = null;
    };
  });
  const change = <K extends keyof ShiftTemplateData>(
    key: K,
    value: ShiftTemplateData[K],
  ) => setData((d) => ({ ...d, [key]: value }));
  function changeTime(key: "start_time" | "end_time", value: string) {
    if (!value) {
      change(key, "");
      return;
    }
    const parsed = fromNativeTimeInput(value);
    if (parsed.ok) change(key, formatLocalTime(parsed.value));
  }
  return (
    <form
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
            className="btn btn-quiet"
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
        onSave={timesValid ? () => onSave(data) : undefined}
      />
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Name and status</legend>
        <div className="fields">
          <label>
            Name
            <input
              required
              maxLength={240}
              value={data.name}
              onChange={(e) => change("name", e.target.value)}
            />
          </label>
          <label>
            Display label (optional)
            <input
              maxLength={240}
              value={data.display_label ?? ""}
              onChange={(e) => change("display_label", e.target.value || null)}
            />
          </label>
          <label>
            Status
            <select
              value={data.active_status}
              onChange={(e) =>
                change(
                  "active_status",
                  e.target.value === "inactive" ? "inactive" : "active",
                )
              }
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        </div>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Times</legend>
        <div className="tpl-times">
          <div className="stack">
            <div className="fields-2">
              <label>
                Start time
                <input
                  type="time"
                  step={60}
                  required
                  value={nativeTime(data.start_time)}
                  onChange={(e) => changeTime("start_time", e.target.value)}
                />
              </label>
              <label>
                End time
                <input
                  type="time"
                  step={60}
                  required
                  value={nativeTime(data.end_time)}
                  onChange={(e) => changeTime("end_time", e.target.value)}
                />
              </label>
            </div>
            <p className="fine-print">{lunchPolicy}</p>
          </div>
          <PaidTimePreview
            start={data.start_time}
            end={data.end_time}
            savedPaidMinutes={row?.paid_minutes ?? null}
          />
        </div>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Time of day &amp; scheduling rules</legend>
        <div className="fields">
          <label>
            Time of day
            <select
              value={data.time_of_day}
              onChange={(e) => {
                const category = categories.find(
                  (c) => c.value === e.target.value,
                );
                if (category) {
                  setData((d) => ({
                    ...d,
                    time_of_day: category.value,
                    is_night_shift:
                      row === null && !nightOverride
                        ? category.value === "night"
                        : d.is_night_shift,
                  }));
                }
              }}
            >
              {categories.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="checks tpl-flags">
          <label>
            <input
              type="checkbox"
              checked={data.requires_recovery_after_shift}
              onChange={(e) =>
                change("requires_recovery_after_shift", e.target.checked)
              }
            />
            Require minimum rest after this shift
          </label>
          <label>
            <input
              type="checkbox"
              checked={data.is_night_shift}
              onChange={(e) => chooseNightFlag(e.target.checked)}
            />
            Count as night shift
          </label>
        </div>
        {data.time_of_day === "night" && !data.is_night_shift && (
          <p className="notice notice-warn" role="status">
            <span>
              Time of day is Night, but &ldquo;Count as night shift&rdquo; is
              off.{" "}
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
        <p className="field-help">
          Night shifts check employee night-shift eligibility. Recovery applies
          the minimum rest set in Settings during generation, even when the
          general rest rule is off.
        </p>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Board color</legend>
        <BoardColorField
          color={data.color_hex}
          title={data.display_label ?? data.name}
          time={`${data.start_time}–${data.end_time}`}
          onChange={(color) => change("color_hex", color)}
        />
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Notes</legend>
        <label>
          <span className="visually-hidden">Notes</span>
          <textarea
            rows={3}
            maxLength={8000}
            placeholder={NOTES_PLACEHOLDER}
            value={data.notes ?? ""}
            onChange={(e) => change("notes", e.target.value || null)}
          />
        </label>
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
          <button
            className="btn btn-quiet"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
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
