-- Older occurrences have no reliable group identity. Leave them independent.
ALTER TABLE availability_entries ADD COLUMN series_id TEXT
    CHECK (series_id IS NULL OR (length(series_id) = 36 AND start_date = end_date));
CREATE UNIQUE INDEX availability_series_dates
    ON availability_entries(series_id, start_date) WHERE series_id IS NOT NULL;
