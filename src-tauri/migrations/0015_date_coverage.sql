-- Store only deviations from the resolved weekday or holiday template.
-- Historical assignments already retain their own counts and source IDs.
CREATE TABLE date_coverage (
    operational_date TEXT NOT NULL CHECK (
        date(operational_date, '+0 days') IS operational_date AND
        operational_date BETWEEN '0001-01-01' AND '9999-12-31'
    ),
    item_id TEXT NOT NULL REFERENCES coverage_template_items(id),
    required_count INTEGER NOT NULL CHECK (typeof(required_count) = 'integer' AND required_count BETWEEN 0 AND 100),
    item_revision INTEGER NOT NULL CHECK (item_revision > 0),
    shift_revision INTEGER NOT NULL CHECK (shift_revision > 0),
    holiday_id TEXT REFERENCES holidays(id),
    PRIMARY KEY(operational_date, item_id)
) WITHOUT ROWID;
CREATE INDEX date_coverage_item ON date_coverage(item_id);
CREATE INDEX date_coverage_holiday ON date_coverage(holiday_id);
