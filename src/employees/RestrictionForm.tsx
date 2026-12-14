import { TimeInput, StatusAndNotesFields } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useId, useRef } from "react";
import {
  restrictionKindLabels,
  timeOfDayLabels,
  type RestrictionData,
  type RestrictionKind,
} from "../lib/employees";
import { useRevealOnMount } from "../lib/reveal";
import { weekdayLabels } from "../lib/calendar";
import { LabelSelect } from "./LabelSelect";

export function RestrictionForm({
  edits,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  edits: DraftSwitch;
  initial: RestrictionData;
  busy: boolean;
  onSave: (data: RestrictionData) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  const endHelpId = useId();
  const root = useRef<HTMLFormElement>(null);
  useRevealOnMount(root);
  function changeKind(kind: RestrictionKind) {
    const byTime = kind === "recurring_day_time_block";
    setData((d) => ({
      ...d,
      restriction_kind: kind,
      time_of_day: byTime ? null : "day",
      weekday: byTime ? "monday" : null,
      start_time: byTime ? "0900" : null,
      end_time: byTime ? "1700" : null,
    }));
  }
  return (
    <form
      ref={root}
      className="panel-quiet emp-restriction-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <fieldset className="form-section" disabled={busy}>
        <legend>Restriction</legend>
        <div className="fields">
          <LabelSelect
            label="Restrict by"
            labels={restrictionKindLabels}
            value={data.restriction_kind}
            onChange={changeKind}
          />
          {data.restriction_kind === "time_of_day_block" ? (
            <LabelSelect
              label="Shift type"
              labels={timeOfDayLabels}
              value={data.time_of_day ?? "day"}
              onChange={(time) => setData((d) => ({ ...d, time_of_day: time }))}
            />
          ) : (
            <>
              <LabelSelect
                label="Weekday"
                labels={weekdayLabels}
                value={data.weekday ?? "monday"}
                onChange={(day) => setData((d) => ({ ...d, weekday: day }))}
              />
              <label>
                Start time
                <TimeInput
                  value={data.start_time}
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
                    onChange={(time) =>
                      setData((d) => ({ ...d, end_time: time }))
                    }
                  />
                </label>
                <p id={endHelpId} className="field-help">
                  An end time before the start time ends the next day.
                </p>
              </div>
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
          {busy ? "Saving…" : "Save restriction"}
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
