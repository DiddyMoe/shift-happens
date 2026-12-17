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
  displayLocalDate,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { useLocalToday } from "../hooks/useLocalToday";
import { errorText } from "../lib/recordFeedback";
import { ImportNames } from "./ImportNames";
import { useAnnouncement } from "../lib/announce";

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
const schedulableFor = [
  {
    groupLabel: "Shifts",
    items: [
      ["can_work_day_shift", "Day shifts"],
      ["can_work_evening_shift", "Evening shifts"],
      ["can_work_night_shift", "Night shifts"],
    ],
  },
  {
    groupLabel: "Days",
    items: [
      ["can_work_weekdays", "Weekdays"],
      ["can_work_weekends", "Weekends"],
      ["can_work_holidays", "Holidays"],
    ],
  },
  {
    groupLabel: "Specialties",
    items: [["can_work_ortho_or", "ORTHO & OR"]],
  },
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
  useAnnouncement(typeError, "assertive");
  useAnnouncement(validationError, "assertive");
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
    // Show the message on the tab that holds the invalid field.
    function fail(
      message: string,
      tab: "profile" | "eligibility" = "profile",
    ): false {
      setValidationError(message);
      onSwitchSection?.(tab);
      return false;
    }
    const error =
      nameError(data.first_name, "First name") ||
      nameError(data.last_name, "Last name") ||
      nameError(data.display_name, "Display name") ||
      notesError(data.notes);
    if (error) return fail(error);
    if (
      minimumRule === "hours" &&
      (data.minimum_paid_minutes === null || data.minimum_paid_minutes <= 0)
    ) {
      return fail("Enter valid minimum paid hours on Profile & hours.");
    }
    if (
      minimumRule === "assignments" &&
      (data.minimum_assignment_count === null ||
        !Number.isInteger(data.minimum_assignment_count) ||
        data.minimum_assignment_count < 1 ||
        data.minimum_assignment_count > 1_000_000)
    ) {
      return fail(
        "Enter a whole number from 1 to 1,000,000 for minimum assignments on Profile & hours.",
      );
    }
    if (
      data.maximum_period !== "none" &&
      (data.maximum_paid_minutes === null || data.maximum_paid_minutes <= 0)
    ) {
      return fail("Enter valid maximum paid hours on Profile & hours.");
    }
    if (
      data.minimum_period === data.maximum_period &&
      data.minimum_paid_minutes !== null &&
      data.maximum_paid_minutes !== null &&
      data.minimum_paid_minutes > data.maximum_paid_minutes
    ) {
      return fail(
        "Minimum paid hours cannot exceed the maximum for the same period.",
      );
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
      return fail(
        "Minimum paid hours can’t be met within the maximum paid hours.",
      );
    }
    if (data.weekend_rotation_pattern === "every_other_weekend") {
      const anchor = parseLocalDate(data.weekend_rotation_anchor_date ?? "");
      const day = anchor.ok ? localWeekday(anchor.value) : null;
      if (day !== 0 && day !== 6)
        return fail(
          "Choose a Saturday or Sunday on Eligibility & rotation.",
          "eligibility",
        );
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
        <div className="notice notice-error">
          <p>{typeError}</p>
        </div>
      )}
      {validationError && (
        <div className="notice notice-error">
          <p>{validationError}</p>
        </div>
      )}
      <div hidden={section !== "profile"} className="emp-cards-stack">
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
        <section className="fluent-card">
          <div className="fluent-card-head">
            <h3>Notes</h3>
          </div>
          <div className="fluent-card-body">
            <fieldset className="emp-plain-fieldset" disabled={locked}>
              <NotesInput
                label="Employee notes"
                value={data.notes}
                onChange={(text) => change("notes", text || null)}
              />
            </fieldset>
          </div>
        </section>
      </div>
      <div hidden={section !== "eligibility"} className="emp-cards-stack">
        <section className="fluent-card">
          <div className="fluent-card-head">
            <h3>Scheduling eligibility &amp; preferences</h3>
          </div>
          <div className="fluent-card-body">
            <fieldset className="emp-plain-fieldset" disabled={locked}>
              <div className="emp-toggle-groups">
                {schedulableFor.map(({ groupLabel, items }) => (
                  <div key={groupLabel} className="emp-toggle-group">
                    <span className="emp-toggle-group-label">{groupLabel}</span>
                    <div className="emp-toggle-row">
                      {items.map(([key, label]) => (
                        <label
                          key={key}
                          className={`emp-toggle-chip${data[key] ? " is-checked" : ""}`}
                        >
                          <input
                            type="checkbox"
                            checked={data[key]}
                            onChange={(e) => {
                              if (key === "can_work_weekdays")
                                setCustomized((c) => ({
                                  ...c,
                                  weekdays: true,
                                }));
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
                  </div>
                ))}
              </div>
              {!data.can_work_weekdays && (
                <p className="field-help">
                  On weekdays, this employee is scheduled only when entered
                  availability covers the full shift.
                </p>
              )}
              <div className="field-group emp-pref-row">
                <span className="field-label">Preferred time of day</span>
                <div
                  className="segmented"
                  role="group"
                  aria-label="Preferred time of day"
                >
                  {(["none", "day", "evening", "night"] as const).map(
                    (time) => (
                      <button
                        key={time}
                        type="button"
                        disabled={locked}
                        aria-pressed={
                          (data.preferred_time_of_day ?? "none") === time
                        }
                        onClick={() =>
                          change(
                            "preferred_time_of_day",
                            time === "none" ? null : time,
                          )
                        }
                      >
                        {preferenceLabels[time]}
                      </button>
                    ),
                  )}
                </div>
              </div>
            </fieldset>
          </div>
        </section>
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
          {employee === null && (
            <button
              className="btn btn-quiet"
              type="button"
              disabled={busy || typeBusy}
              onClick={onClose}
            >
              Cancel
            </button>
          )}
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
  const typeLabelId = useId();
  const prn = data.employment_type === "prn" && isNew;
  return (
    <section className="fluent-card">
      <div className="fluent-card-head">
        <h3>Profile details</h3>
      </div>
      <div className="fluent-card-body">
        <fieldset className="emp-plain-fieldset" disabled={disabled}>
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
            <div className="field-group">
              <span className="field-label" id={typeLabelId}>
                Employment type
              </span>
              <div
                className="segmented segmented-fill"
                role="group"
                aria-labelledby={typeLabelId}
                aria-describedby={typeChanged || prn ? helpId : undefined}
              >
                {(["full_time", "part_time", "prn"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    disabled={disabled}
                    aria-pressed={data.employment_type === type}
                    onClick={() => onType(type)}
                  >
                    {employmentLabels[type]}
                  </button>
                ))}
              </div>
            </div>
            <ActiveStatusField
              value={data.active_status}
              disabled={disabled}
              onChange={(status) => change("active_status", status)}
            />
          </div>
          {(typeChanged || prn) && (
            <div id={helpId} className="emp-help">
              {typeChanged && (
                <p className="field-help">
                  Existing hour rules stay unchanged when switching type. Save
                  first, then choose <strong>Reset to defaults</strong> to apply
                  the new type&rsquo;s defaults.
                </p>
              )}
              {prn && <p className="field-help">{prnExplanation}</p>}
            </div>
          )}
          {employeeId && <ImportNames employeeId={employeeId} />}
        </fieldset>
      </div>
    </section>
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
  const maxRule = data.maximum_period === "none" ? "none" : "hours";
  const availabilityLabelId = useId();
  const availabilityHelpId = useId();
  return (
    <section className="fluent-card">
      <div className="fluent-card-head">
        <h3>Hours and limits</h3>
      </div>
      <div className="fluent-card-body">
        <fieldset className="emp-plain-fieldset" disabled={disabled}>
          <div className="emp-rule-stack">
            {/* Minimum target rule card */}
            <div className="emp-rule-card">
              <div className="emp-rule-head">
                <span className="field-label">Minimum target</span>
                <div
                  className="segmented"
                  role="group"
                  aria-label="Minimum target rule"
                >
                  {(["none", "hours", "assignments"] as const).map((rule) => (
                    <button
                      key={rule}
                      type="button"
                      disabled={disabled}
                      aria-pressed={minimumRule === rule}
                      onClick={() => onMinimumRule(rule)}
                    >
                      {minimumRuleLabels[rule]}
                    </button>
                  ))}
                </div>
              </div>
              {minimumRule !== "none" && (
                <div className="emp-rule-controls">
                  {minimumRule === "hours" ? (
                    <HoursInput
                      label="Minimum paid hours"
                      minutes={data.minimum_paid_minutes}
                      onChange={(minutes) => {
                        onMinimumEdit();
                        change("minimum_paid_minutes", minutes);
                      }}
                    />
                  ) : (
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
                            e.target.value === ""
                              ? null
                              : Number(e.target.value),
                          );
                        }}
                      />
                    </label>
                  )}
                  <div className="field-group">
                    <span className="field-label">Period</span>
                    <div
                      className="segmented segmented-fill"
                      role="group"
                      aria-label="Minimum period"
                    >
                      {(["week", "two_week"] as const).map((period) => (
                        <button
                          key={period}
                          type="button"
                          disabled={disabled}
                          aria-pressed={
                            (data.minimum_period === "none"
                              ? "week"
                              : data.minimum_period) === period
                          }
                          onClick={() => {
                            onMinimumEdit();
                            change("minimum_period", period);
                          }}
                        >
                          {periodLabels[period]}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Maximum cap rule card */}
            <div className="emp-rule-card">
              <div className="emp-rule-head">
                <span className="field-label">Maximum cap</span>
                <div
                  className="segmented"
                  role="group"
                  aria-label="Maximum cap rule"
                >
                  {(["none", "hours"] as const).map((rule) => (
                    <button
                      key={rule}
                      type="button"
                      disabled={disabled}
                      aria-pressed={maxRule === rule}
                      onClick={() =>
                        setData((d) => ({
                          ...d,
                          maximum_period:
                            rule === "none"
                              ? "none"
                              : d.maximum_period === "none"
                                ? "week"
                                : d.maximum_period,
                          maximum_paid_minutes:
                            rule === "none"
                              ? null
                              : (d.maximum_paid_minutes ?? defaultPaidMinutes),
                        }))
                      }
                    >
                      {maximumRuleLabels[rule]}
                    </button>
                  ))}
                </div>
              </div>
              {data.maximum_period !== "none" && (
                <div className="emp-rule-controls">
                  <HoursInput
                    label="Maximum paid hours"
                    minutes={data.maximum_paid_minutes}
                    onChange={(minutes) =>
                      change("maximum_paid_minutes", minutes)
                    }
                  />
                  <div className="field-group">
                    <span className="field-label">Period</span>
                    <div
                      className="segmented segmented-fill"
                      role="group"
                      aria-label="Maximum period"
                    >
                      {(["week", "two_week"] as const).map((period) => (
                        <button
                          key={period}
                          type="button"
                          disabled={disabled}
                          aria-pressed={data.maximum_period === period}
                          onClick={() => change("maximum_period", period)}
                        >
                          {periodLabels[period]}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="fluent-row emp-switch-row">
              <div>
                <div className="field-label" id={availabilityLabelId}>
                  Require explicit availability
                </div>
                <p className="field-help" id={availabilityHelpId}>
                  Only schedule when entered availability covers the full shift.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                className="fluent-switch"
                disabled={disabled}
                aria-checked={data.requires_explicit_availability}
                aria-labelledby={availabilityLabelId}
                aria-describedby={availabilityHelpId}
                onClick={() => {
                  onAvailabilityEdit();
                  change(
                    "requires_explicit_availability",
                    !data.requires_explicit_availability,
                  );
                }}
              />
            </div>
          </div>

          {(data.minimum_period === "two_week" ||
            data.maximum_period === "two_week") && (
            <p className="field-help">
              Two-week periods count from the pay-period start in Settings.
            </p>
          )}
        </fieldset>
      </div>
    </section>
  );
}

function upcomingWeekendSaturdays(todayIso: string, anchorIso: string | null) {
  const baseParsed = parseLocalDate(todayIso);
  if (!baseParsed.ok) return [];
  const dow = localWeekday(baseParsed.value);
  // Saturday of the current/upcoming weekend
  const daysToSat = dow === 6 ? 0 : dow === 0 ? -1 : 6 - dow;
  const firstSat = addLocalDays(baseParsed.value, daysToSat);
  if (!firstSat.ok) return [];
  let anchorSat: string | null = null;
  if (anchorIso) {
    const p = parseLocalDate(anchorIso);
    if (p.ok) {
      const w = localWeekday(p.value);
      if (w === 6) anchorSat = formatLocalDate(p.value);
      else if (w === 0) {
        const prev = addLocalDays(p.value, -1);
        if (prev.ok) anchorSat = formatLocalDate(prev.value);
      }
    }
  }
  const anchorEpoch = anchorSat
    ? Math.floor(Date.parse(`${anchorSat}T00:00:00Z`) / 86_400_000)
    : null;
  const items: { sat: string; label: string; works: boolean | null }[] = [];
  for (let i = 0; i < 8; i++) {
    const d = addLocalDays(firstSat.value, i * 7);
    if (!d.ok) break;
    const sat = formatLocalDate(d.value);
    const satEpoch = Math.floor(Date.parse(`${sat}T00:00:00Z`) / 86_400_000);
    const works =
      anchorEpoch === null
        ? null
        : Math.abs(Math.round((satEpoch - anchorEpoch) / 7)) % 2 === 0;
    items.push({ sat, label: displayLocalDate(sat), works });
  }
  return items;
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
  const today = useLocalToday();
  const weekends =
    data.weekend_rotation_pattern === "every_other_weekend"
      ? upcomingWeekendSaturdays(today, data.weekend_rotation_anchor_date)
      : [];
  return (
    <section className="fluent-card">
      <div className="fluent-card-head">
        <h3>Weekend and holiday rotation</h3>
      </div>
      <div className="fluent-card-body">
        <fieldset className="emp-plain-fieldset" disabled={disabled}>
          <div className="fields">
            <div className="field-group">
              <span className="field-label">Holiday group</span>
              <div
                className="segmented segmented-fill"
                role="group"
                aria-label="Holiday group"
              >
                {(["none", "a", "b"] as const).map((group) => (
                  <button
                    key={group}
                    type="button"
                    disabled={disabled}
                    aria-pressed={data.holiday_group === group}
                    onClick={() => change("holiday_group", group)}
                  >
                    {holidayGroupLabels[group]}
                  </button>
                ))}
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">Weekend rotation</span>
              <div
                className="segmented segmented-fill"
                role="group"
                aria-label="Weekend rotation"
              >
                {(["none", "every_other_weekend"] as const).map((pattern) => (
                  <button
                    key={pattern}
                    type="button"
                    disabled={disabled}
                    aria-pressed={data.weekend_rotation_pattern === pattern}
                    onClick={() => {
                      change("weekend_rotation_pattern", pattern);
                      if (pattern === "none")
                        change("weekend_rotation_anchor_date", null);
                    }}
                  >
                    {weekendPatternLabels[pattern]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {data.weekend_rotation_pattern === "every_other_weekend" && (
            <div className="emp-weekend-box">
              <div className="emp-weekend-top">
                <label className="emp-weekend-date">
                  A weekend they work
                  <input
                    type="date"
                    min="0001-01-01"
                    max="9999-12-31"
                    required
                    aria-describedby={anchorHelpId}
                    value={data.weekend_rotation_anchor_date ?? ""}
                    onChange={(e) =>
                      change(
                        "weekend_rotation_anchor_date",
                        e.target.value || null,
                      )
                    }
                  />
                </label>
                <p id={anchorHelpId} className="field-help">
                  {anchorGuidance(data.weekend_rotation_anchor_date)}
                </p>
              </div>
              {weekends.length > 0 && (
                <div
                  className="emp-weekend-strip"
                  role="group"
                  aria-label="Upcoming alternating weekends (click any weekend to anchor)"
                >
                  {weekends.map((w) => (
                    <button
                      key={w.sat}
                      type="button"
                      disabled={disabled}
                      className={`emp-weekend-pill${w.works === true ? " is-work" : w.works === false ? " is-off" : ""}`}
                      aria-pressed={w.works === true}
                      title={`Anchor rotation to weekend of ${w.label}`}
                      onClick={() =>
                        change("weekend_rotation_anchor_date", w.sat)
                      }
                    >
                      <span className="emp-weekend-pill-date">{w.label}</span>
                      <span className="emp-weekend-pill-state">
                        {w.works === true
                          ? "Work"
                          : w.works === false
                            ? "Off"
                            : "Pick"}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </fieldset>
      </div>
    </section>
  );
}

function anchorGuidance(anchor: string | null) {
  const parsed = anchor ? parseLocalDate(anchor) : null;
  if (!parsed?.ok)
    return "Pick a Saturday or Sunday below, or click any upcoming weekend pill.";
  const weekday = localWeekday(parsed.value);
  if (weekday === 0) {
    const saturday = addLocalDays(parsed.value, -1);
    return saturday.ok
      ? `Saved as Saturday ${displayLocalDate(formatLocalDate(saturday.value))}, the start of that weekend.`
      : saturday.error.message;
  }
  if (weekday === 6)
    return `Works weekend of ${displayLocalDate(formatLocalDate(parsed.value))}, then every other weekend.`;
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
  const [touched, setTouched] = useState(false);
  if (shown !== minutes) {
    setShown(minutes);
    if (parseHoursInput(text) !== minutes)
      setText(minutesToHoursInput(minutes));
  }
  const input = useRef<HTMLInputElement>(null);
  const parsed = parseHoursInput(text);
  const error =
    text !== "" && parsed === null
      ? "Enter hours like 40, 7.5 or 7:30."
      : parsed === 0
        ? "Enter more than 0 hours."
        : "";
  useEffect(() => {
    input.current?.setCustomValidity(error);
  }, [error]);
  useAnnouncement(touched ? error : "");
  return (
    <label>
      {label}
      <input
        ref={input}
        type="text"
        inputMode="decimal"
        placeholder="7.5 or 7:30"
        required
        aria-invalid={touched && error ? true : undefined}
        value={text}
        onBlur={() => setTouched(true)}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseHoursInput(e.target.value));
        }}
      />
      {touched && error && <span className="field-error">{error}</span>}
    </label>
  );
}
