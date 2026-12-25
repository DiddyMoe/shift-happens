import type { RefObject } from "react";
import { Link } from "react-router";
import { LoadError, RecordNameField, SaveStatusPill } from "../RecordControls";
import { DirtyBar } from "../components/DirtyBar";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { NotesInput, ActiveStatusField } from "../components/RecordFields";
import type { Holiday, HolidayData, RotationPreview } from "../lib/holidays";
import type { CoverageTemplate } from "../lib/positionsCoverage";
import type { Feedback } from "../lib/recordFeedback";
import { HolidayDateFields } from "./HolidayDateFields";
import { holidaySets } from "./labels";

export function HolidayForm({
  row,
  data,
  initial,
  dirty,
  year,
  rotation,
  templates,
  templatesError,
  busy,
  feedback,
  headingRef,
  formRef,
  onChange,
  onRetryTemplates,
  onSave,
  onCancel,
  onArchive,
}: {
  row: Holiday | null;
  /** The edited values; the page keeps them. */
  data: HolidayData;
  /** The saved values, or the blank holiday; Discard resets to these. */
  initial: HolidayData;
  dirty: boolean;
  year: number;
  rotation?: RotationPreview | undefined;
  /** Custom coverage a holiday can use, or null while it loads. */
  templates: readonly CoverageTemplate[] | null;
  templatesError: string;
  busy: boolean;
  feedback?: Feedback | null | undefined;
  /** The form's heading, which takes focus after a save. */
  formRef: RefObject<HTMLFormElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onChange: (data: HolidayData) => void;
  onRetryTemplates: () => void;
  onSave: (data: HolidayData) => void;
  onCancel: () => void;
  onArchive: () => void;
}) {
  const archived = row?.archived_at != null;
  const custom = data.coverage_behavior === "custom";
  // A template the holiday still points at but that can no longer be chosen.
  const previousTemplate =
    templates !== null &&
    data.custom_coverage_template_id !== null &&
    !templates.some((t) => t.id === data.custom_coverage_template_id);
  return (
    <form
      ref={formRef}
      className="hol-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            {row ? row.name : "New holiday"}
          </h2>
        </div>
        <div className="cluster">
          <SaveStatusPill dirty={dirty} feedback={feedback ?? null} />
          {row?.seed_key && <span className="tag">Built-in</span>}
          {row && <RecordStatusTag record={row} />}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={busy}
            onClick={onCancel}
          >
            Close
          </button>
        </div>
      </div>
      <DirtyBar
        dirty={dirty}
        busy={busy}
        saveLabel="Save holiday"
        onDiscard={() => onChange(initial)}
      />
      {archived && (
        <div className="notice notice-info">
          <p>This holiday is archived and can&rsquo;t be edited.</p>
        </div>
      )}
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Holiday</legend>
        <div className="fields">
          <RecordNameField
            value={data.name}
            onChange={(name) => onChange({ ...data, name })}
          />
          <div className="hol-seg-field">
            <span className="hol-seg-label">Holiday set</span>
            <div className="segmented" role="group" aria-label="Holiday set">
              {holidaySets.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  disabled={busy || archived}
                  aria-pressed={data.holiday_set === s.value}
                  onClick={() => onChange({ ...data, holiday_set: s.value })}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <ActiveStatusField
            value={data.active_status}
            onChange={(status) => onChange({ ...data, active_status: status })}
          />
        </div>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Date</legend>
        <HolidayDateFields
          data={data}
          initial={initial}
          year={year}
          rotation={rotation}
          onChange={onChange}
        />
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Coverage</legend>
        <div className="fields">
          <div className="hol-seg-field">
            <span className="hol-seg-label">Coverage</span>
            <div
              className="segmented"
              role="group"
              aria-label="Holiday coverage"
            >
              {(
                [
                  ["normal", "Normal weekday"],
                  ["custom", "Custom holiday"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  disabled={busy || archived}
                  aria-pressed={data.coverage_behavior === val}
                  onClick={() => {
                    // Pressing the current choice again keeps the chosen
                    // template, and going back to custom restores the saved
                    // one, instead of resetting it to the first one.
                    if (val === data.coverage_behavior) return;
                    onChange({
                      ...data,
                      coverage_behavior: val,
                      custom_coverage_template_id:
                        val === "custom"
                          ? (initial.custom_coverage_template_id ??
                            templates?.[0]?.id ??
                            null)
                          : null,
                    });
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          {custom && (
            <label>
              Custom coverage plan
              <select
                required
                value={data.custom_coverage_template_id ?? ""}
                onChange={(e) =>
                  onChange({
                    ...data,
                    custom_coverage_template_id: e.target.value || null,
                  })
                }
              >
                <option value="">
                  {templates === null && !templatesError
                    ? "Loading plans…"
                    : "Choose a plan"}
                </option>
                {previousTemplate && (
                  <option
                    value={data.custom_coverage_template_id ?? ""}
                    disabled
                  >
                    Previous plan (no longer available)
                  </option>
                )}
                {templates?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {custom && templatesError && (
          <LoadError message={templatesError} onRetry={onRetryTemplates} />
        )}
        {custom && templates?.length === 0 && (
          <p className="field-help">
            No holiday plan has any shifts yet. Add one under{" "}
            <Link to="/positions-coverage?plans=holiday">
              Coverage plans and holidays
            </Link>
            .
          </p>
        )}
        {custom && previousTemplate && (
          <p className="field-help">
            Choose a current plan before making this holiday active.
          </p>
        )}
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Notes</legend>
        <NotesInput
          value={data.notes}
          onChange={(text) => onChange({ ...data, notes: text || null })}
        />
      </fieldset>
      <div className="form-actions">
        {!archived && !dirty && !row && (
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save holiday"}
          </button>
        )}
        <button
          className="btn btn-quiet"
          type="button"
          disabled={busy}
          onClick={onCancel}
        >
          {archived ? "Close" : "Cancel"}
        </button>
        {row && !archived && (
          <>
            <span className="spacer" />
            <button
              className="btn btn-danger"
              type="button"
              disabled={busy}
              onClick={onArchive}
            >
              Archive holiday
            </button>
          </>
        )}
      </div>
    </form>
  );
}
