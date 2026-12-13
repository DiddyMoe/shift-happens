-- The latest final roster at the time of reopening. Slot dates, positions and
-- times are immutable on schedule_assignments. Keep employee labels even when
-- the profile is later renamed or removed. No historical identity is a live FK.
CREATE TABLE reopened_roster (
    schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    assignment_id TEXT NOT NULL REFERENCES schedule_assignments(id) ON DELETE CASCADE,
    final_revision INTEGER NOT NULL CHECK(final_revision > 0),
    employee_id TEXT,
    employee_name TEXT,
    PRIMARY KEY (schedule_id, assignment_id)
) WITHOUT ROWID;
