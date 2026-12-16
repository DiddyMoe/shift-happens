import { nameError, notesError } from "../lib/text";
import { NotesInput, ActiveStatusField } from "../components/RecordFields";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type SubmitEvent,
} from "react";
import { DirtyBar } from "../components/DirtyBar";
import { minutesToHoursInput, parseHoursInput } from "../lib/duration";
import {
  employmentLabels,
  getEmploymentDefaults,
  holidayGroupLabels,
  periodLabels,
  timeOfDayLabels,
  weekendPatternLabels,
  type Employee,
  type EmployeeData,
  type EmploymentType,
} from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";
import { LabelSelect } from "./LabelSelect";
import { ImportNames } from "./ImportNames";

type Change = <K extends keyof EmployeeData>(
  key: K,
  value: EmployeeData[K],
) => void;

type MinimumRule = "none" | "hours" | "assignments";
const minimumRuleLabels: Record<MinimumRule, string> = {
  none: "No minimum",
  hours: "Paid hours",
  assignments: "Assignment count",
};
const maximumRuleLabels: Record<"none" | "hours", string> = {
  none: "No maximum",
  hours: "Paid hours",
};
const preferenceLabels = { none: "No preference", ...timeOfDayLabels };
// Shift kinds, then kinds of day, then skills: each group starts its own row.
const schedulableFor = [
  [
    ["can_work_day_shift", "Day shifts"],
    ["can_work_evening_shift", "Evening shifts"],
    ["can_work_night_shift", "Night shifts"],
  ],
  [
    ["can_work_weekdays", "Weekdays"],
    ["can_work_weekends", "Weekends"],
    ["can_work_holidays", "Holidays"],
  ],
  [["can_work_ortho_or", "ORTHO & OR"]],
] as const;
/** 40 h, the starting amount when a paid-hours rule is first chosen. */
const defaultPaidMinutes = 2400;
const prnExplanation =
  "PRN employees have no default minimum, and new ones start without weekdays.";

const notCustomized = { minimum: false, availability: false, weekdays: false };

const minimumRuleOf = (data: EmployeeData): MinimumRule =>
  data.minimum_period === "none"
    ? "none"
    : data.minimum_assignment_count !== null
      ? "assignments"
      : "hours";

export function EmployeeForm({
  initial,
  employee,
  section = "profile",
  busy,
  onSave,
  onClose,
  onArchive,
  onDelete,
  onReset,
  onSwitchSection,
  onDirtyChange,
  saveActionRef,
}: {
  initial: EmployeeData;
  employee: Employee | null;
  section?: "profile" | "eligibility";
  busy: boolean;
  onSave: (data: EmployeeData) => void;
  onClose: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onReset: () => void;
  onSwitchSection?: ((section: "profile" | "eligibility") => void) | undefined;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  saveActionRef?: { current: (() => boolean) | null } | undefined;
}) {
  const [source, setSource] = useState(initial);
  const [data, setData] = useState(initial);
  const [minimumRule, setMinimumRule] = useState(() => minimumRuleOf(initial));
  const [customized, setCustomized] = useState(notCustomized);
  const [displayCustomized, setDisplayCustomized] = useState(
    () => employee !== null || initial.display_name.trim().length > 0,
  );
  const [typeBusy, setTypeBusy] = useState(false);
  const [typeError, setTypeError] = useState("");
  const [validationError, setValidationError] = useState("");
  function resetForm() {
    setSource(initial);
    setData(initial);
    setMinimumRule(minimumRuleOf(initial));
    setCustomized(notCustomized);
    setDisplayCustomized(
      employee !== null || initial.display_name.trim().length > 0,
    );
    setTypeError("");
    setValidationError("");
  }
  if (source !== initial) resetForm();
  const archived = employee !== null && employee.archived_at !== null;
  const locked = busy || typeBusy || archived;
  const dirty = !archived && JSON.stringify(data) !== JSON.stringify(initial);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const change: Change = (key, value) => {
    setValidationError("");
    if (key === "display_name") setDisplayCustomized(true);
    setData((d) => {
      const next = { ...d, [key]: value };
      if (
        !displayCustomized &&
        employee === null &&
        (key === "first_name" || key === "last_name")
      ) {
        next.display_name =
          `${next.first_name.trim()} ${next.last_name.trim()}`.trim();
      }
      return next;
    });
  };

  async function changeType(type: EmploymentType) {
    if (employee) {
      change("employment_type", type);
      return;
    }
    setTypeBusy(true);
    setTypeError("");
    try {
      const defaults = readCommandResult(await getEmploymentDefaults(type));
      if (!customized.minimum)
        setMinimumRule(defaults.minimum_period === "none" ? "none" : "hours");
      setData((d) => ({
        ...d,
        employment_type: type,
        ...(!customized.minimum
          ? {
              minimum_paid_minutes: defaults.minimum_paid_minutes,
              minimum_assignment_count: defaults.minimum_assignment_count,
              minimum_period: defaults.minimum_period,
            }
          : {}),
        requires_explicit_availability: customized.availability
          ? d.requires_explicit_availability
          : defaults.requires_explicit_availability,
        can_work_weekdays: customized.weekdays
          ? d.can_work_weekdays
          : type !== "prn",
      }));
    } catch (error) {
      setTypeError(errorText(error));
    } finally {
      setTypeBusy(false);
    }
  }
  function chooseMinimumRule(rule: MinimumRule) {
    setValidationError("");
    setCustomized((c) => ({ ...c, minimum: true }));
    setMinimumRule(rule);
    setData((d) => ({
      ...d,
      minimum_period:
        rule === "none"
          ? "none"
          : d.minimum_period === "none"
            ? "week"
            : d.minimum_period,
      minimum_paid_minutes:
        rule === "hours"
          ? (d.minimum_paid_minutes ?? defaultPaidMinutes)
          : null,
      minimum_assignment_count:
        rule === "assignments" ? (d.minimum_assignment_count ?? 1) : null,
    }));
  }
  function validateAndSave(): boolean {
    if (locked) return false;
    const error =
      nameError(data.first_name, "First name") ||
      nameError(data.last_name, "Last name") ||
      nameError(data.display_name, "Display name") ||
      notesError(data.notes);
    if (error) {
      setValidationError(error);
      onSwitchSection?.("profile");
      return false;
    }
    if (
      minimumRule === "hours" &&
      (data.minimum_paid_minutes === null || data.minimum_paid_minutes <= 0)
    ) {
      setValidationError("Enter valid minimum paid hours on Profile & hours.");
      onSwitchSection?.("profile");
      return false;
    }
    if (
      minimumRule === "assignments" &&
      (data.minimum_assignment_count === null ||
        !Number.isInteger(data.minimum_assignment_count) ||
        data.minimum_assignment_count < 1 ||
        data.minimum_assignment_count > 1_000_000)
    ) {
      setValidationError(
        "Enter a whole number from 1 to 1,000,000 for minimum assignments on Profile & hours.",
      );
      onSwitchSection?.("profile");
      return false;
    }
    if (
      data.maximum_period !== "none" &&
      (data.maximum_paid_minutes === null || data.maximum_paid_minutes <= 0)
    ) {
      setValidationError("Enter valid maximum paid hours on Profile & hours.");
      onSwitchSection?.("profile");
      return false;
    }
    if (
      data.minimum_period === data.maximum_period &&
      data.minimum_paid_minutes !== null &&
      data.maximum_paid_minutes !== null &&
      data.minimum_paid_minutes > data.maximum_paid_minutes
    ) {
      setValidationError(
        "Minimum paid hours cannot exceed the maximum for the same period.",
      );
      onSwitchSection?.("profile");
      return false;
    }
    if (
      data.minimum_paid_minutes !== null &&
      data.maximum_paid_minutes !== null &&
      ((data.minimum_period === "week" &&
        data.maximum_period === "two_week" &&
        data.minimum_paid_minutes * 2 > data.maximum_paid_minutes) ||
        (data.minimum_period === "two_week" &&
          data.maximum_period === "week" &&
          data.minimum_paid_minutes > data.maximum_paid_minutes * 2))
    ) {
      setValidationError(
        "Minimum paid hours can’t be met within the maximum paid hours.",
      );
      onSwitchSection?.("profile");
      return false;
    }
    if (data.weekend_rotation_pattern === "every_other_weekend") {
      const anchor = parseLocalDate(data.weekend_rotation_anchor_date ?? "");
      const day = anchor.ok ? localWeekday(anchor.value) : null;
      if (day !== 0 && day !== 6) {
        setValidationError(
          "Choose a Saturday or Sunday on Eligibility & rotation.",
        );
        onSwitchSection?.("eligibility");
        return false;
      }
    }
    setValidationError("");
    onSave(data);
    return true;
  }
  useEffect(() => {
    if (!saveActionRef) return;
    saveActionRef.current = validateAndSave;
    return () => {
      saveActionRef.current = null;
    };
  });
  function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    validateAndSave();
  }

  return (
    <form noValidate onSubmit={submit}>
      <DirtyBar
        dirty={dirty}
        busy={busy || typeBusy}
        saveLabel="Save employee"
        onDiscard={resetForm}
      />
      {archived && (
        <div className="notice notice-info">
          <p>Archived employees can&rsquo;t be edited.</p>
        </div>
      )}
      {typeError && (
        <div role="alert" className="notice notice-error">
          <p>{typeError}</p>
        </div>
      )}
      {validationError && (
        <div role="alert" className="notice notice-error">
          <p>{validationError}</p>
        </div>
      )}
      <div hidden={section !== "profile"}>
        <DetailsSection
          data={data}
          change={change}
          onType={(type) => {
            void changeType(type);
          }}
          typeChanged={
            employee !== null &&
            data.employment_type !== employee.employment_type
          }
          isNew={employee === null}
          employeeId={employee?.id ?? null}
          disabled={locked}
        />
        <HoursSection
          data={data}
          setData={(update) => {
            setValidationError("");
            setData(update);
          }}
          minimumRule={minimumRule}
          onMinimumRule={chooseMinimumRule}
          onMinimumEdit={() => setCustomized((c) => ({ ...c, minimum: true }))}
          onAvailabilityEdit={() =>
            setCustomized((c) => ({ ...c, availability: true }))
          }
          disabled={locked}
        />
        <fieldset className="form-section" disabled={locked}>
          <legend>Notes</legend>
          <NotesInput
            value={data.notes}
            onChange={(text) => change("notes", text || null)}
          />
        </fieldset>
      </div>
      <div hidden={section !== "eligibility"}>
        <fieldset className="form-section" disabled={locked}>
          <legend>Scheduling eligibility &amp; preferences</legend>
          <div className="emp-toggle-groups">
            {schedulableFor.map((group) => (
              <div key={group[0][0]} className="emp-toggle-row">
                {group.map(([key, label]) => (
                  <label
                    key={key}
                    className={`emp-toggle-chip${data[key] ? " is-checked" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={data[key]}
                      onChange={(e) => {
                        if (key === "can_work_weekdays")
                          setCustomized((c) => ({ ...c, weekdays: true }));
                        change(key, e.target.checked);
                      }}
                    />
                    <span className="emp-toggle-check" aria-hidden="true">
                      {data[key] ? "✓" : "+"}
                    </span>
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            ))}
          </div>
          {!data.can_work_weekdays && (
            <p className="field-help">
              On weekdays, this employee is scheduled only when entered
              availability covers the full shift.
            </p>
          )}
          <div className="fields" style={{ marginTop: "14px" }}>
            <LabelSelect
              label="Preferred time of day"
              labels={preferenceLabels}
              value={data.preferred_time_of_day ?? "none"}
              onChange={(time) =>
                change("preferred_time_of_day", time === "none" ? null : time)
              }
            />
          </div>
        </fieldset>
        <RotationSection data={data} change={change} disabled={locked} />
      </div>
      {!archived && (
        <div className="form-actions">
          <button
            className="btn btn-primary"
            type="submit"
            disabled={busy || typeBusy}
          >
            {busy ? "Saving…" : "Save employee"}
          </button>
          <button
            className="btn btn-quiet"
            type="button"
            disabled={busy || typeBusy}
            onClick={onClose}
          >
            Cancel
          </button>
          {employee && (
            <>
              <button
                className="btn"
                type="button"
                disabled={busy || typeBusy}
                onClick={onReset}
              >
                Reset to defaults…
              </button>
              <span className="spacer" />
              <button
                className="btn"
                type="button"
                disabled={busy || typeBusy}
                onClick={onArchive}
              >
                Archive employee
              </button>
              <button
                className="btn btn-danger"
                type="button"
                disabled={busy || typeBusy}
                onClick={onDelete}
              >
                Delete employee
              </button>
            </>
          )}
        </div>
      )}
      {archived && (
        <div className="form-actions">
          <span className="spacer" />
          <button
            className="btn btn-danger"
            type="button"
            disabled={busy}
            onClick={onDelete}
          >
            Delete employee
          </button>
        </div>
      )}
    </form>
  );
}

function DetailsSection({
  data,
  change,
  onType,
  typeChanged,
  isNew,
  employeeId,
  disabled,
}: {
  data: EmployeeData;
  change: Change;
  onType: (type: EmploymentType) => void;
  typeChanged: boolean;
  isNew: boolean;
  employeeId: string | null;
  disabled: boolean;
}) {
  const helpId = useId();
  const prn = data.employment_type === "prn" && isNew;
  return (
    <fieldset className="form-section" disabled={disabled}>
      <legend>Details</legend>
      <div className="fields">
        {(
          [
            ["first_name", "First name"],
            ["last_name", "Last name"],
            ["display_name", "Display name"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              required
              maxLength={240}
              value={data[key]}
              onChange={(e) => change(key, e.target.value)}
            />
          </label>
        ))}
        <LabelSelect
          label="Employment type"
          labels={employmentLabels}
          value={data.employment_type}
          onChange={onType}
          describedBy={typeChanged || prn ? helpId : undefined}
        />
        <ActiveStatusField
          value={data.active_status}
          onChange={(status) => change("active_status", status)}
        />
      </div>
      {(typeChanged || prn) && (
        <div id={helpId} className="emp-help">
          {typeChanged && (
            <p className="field-help">
              Existing hour rules stay unchanged when switching type. Save
              first, then choose <strong>Reset to defaults</strong> to apply the
              new type&rsquo;s defaults.
            </p>
          )}
          {prn && <p className="field-help">{prnExplanation}</p>}
        </div>
      )}
      {employeeId && <ImportNames employeeId={employeeId} />}
    </fieldset>
  );
}

function HoursSection({
  data,
  setData,
  minimumRule,
  onMinimumRule,
  onMinimumEdit,
  onAvailabilityEdit,
  disabled,
}: {
  data: EmployeeData;
  setData: Dispatch<SetStateAction<EmployeeData>>;
  minimumRule: MinimumRule;
  onMinimumRule: (rule: MinimumRule) => void;
  onMinimumEdit: () => void;
  onAvailabilityEdit: () => void;
  disabled: boolean;
}) {
  const change: Change = (key, value) =>
    setData((d) => ({ ...d, [key]: value }));
  return (
    <fieldset className="form-section" disabled={disabled}>
      <legend>Hours and limits</legend>
      <div className="fields">
        <LabelSelect
          label="Minimum"
          labels={minimumRuleLabels}
          value={minimumRule}
          onChange={onMinimumRule}
        />
        {minimumRule === "hours" && (
          <HoursInput
            label="Minimum paid hours"
            minutes={data.minimum_paid_minutes}
            onChange={(minutes) => {
              onMinimumEdit();
              change("minimum_paid_minutes", minutes);
            }}
          />
        )}
        {minimumRule === "assignments" && (
          <label>
            Minimum assignments
            <input
              type="number"
              required
              min={1}
              max={1_000_000}
              step={1}
              value={data.minimum_assignment_count ?? ""}
              onChange={(e) => {
                onMinimumEdit();
                change(
                  "minimum_assignment_count",
                  e.target.value === "" ? null : Number(e.target.value),
                );
              }}
            />
          </label>
        )}
        {minimumRule !== "none" && (
          <LabelSelect
            label="Minimum period"
            labels={periodLabels}
            value={
              data.minimum_period === "none" ? "week" : data.minimum_period
            }
            onChange={(period) => {
              onMinimumEdit();
              change("minimum_period", period);
            }}
          />
        )}
        <LabelSelect
          label="Maximum"
          labels={maximumRuleLabels}
          value={data.maximum_period === "none" ? "none" : "hours"}
          onChange={(rule) =>
            setData((d) => ({
              ...d,
              maximum_period: rule === "none" ? "none" : "week",
              maximum_paid_minutes:
                rule === "none"
                  ? null
                  : (d.maximum_paid_minutes ?? defaultPaidMinutes),
            }))
          }
        />
        {data.maximum_period !== "none" && (
          <>
            <HoursInput
              label="Maximum paid hours"
              minutes={data.maximum_paid_minutes}
              onChange={(minutes) => change("maximum_paid_minutes", minutes)}
            />
            <LabelSelect
              label="Maximum period"
              labels={periodLabels}
              value={data.maximum_period}
              onChange={(period) => change("maximum_period", period)}
            />
          </>
        )}
        <label className="span-all">
          <input
            type="checkbox"
            checked={data.requires_explicit_availability}
            onChange={(e) => {
              onAvailabilityEdit();
              change("requires_explicit_availability", e.target.checked);
            }}
          />
          Only schedule when entered availability covers the whole shift
        </label>
      </div>
      {(data.minimum_period === "two_week" ||
        data.maximum_period === "two_week") && (
        <p className="field-help">
          Two-week periods count from the pay-period start in Settings.
        </p>
      )}
    </fieldset>
  );
}

function RotationSection({
  data,
  change,
  disabled,
}: {
  data: EmployeeData;
  change: Change;
  disabled: boolean;
}) {
  const anchorHelpId = useId();
  return (
    <fieldset className="form-section" disabled={disabled}>
      <legend>Weekend and holiday rotation</legend>
      <div className="fields">
        <LabelSelect
          label="Holiday group"
          labels={holidayGroupLabels}
          value={data.holiday_group}
          onChange={(group) => change("holiday_group", group)}
        />
        <LabelSelect
          label="Weekend rotation"
          labels={weekendPatternLabels}
          value={data.weekend_rotation_pattern}
          onChange={(pattern) => {
            change("weekend_rotation_pattern", pattern);
            if (pattern === "none")
              change("weekend_rotation_anchor_date", null);
          }}
        />
        {data.weekend_rotation_pattern === "every_other_weekend" && (
          <div className="emp-field">
            <label>
              A weekend they work
              <input
                type="date"
                min="0001-01-01"
                max="9999-12-31"
                required
                aria-describedby={anchorHelpId}
                value={data.weekend_rotation_anchor_date ?? ""}
                onChange={(e) =>
                  change("weekend_rotation_anchor_date", e.target.value || null)
                }
              />
            </label>
            <p id={anchorHelpId} className="field-help">
              {anchorGuidance(data.weekend_rotation_anchor_date)}
            </p>
          </div>
        )}
      </div>
    </fieldset>
  );
}

function anchorGuidance(anchor: string | null) {
  const parsed = anchor ? parseLocalDate(anchor) : null;
  if (!parsed?.ok) return "Pick the Saturday or Sunday of a weekend they work.";
  const weekday = localWeekday(parsed.value);
  if (weekday === 0) {
    const saturday = addLocalDays(parsed.value, -1);
    return saturday.ok
      ? `Saved as Saturday ${formatLocalDate(saturday.value)}, the start of that weekend.`
      : saturday.error.message;
  }
  if (weekday === 6)
    return `They work the weekend starting Saturday ${formatLocalDate(parsed.value)}, then every other weekend.`;
  return "This is a weekday. Pick a Saturday or Sunday.";
}

/**
 * Paid time entered in hours ("40", "7.5", "7:30") and saved as whole minutes, so
 * 40 h is exactly 2400 minutes. The typed text is kept as typed; it is only
 * replaced when the saved value changes underneath it.
 */
function HoursInput({
  label,
  minutes,
  onChange,
}: {
  label: string;
  minutes: number | null;
  onChange: (minutes: number | null) => void;
}) {
  const [text, setText] = useState(() => minutesToHoursInput(minutes));
  const [shown, setShown] = useState(minutes);
  if (shown !== minutes) {
    setShown(minutes);
    if (parseHoursInput(text) !== minutes)
      setText(minutesToHoursInput(minutes));
  }
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const parsed = parseHoursInput(text);
    input.current?.setCustomValidity(
      text !== "" && parsed === null
        ? "Enter hours like 40, 7.5 or 7:30."
        : parsed === 0
          ? "Enter more than 0 hours."
          : "",
    );
  }, [text]);
  return (
    <label>
      {label}
      <input
        ref={input}
        type="text"
        inputMode="decimal"
        placeholder="7.5 or 7:30"
        required
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseHoursInput(e.target.value));
        }}
      />
    </label>
  );
}
