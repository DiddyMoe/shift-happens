// Plain-language text for assignment-editor findings (candidate blockers and
// warnings). Validation and finalization findings carry their own messages.
export const editorFindingLabels: Readonly<Record<string, string>> = {
  approved_pto_conflict: "Overlaps approved PTO",
  availability_hard_conflict:
    "Marked unavailable or hard-blocked during this shift",
  explicit_availability_missing:
    "Entered availability doesn't cover the full shift",
  employee_restriction: "Blocked by an employee restriction",
  shift_template_restriction: "Can't work this shift template",
  position_restriction: "Can't work this position",
  day_capability_missing: "Not set up to work day shifts",
  evening_capability_missing: "Not set up to work evening shifts",
  night_capability_missing: "Not set up to work night shifts",
  ortho_or_capability_missing: "Not set up to work ORTHO & OR",
  weekend_capability_missing: "Not set up to work weekends",
  holiday_capability_missing: "Not set up to work holidays",
  maximum_paid_minutes_exceeded: "Exceeds maximum paid hours",
  candidate_eligibility_data_incomplete: "Some eligibility data is missing",
  employee_ineligible: "Employee is inactive, archived, or missing",
  assignment_locked: "This shift is locked",
  requested_pto_overlap: "Overlaps requested PTO",
  preferred_availability_not_met: "Outside preferred availability",
  preferred_time_mismatch: "Different from preferred time of day",
  multiple_shifts_same_day: "Already working another shift this day",
  employee_assignment_overlap:
    "Overlaps another of this employee’s shifts (for example, a double shift)",
  max_consecutive_workdays: "Exceeds consecutive workday limit",
  projected_overtime: "Puts employee into weekly overtime",
  weekend_off_rotation: "Outside this employee’s weekend rotation",
  holiday_group_mismatch: "Not in the holiday group working this holiday",
  weekday_availability_missing:
    "Not set up for weekdays, and their availability doesn't cover the full shift",
  source_employee_minimum_shortfall_worsened:
    "Removing this shift leaves the previous employee further short of their minimum",
  incomplete_data: "Some rule data is missing",
};

/** A finding's label; an unmapped code still reads as words, not an identifier. */
export function editorFindingLabel(code: string): string {
  const label = editorFindingLabels[code];
  if (label) return label;
  const text = code.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
