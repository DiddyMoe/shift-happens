import { isActive, statusSuffix, type RecordStatus } from "../lib/records";
import { SortOrderField } from "./SortOrderField";
import {
  StatusAndNotesFields,
  DisplayLabelField,
} from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useId, useRef } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useRevealOnMount } from "../lib/reveal";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import {
  dayLabels,
  isOvernightShift,
  type CoverageItem,
  type CoverageItemData,
  type CoverageTemplate,
  type Position,
} from "../lib/positionsCoverage";
import { IntervalPreview } from "./IntervalPreview";
import { timingFor, timings } from "./timings";

// The template, position and shift lists keep the saved and the chosen
// record, marked once no longer active, so each always shows what Save
// sends.
function listed<T extends RecordStatus & { id: string }>(
  rows: readonly T[],
  saved: string,
  chosen: string,
) {
  return rows.filter(
    (row) => row.id === saved || row.id === chosen || isActive(row),
  );
}

export function CoverageItemForm({
  template,
  positions,
  templates,
  shifts,
  row,
  edits,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  /** The template whose items are being edited. */
  template: CoverageTemplate;
  positions: readonly Position[];
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  row: CoverageItem | null;
  edits: DraftSwitch;
  initial: CoverageItemData;
  busy: boolean;
  onSave: (data: CoverageItemData) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  const templateHelp = useId();
  const archived = row !== null && row.archived_at !== null;
  const chosenTemplate = templates.find(
    (t) => t.id === data.coverage_template_id,
  );
  const shift = shifts.find((s) => s.id === data.shift_template_id);
  const timingValue = `${data.actual_start_day_offset},${data.actual_end_day_offset}`;
  const validTiming = (t: (typeof timings)[number]) =>
    !shift || isOvernightShift(shift) === (t.start !== t.end);
  // A cleared field is not a number: + starts it at 1 and − waits.
  const canDecrease = data.required_count > 1;
  const canIncrease = !(data.required_count >= 100);
  const root = useRef<HTMLFormElement>(null);
  useRevealOnMount(root);
  return (
    <form
      ref={root}
      className="panel pc-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h3 className="pc-title">
            {archived
              ? "Coverage item"
              : row
                ? "Edit coverage item"
                : "New coverage item"}
            {row && <RecordStatusTag record={row} />}
          </h3>
        </div>
      </div>
      <fieldset className="emp-plain-fieldset" disabled={busy || archived}>
        <div className="fields">
          <label>
            Position
            <select
              required
              value={data.shift_position_id}
              onChange={(e) =>
                setData((d) => ({ ...d, shift_position_id: e.target.value }))
              }
            >
              {listed(
                positions,
                initial.shift_position_id,
                data.shift_position_id,
              ).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {statusSuffix(p)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Shift
            <select
              required
              value={data.shift_template_id}
              onChange={(e) => {
                const next = shifts.find((s) => s.id === e.target.value);
                if (!next) return;
                setData((d) => {
                  const timing = timingFor(next, d.actual_start_day_offset);
                  return {
                    ...d,
                    shift_template_id: next.id,
                    actual_start_day_offset: timing.start,
                    actual_end_day_offset: timing.end,
                  };
                });
              }}
            >
              {listed(
                shifts,
                initial.shift_template_id,
                data.shift_template_id,
              ).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}, {s.start_time}–{s.end_time}
                  {statusSuffix(s)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Timing
            <select
              value={timingValue}
              onChange={(e) => {
                const timing = timings.find((t) => t.value === e.target.value);
                if (timing)
                  setData((d) => ({
                    ...d,
                    actual_start_day_offset: timing.start,
                    actual_end_day_offset: timing.end,
                  }));
              }}
            >
              {timings.map((t) => {
                const valid = validTiming(t);
                if (!valid && t.value !== timingValue) return null;
                return (
                  <option key={t.value} value={t.value} disabled={!valid}>
                    {t.label}
                    {!valid && " (incompatible with shift)"}
                  </option>
                );
              })}
            </select>
          </label>
          <div className="field-group">
            <span className="field-label">Required staff</span>
            <div className="pc-stepper-input">
              <button
                type="button"
                className="btn btn-sm pc-step-btn"
                disabled={busy || archived}
                // Stays focusable at the limit, so focus is not lost there.
                aria-disabled={busy || archived || !canDecrease}
                aria-label="Decrease required staff"
                onClick={() => {
                  if (canDecrease)
                    setData((d) => ({
                      ...d,
                      required_count: Math.max(1, d.required_count - 1),
                    }));
                }}
              >
                −
              </button>
              <input
                type="number"
                aria-label="Required staff"
                required
                min="1"
                max="100"
                step="1"
                value={
                  Number.isFinite(data.required_count)
                    ? data.required_count
                    : ""
                }
                onChange={(e) =>
                  setData((d) => ({
                    ...d,
                    required_count: e.target.valueAsNumber,
                  }))
                }
              />
              <button
                type="button"
                className="btn btn-sm pc-step-btn"
                disabled={busy || archived}
                aria-disabled={busy || archived || !canIncrease}
                aria-label="Increase required staff"
                onClick={() => {
                  if (canIncrease)
                    setData((d) => ({
                      ...d,
                      required_count: Math.min(
                        100,
                        (Number.isFinite(d.required_count)
                          ? d.required_count
                          : 0) + 1,
                      ),
                    }));
                }}
              >
                +
              </button>
            </div>
          </div>
        </div>

        <IntervalPreview
          shiftId={data.shift_template_id}
          startOffset={data.actual_start_day_offset}
          endOffset={data.actual_end_day_offset}
          dayType={chosenTemplate?.day_type ?? template.day_type}
          busy={busy}
        />

        <div className="fields rule-top">
          <SortOrderField
            value={data.sort_order}
            onChange={(sort_order) => setData((d) => ({ ...d, sort_order }))}
          />
          <DisplayLabelField
            value={data.display_label}
            onChange={(label) =>
              setData((d) => ({ ...d, display_label: label }))
            }
          />
          <StatusAndNotesFields
            value={data}
            onChange={(patch) =>
              setData((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>

        {row && (
          <details className="pc-item-move">
            <summary>Move to a different plan</summary>
            <div className="pc-item-move-body">
              <label>
                Plan
                <select
                  required
                  aria-describedby={templateHelp}
                  value={data.coverage_template_id}
                  onChange={(e) =>
                    setData((d) => ({
                      ...d,
                      coverage_template_id: e.target.value,
                    }))
                  }
                >
                  {listed(
                    templates,
                    initial.coverage_template_id,
                    data.coverage_template_id,
                  ).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}, {dayLabels[t.day_type]}
                      {statusSuffix(t)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="field-help" id={templateHelp}>
                Moving an item can&rsquo;t leave a default template empty.
              </p>
            </div>
          </details>
        )}
      </fieldset>
      <div className="form-actions">
        {!archived && (
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save coverage item"}
          </button>
        )}
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={onCancel}
        >
          {archived ? "Close" : "Cancel"}
        </button>
      </div>
    </form>
  );
}
