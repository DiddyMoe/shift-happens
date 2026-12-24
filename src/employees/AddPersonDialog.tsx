import { useId, useState } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useDialogDraft } from "../hooks/useWindowDraft";
import {
  createEmployee,
  getEmploymentDefaults,
  listEmployees,
  type Employee,
  type EmployeeData,
  type EmploymentType,
} from "../lib/employees";
import { staffNameKey } from "../lib/staffLabels";
import {
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { Check, Choices } from "./FactEditors";
import { employeeError, newEmployee } from "./personRules";
import { hoursSentence, typeChoices } from "./sentences";

/** The dialog opens after React has rendered, so it needs the attribute. */
const focusOnOpen = (input: HTMLInputElement | null) =>
  input?.setAttribute("autofocus", "");

/** Only what a new person needs. Their sheet has the rest. */
export function AddPersonDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (employee: Employee) => void;
}) {
  const titleId = useId();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  /** Null until it is typed: the first and last name together. */
  const [typedDisplay, setDisplay] = useState<string | null>(null);
  const [type, setType] = useState<EmploymentType>("full_time");
  const [days, setDays] = useState(true);
  const [evenings, setEvenings] = useState(true);
  const [nights, setNights] = useState(false);
  const defaults = useCommandQuery(type, () => getEmploymentDefaults(type));
  // Inactive and archived people too: their names are on earlier schedules.
  const people = useCommandQuery("all", () => listEmployees("all", null, ""));
  const { busy, feedback, setFeedback, run } = useRecordMutation();

  const display = typedDisplay ?? `${first.trim()} ${last.trim()}`.trim();
  const dirty = !!(first.trim() || last.trim() || typedDisplay?.trim());
  const { requestClose, confirmation } = useDialogDraft(
    dirty,
    display || "a new person",
    onClose,
  );
  const usual = defaults.currentData;
  const data: EmployeeData | null = usual && {
    ...newEmployee(usual),
    first_name: first,
    last_name: last,
    display_name: display,
    employment_type: type,
    can_work_day_shift: days,
    can_work_evening_shift: evenings,
    can_work_night_shift: nights,
    can_work_weekdays: type !== "prn",
  };
  const taken =
    display === ""
      ? []
      : (people.data ?? []).filter(
          (person) =>
            staffNameKey(person.display_name) === staffNameKey(display),
        );
  const takenBy = taken.some((person) => person.archived_at === null)
    ? "Someone"
    : "An archived person";

  function save() {
    if (busy || !data) return;
    const problem = employeeError(data);
    if (problem) {
      setFeedback({ message: problem, stale: false, failed: true });
      return;
    }
    void run(() => createEmployee(data), {
      success: null,
      onSuccess: onAdded,
    });
  }

  return (
    <ModalDialog
      aria-labelledby={titleId}
      busy={busy}
      onClose={requestClose}
      className="dialog people-add"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h2 id={titleId}>Add a person</h2>
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => setFeedback(null)}
          reloadLabel="Close"
        />
        <div className="person-fields person-names">
          <label>
            First name
            <input
              ref={focusOnOpen}
              required
              maxLength={240}
              value={first}
              onChange={(event) => setFirst(event.target.value)}
            />
          </label>
          <label>
            Last name
            <input
              required
              maxLength={240}
              value={last}
              onChange={(event) => setLast(event.target.value)}
            />
          </label>
          <label>
            Name on schedules
            <input
              required
              maxLength={240}
              value={display}
              onChange={(event) => setDisplay(event.target.value)}
            />
          </label>
        </div>
        {taken.length > 0 && (
          <p className="field-help" role="status">
            {takenBy} already has this name. A middle initial or a nickname
            tells them apart on printed schedules.
          </p>
        )}
        <Choices
          label="Type"
          options={typeChoices}
          value={type}
          disabled={busy}
          onChoose={setType}
        />
        {defaults.error ? (
          <LoadError message={defaults.error} onRetry={defaults.reload} />
        ) : (
          <p className="field-help">
            {data ? `${hoursSentence(data)}.` : "Loading the usual hours…"}
            {data && !data.can_work_weekdays && " Starts without weekdays."} You
            can change this on their sheet.
          </p>
        )}
        <fieldset className="person-checks" disabled={busy}>
          <legend>Can work</legend>
          <Check
            label="Days"
            checked={days}
            disabled={busy}
            onChange={setDays}
          />
          <Check
            label="Evenings"
            checked={evenings}
            disabled={busy}
            onChange={setEvenings}
          />
          <Check
            label="Nights"
            checked={nights}
            disabled={busy}
            onChange={setNights}
          />
        </fieldset>
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            aria-disabled={busy || undefined}
            onClick={() => !busy && requestClose()}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            aria-disabled={busy || !data || undefined}
          >
            {busy ? "Adding…" : "Add person"}
          </button>
        </div>
      </form>
      {confirmation && <DirtySwitchDialog {...confirmation} />}
    </ModalDialog>
  );
}
