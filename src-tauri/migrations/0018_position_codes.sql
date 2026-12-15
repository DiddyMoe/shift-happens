-- Built-in positions with long names show the codes the department's schedule
-- uses: B for Buyer, M for Midnight / Night Shift, P for Project and OR for
-- ORTHO & OR. A position the manager has renamed or labeled keeps its own
-- wording. Schedules made earlier keep the labels they were made with.
UPDATE shift_positions
SET display_label = CASE seed_key
        WHEN 'position_buyer' THEN 'B'
        WHEN 'position_midnight_night_shift' THEN 'M'
        WHEN 'position_project' THEN 'P'
        WHEN 'position_ortho_or' THEN 'OR'
    END,
    -- The canonical metadata format: UTC with nine fractional digits.
    updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000000Z',
    revision = revision + 1
WHERE display_label IS NULL
    AND ((seed_key = 'position_buyer' AND name = 'Buyer')
        OR (seed_key = 'position_midnight_night_shift' AND name = 'Midnight / Night Shift')
        OR (seed_key = 'position_project' AND name = 'Project')
        OR (seed_key = 'position_ortho_or' AND name = 'ORTHO & OR'));
