-- A manager records when staff received the current final. Exporting a
-- document and finalizing a draft do not establish a publication date.
CREATE TABLE roster_publication (
    schedule_id TEXT PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
    published_on TEXT NOT NULL CHECK (length(published_on) = 10)
) WITHOUT ROWID;

CREATE TRIGGER clear_publication_on_reopen AFTER UPDATE OF status ON schedules
WHEN OLD.status = 'final' AND NEW.status = 'draft'
BEGIN
    DELETE FROM roster_publication WHERE schedule_id = NEW.id;
END;
