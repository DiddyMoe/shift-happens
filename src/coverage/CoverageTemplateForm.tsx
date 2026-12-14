import { RecordNameField } from "../RecordControls";
import { NotesInput, ActiveStatusField } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { type RefObject } from "react";
import {
  dayLabels,
  dayTypes,
  type CoverageTemplate,
  type CoverageTemplateData,
} from "../lib/positionsCoverage";

export function CoverageTemplateForm({
  row,
  edits,
  initial,
  busy,
  headingRef,
  onSave,
  onCancel,
}: {
  row: CoverageTemplate | null;
  edits: DraftSwitch;
  initial: CoverageTemplateData;
  busy: boolean;
  /** The form's heading, which takes focus after a failed save. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  onSave: (data: CoverageTemplateData) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  return (
    <form
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="pc-title">
            {row ? "Edit coverage template" : "New coverage template"}
          </h3>
          {row?.is_default && (
            <p className="fine-print pc-form-note">
              A default template keeps its day and stays active until another
              template replaces it.
            </p>
          )}
        </div>
      </div>
      <fieldset className="form-section" disabled={busy}>
        <legend>Template details</legend>
        <div className="fields">
          <RecordNameField
            value={data.name}
            onChange={(name) => setData((d) => ({ ...d, name }))}
          />
          <label>
            Operational day
            <select
              value={data.day_type}
              disabled={row?.is_default}
              onChange={(e) => {
                const day = dayTypes.find((d) => d === e.target.value);
                if (day) setData((d) => ({ ...d, day_type: day }));
              }}
            >
              {dayTypes.map((day) => (
                <option key={day} value={day}>
                  {dayLabels[day]}
                </option>
              ))}
            </select>
          </label>
          <ActiveStatusField
            disabled={!!row?.is_default}
            value={data.active_status}
            onChange={(status) =>
              setData((d) => ({ ...d, active_status: status }))
            }
          />
          <label className="span-all">
            Notes
            <NotesInput
              value={data.notes}
              onChange={(text) =>
                setData((d) => ({ ...d, notes: text || null }))
              }
            />
          </label>
        </div>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save template"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
