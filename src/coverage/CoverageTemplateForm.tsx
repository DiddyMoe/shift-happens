import { RecordNameField } from "../RecordControls";
import { StatusAndNotesFields } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { type ReactNode, type RefObject } from "react";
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
  notice,
  onSave,
  onCancel,
}: {
  row: CoverageTemplate | null;
  edits: DraftSwitch;
  initial: CoverageTemplateData;
  busy: boolean;
  /** The form's heading, which takes focus after a failed save. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Why the last save failed. */
  notice: ReactNode;
  onSave: (data: CoverageTemplateData) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="pc-title">
            {row ? "Edit coverage plan" : "New coverage plan"}
          </h3>
          {row?.is_default && (
            <p className="fine-print pc-form-note">
              A default plan keeps its day and stays active until another plan
              replaces it.
            </p>
          )}
        </div>
      </div>
      {notice}
      <fieldset className="emp-plain-fieldset" disabled={busy}>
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
          <StatusAndNotesFields
            value={data}
            statusDisabled={!!row?.is_default}
            onChange={(patch) =>
              setData((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>
      </fieldset>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save plan"}
        </button>
      </div>
    </form>
  );
}
