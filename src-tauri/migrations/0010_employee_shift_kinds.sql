-- "Can be scheduled for" gains day shifts, evening shifts and weekdays. Existing
-- employees keep working exactly as before: everyone stays eligible for day and
-- evening shifts, and only PRN employees start without weekdays, which is the
-- rule PRN employees already followed (ordinary weekdays only where their
-- entered availability covers the whole shift).
ALTER TABLE employees ADD COLUMN can_work_day_shift INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(can_work_day_shift) = 'integer' AND can_work_day_shift IN (0, 1));
ALTER TABLE employees ADD COLUMN can_work_evening_shift INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(can_work_evening_shift) = 'integer' AND can_work_evening_shift IN (0, 1));
ALTER TABLE employees ADD COLUMN can_work_weekdays INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(can_work_weekdays) = 'integer' AND can_work_weekdays IN (0, 1));

UPDATE employees SET can_work_weekdays = 0 WHERE employment_type = 'prn';
