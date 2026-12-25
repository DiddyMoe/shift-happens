import { useId } from "react";
import { ActiveStatusField, NotesInput } from "../components/RecordFields";
import { useLocalToday } from "../hooks/useLocalToday";
import type { EmployeeData } from "../lib/employees";
import { TIMES_OF_DAY } from "../lib/timeOfDay";
import { HoursInput } from "./HoursInput";
import {
  anchorGuidance,
  defaultPaidMinutes,
  minimumRuleOf,
  upcomingWeekendSaturdays,
  withMinimumRule,
  type MinimumRule,
} from "./personRules";
import { dayText, typeChoices } from "./sentences";

/** Each editor shows one fact of the record and hands back what changed. */
export interface FactEditorProps {
  data: EmployeeData;
  change: (patch: Partial<EmployeeData>) => void;
  disabled: boolean;
}

/** A few choices side by side, one of them on. */
export function Choices<T extends string>({
  label,
  options,
  value,
  disabled,
  onChoose,
}: {
  label: string;
  options: readonly (readonly [value: T, text: string])[];
  value: T;
  disabled: boolean;
  onChoose: (value: T) => void;
}) {
  return (
    <div className="field-group">
      <span className="field-label" aria-hidden="true">
        {label}
      </span>
      <div className="segmented" role="group" aria-label={label}>
        {options.map(([option, text]) => (
          <button
            key={option}
            type="button"
            disabled={disabled}
            aria-pressed={value === option}
            onClick={() => onChoose(option)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A switch for one yes-or-no part of a fact. */
export function Check({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="person-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

const PERIOD_CHOICES = [
  ["week", "Each week"],
  ["two_week", "Every two weeks"],
] as const;

export function HoursFields({ data, change, disabled }: FactEditorProps) {
  const rule = minimumRuleOf(data);
  const minimumOptions: readonly (readonly [MinimumRule, string])[] = [
    ["none", "No minimum"],
    ["hours", "Paid hours"],
    ["assignments", "Number of shifts"],
  ];
  const applyTypical = (preset: "ft40" | "ft36" | "pt24" | "prn") => {
    if (preset === "ft40") {
      change({
        employment_type: "full_time",
        minimum_period: "week",
        minimum_paid_minutes: 2400,
        minimum_assignment_count: null,
        maximum_period: "none",
        maximum_paid_minutes: null,
      });
    } else if (preset === "ft36") {
      change({
        employment_type: "full_time",
        minimum_period: "week",
        minimum_paid_minutes: 2160,
        minimum_assignment_count: null,
        maximum_period: "none",
        maximum_paid_minutes: null,
      });
    } else if (preset === "pt24") {
      change({
        employment_type: "part_time",
        minimum_period: "week",
        minimum_paid_minutes: 1440,
        minimum_assignment_count: null,
        maximum_period: "week",
        maximum_paid_minutes: 1920,
      });
    } else {
      change({
        employment_type: "prn",
        minimum_period: "two_week",
        minimum_paid_minutes: null,
        minimum_assignment_count: 2,
        maximum_period: "none",
        maximum_paid_minutes: null,
      });
    }
  };
  const activePreset: "ft40" | "ft36" | "pt24" | "prn" | null =
    data.employment_type === "full_time" &&
    data.minimum_period === "week" &&
    data.minimum_paid_minutes === 2400 &&
    data.maximum_period === "none"
      ? "ft40"
      : data.employment_type === "full_time" &&
          data.minimum_period === "week" &&
          data.minimum_paid_minutes === 2160 &&
          data.maximum_period === "none"
        ? "ft36"
        : data.employment_type === "part_time" &&
            data.minimum_period === "week" &&
            data.minimum_paid_minutes === 1440 &&
            data.maximum_period === "week" &&
            data.maximum_paid_minutes === 1920
          ? "pt24"
          : data.employment_type === "prn" &&
              data.minimum_period === "two_week" &&
              data.minimum_paid_minutes === null &&
              data.minimum_assignment_count === 2 &&
              data.maximum_period === "none"
            ? "prn"
            : null;
  return (
    <>
      <Choices
        label="Type"
        options={typeChoices}
        value={data.employment_type}
        disabled={disabled}
        onChoose={(employment_type) => change({ employment_type })}
      />
      <div className="pill-row" role="group" aria-label="Apply typical hours">
        <span className="fine-print" style={{ alignSelf: "center" }}>
          Apply typical hours:
        </span>
        <button
          type="button"
          className="pill"
          aria-pressed={activePreset === "ft40"}
          disabled={disabled}
          onClick={() => applyTypical("ft40")}
        >
          Full-time 40h/wk
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={activePreset === "ft36"}
          disabled={disabled}
          onClick={() => applyTypical("ft36")}
        >
          3×12 (36h/wk)
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={activePreset === "pt24"}
          disabled={disabled}
          onClick={() => applyTypical("pt24")}
        >
          Part-time 24h/wk
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={activePreset === "prn"}
          disabled={disabled}
          onClick={() => applyTypical("prn")}
        >
          PRN (2 shifts/2wk)
        </button>
      </div>
      <p className="field-help">
        Changing the type alone leaves hours as they are. Pick a preset above or
        customize below.
      </p>
      <Choices
        label="At least"
        options={minimumOptions}
        value={rule}
        disabled={disabled}
        onChoose={(next) => change(withMinimumRule(data, next))}
      />
      {rule !== "none" && data.minimum_period !== "none" && (
        <div className="person-fields">
          {rule === "hours" ? (
            <HoursInput
              label="Hours"
              minutes={data.minimum_paid_minutes}
              onChange={(minimum_paid_minutes) =>
                change({ minimum_paid_minutes })
              }
            />
          ) : (
            <label>
              Shifts
              <input
                type="number"
                min={1}
                max={1000000}
                step={1}
                required
                value={data.minimum_assignment_count || ""}
                onChange={(e) =>
                  // An empty box counts as 0, so the rule stays a number of
                  // shifts and saving asks for one.
                  change({ minimum_assignment_count: Number(e.target.value) })
                }
              />
            </label>
          )}
          <Choices
            label="Counted"
            options={PERIOD_CHOICES}
            value={data.minimum_period}
            disabled={disabled}
            onChoose={(minimum_period) => change({ minimum_period })}
          />
        </div>
      )}
      <Choices
        label="At most"
        options={[
          ["none", "No maximum"],
          ["hours", "Paid hours"],
        ]}
        value={data.maximum_period === "none" ? "none" : "hours"}
        disabled={disabled}
        onChoose={(next) =>
          change(
            next === "none"
              ? { maximum_period: "none", maximum_paid_minutes: null }
              : {
                  maximum_period:
                    data.maximum_period === "none"
                      ? "week"
                      : data.maximum_period,
                  maximum_paid_minutes:
                    data.maximum_paid_minutes ?? defaultPaidMinutes,
                },
          )
        }
      />
      {data.maximum_period !== "none" && (
        <div className="person-fields">
          <HoursInput
            label="Hours"
            minutes={data.maximum_paid_minutes}
            onChange={(maximum_paid_minutes) =>
              change({ maximum_paid_minutes })
            }
          />
          <Choices
            label="Counted"
            options={PERIOD_CHOICES}
            value={data.maximum_period}
            disabled={disabled}
            onChoose={(maximum_period) => change({ maximum_period })}
          />
        </div>
      )}
      {(data.minimum_period === "two_week" ||
        data.maximum_period === "two_week") && (
        <p className="field-help">
          The two weeks count from the pay-period start in Rules.
        </p>
      )}
    </>
  );
}

export function WorksFields({ data, change, disabled }: FactEditorProps) {
  return (
    <>
      <fieldset className="person-checks" disabled={disabled}>
        <legend>Shifts</legend>
        <Check
          label="Days"
          checked={data.can_work_day_shift}
          disabled={disabled}
          onChange={(can_work_day_shift) => change({ can_work_day_shift })}
        />
        <Check
          label="Evenings"
          checked={data.can_work_evening_shift}
          disabled={disabled}
          onChange={(can_work_evening_shift) =>
            change({ can_work_evening_shift })
          }
        />
        <Check
          label="Nights"
          checked={data.can_work_night_shift}
          disabled={disabled}
          onChange={(can_work_night_shift) => change({ can_work_night_shift })}
        />
      </fieldset>
      <fieldset className="person-checks" disabled={disabled}>
        <legend>On</legend>
        <Check
          label="Weekdays"
          checked={data.can_work_weekdays}
          disabled={disabled}
          onChange={(can_work_weekdays) => change({ can_work_weekdays })}
        />
        <Check
          label="Weekends"
          checked={data.can_work_weekends}
          disabled={disabled}
          onChange={(can_work_weekends) => change({ can_work_weekends })}
        />
        <Check
          label="Holidays"
          checked={data.can_work_holidays}
          disabled={disabled}
          onChange={(can_work_holidays) => change({ can_work_holidays })}
        />
      </fieldset>
      {!data.can_work_weekdays && (
        <p className="field-help">
          On weekdays they are scheduled only when they are entered as available
          for the whole shift.
        </p>
      )}
      <fieldset className="person-checks" disabled={disabled}>
        <legend>Trained for</legend>
        <Check
          label="ORTHO & OR"
          checked={data.can_work_ortho_or}
          disabled={disabled}
          onChange={(can_work_ortho_or) => change({ can_work_ortho_or })}
        />
      </fieldset>
    </>
  );
}

const PREFERENCES = [
  ["none", "No preference"],
  ["day", "Days"],
  ["evening", "Evenings"],
  ["night", "Nights"],
] as const;

export function PrefersFields({ data, change, disabled }: FactEditorProps) {
  return (
    <Choices
      label="Prefers"
      options={PREFERENCES}
      value={data.preferred_time_of_day ?? "none"}
      disabled={disabled}
      onChoose={(choice) =>
        change({
          preferred_time_of_day:
            TIMES_OF_DAY.find((time) => time === choice) ?? null,
        })
      }
    />
  );
}

export function HolidayFields({ data, change, disabled }: FactEditorProps) {
  return (
    <Choices
      label="Holiday group"
      options={[
        ["none", "No group"],
        ["a", "Group A"],
        ["b", "Group B"],
      ]}
      value={data.holiday_group}
      disabled={disabled}
      onChoose={(holiday_group) => change({ holiday_group })}
    />
  );
}

export function WeekendFields({ data, change, disabled }: FactEditorProps) {
  const helpId = useId();
  const today = useLocalToday();
  const weekendsOff = !data.can_work_weekends;
  const rotating =
    !weekendsOff && data.weekend_rotation_pattern === "every_other_weekend";
  const weekends = rotating
    ? upcomingWeekendSaturdays(today, data.weekend_rotation_anchor_date)
    : [];
  return (
    <>
      {weekendsOff && (
        <p className="notice notice-info">
          This person does not work weekends (change under “Works”). Weekend
          rotation is disabled until weekends are enabled.
        </p>
      )}
      <Choices
        label="Weekends"
        options={[
          ["none", "No rotation"],
          ["every_other_weekend", "Every other weekend"],
        ]}
        value={data.weekend_rotation_pattern}
        disabled={disabled || weekendsOff}
        onChoose={(weekend_rotation_pattern) =>
          change({
            weekend_rotation_pattern,
            ...(weekend_rotation_pattern === "none"
              ? { weekend_rotation_anchor_date: null }
              : {}),
          })
        }
      />
      {rotating && (
        <>
          <div className="person-fields">
            <label>
              A weekend they work
              <input
                type="date"
                min="0001-01-01"
                max="9999-12-31"
                required
                aria-describedby={helpId}
                value={data.weekend_rotation_anchor_date ?? ""}
                onChange={(e) =>
                  change({
                    weekend_rotation_anchor_date: e.target.value || null,
                  })
                }
              />
            </label>
          </div>
          <p id={helpId} className="field-help">
            {anchorGuidance(data.weekend_rotation_anchor_date)}
          </p>
          {weekends.length > 0 && (
            <div
              className="person-weekends"
              role="group"
              aria-label="Coming weekends. Choose one they work"
            >
              {weekends.map((weekend) => (
                <button
                  key={weekend.sat}
                  type="button"
                  disabled={disabled}
                  aria-pressed={weekend.works === true}
                  onClick={() =>
                    change({ weekend_rotation_anchor_date: weekend.sat })
                  }
                >
                  <b>{dayText(weekend.sat)}</b>
                  <span>
                    {weekend.works === null
                      ? "Pick"
                      : weekend.works
                        ? "Works"
                        : "Off"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

export function AvailabilityFields({
  data,
  change,
  disabled,
}: FactEditorProps) {
  return (
    <>
      <Check
        label="Schedule only when entered as available"
        checked={data.requires_explicit_availability}
        disabled={disabled}
        onChange={(requires_explicit_availability) =>
          change({ requires_explicit_availability })
        }
      />
      <p className="field-help">
        The entered hours must cover the whole shift. Enter them on the Time off
        page.
      </p>
    </>
  );
}

export function NameFields({ data, change, disabled }: FactEditorProps) {
  return (
    <div className="person-fields person-names">
      <label>
        First name
        <input
          required
          maxLength={240}
          disabled={disabled}
          value={data.first_name}
          onChange={(e) => change({ first_name: e.target.value })}
        />
      </label>
      <label>
        Last name
        <input
          required
          maxLength={240}
          disabled={disabled}
          value={data.last_name}
          onChange={(e) => change({ last_name: e.target.value })}
        />
      </label>
      <label>
        Name on schedules
        <input
          required
          maxLength={240}
          disabled={disabled}
          value={data.display_name}
          onChange={(e) => change({ display_name: e.target.value })}
        />
      </label>
    </div>
  );
}

export function StatusFields({ data, change, disabled }: FactEditorProps) {
  return (
    <>
      <ActiveStatusField
        value={data.active_status}
        disabled={disabled}
        onChange={(active_status) => change({ active_status })}
      />
      <p className="field-help">
        Inactive people stay on past schedules and are left out of new ones.
      </p>
    </>
  );
}

export function NotesFields({ data, change, disabled }: FactEditorProps) {
  return (
    <NotesInput
      label="Notes"
      value={data.notes}
      rows={4}
      disabled={disabled}
      onChange={(notes) => change({ notes: notes || null })}
    />
  );
}
