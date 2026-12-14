-- Reopening resets the current final's publication date. The last roster
-- staff received survives that reset and any number of unpublished revisions.
CREATE TABLE published_roster (
    schedule_id TEXT PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
    published_on TEXT NOT NULL CHECK(length(published_on) = 10),
    final_revision INTEGER NOT NULL CHECK(final_revision > 0)
) WITHOUT ROWID;

-- Slot dates, positions and times cannot change after generation. Retain only
-- the staff-facing assignment identity and label, never manager notes or locks.
CREATE TABLE published_slots (
    schedule_id TEXT NOT NULL REFERENCES published_roster(schedule_id) ON DELETE CASCADE,
    assignment_id TEXT NOT NULL REFERENCES schedule_assignments(id) ON DELETE CASCADE,
    employee_id TEXT,
    employee_name TEXT,
    PRIMARY KEY (schedule_id, assignment_id)
) WITHOUT ROWID;

CREATE TRIGGER capture_published_slots AFTER INSERT ON published_roster
BEGIN
    INSERT INTO published_slots (schedule_id, assignment_id, employee_id, employee_name)
    SELECT schedule_id, id, assigned_employee_id, employee_display_name_snapshot
    FROM schedule_assignments WHERE schedule_id = NEW.schedule_id;
END;

-- Only existing finals with a recorded handoff have a known baseline.
INSERT INTO published_roster (schedule_id, published_on, final_revision)
SELECT p.schedule_id, p.published_on, s.revision
FROM roster_publication p JOIN schedules s ON s.id = p.schedule_id
WHERE s.status = 'final';

-- SQLite checks each child table when deleting an unrelated draft's slots.
-- The schedule-first primary keys cannot answer an assignment-only lookup.
CREATE INDEX published_slots_assignment ON published_slots(assignment_id);
CREATE INDEX reopened_roster_assignment ON reopened_roster(assignment_id);

-- Employee hours and shift lists are scoped to a single schedule.
CREATE INDEX schedule_assigned_staff ON schedule_assignments(
    schedule_id, assigned_employee_id, actual_start_datetime, shift_paid_minutes_snapshot
) WHERE open_shift=0;
