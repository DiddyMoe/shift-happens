-- Warnings a manager accepted for one schedule, each with an optional note.
-- finding_id names the exact finding: it changes with the people, hours and
-- dates behind it, so a warning whose facts change is open again.
CREATE TABLE accepted_findings (
    schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    finding_id TEXT NOT NULL CHECK (length(finding_id) BETWEEN 1 AND 128),
    code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 120),
    note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 4000),
    accepted_at TEXT NOT NULL,
    PRIMARY KEY (schedule_id, finding_id)
) WITHOUT ROWID;
