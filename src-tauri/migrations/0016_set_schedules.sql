-- An employee's standing weekly or two-week pattern of shifts. Generation
-- prefers the employee for these shifts; every work rule still applies.
-- Two-week patterns follow the two-week pay period start in Settings.
CREATE TABLE set_schedules (
    employee_id TEXT NOT NULL PRIMARY KEY REFERENCES employees(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    repeat_weeks INTEGER NOT NULL CHECK (typeof(repeat_weeks) = 'integer' AND repeat_weeks IN (1, 2)),
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 1 AND 9007199254740991)
) WITHOUT ROWID;

-- day = week index * 7 + weekday (0 = Sunday). One shift per day.
CREATE TABLE set_schedule_shifts (
    employee_id TEXT NOT NULL REFERENCES set_schedules(employee_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    day INTEGER NOT NULL CHECK (typeof(day) = 'integer' AND day BETWEEN 0 AND 13),
    shift_template_id TEXT NOT NULL REFERENCES shift_templates(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    PRIMARY KEY (employee_id, day)
) WITHOUT ROWID;
CREATE INDEX set_schedule_shifts_template ON set_schedule_shifts(shift_template_id);
