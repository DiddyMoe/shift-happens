/** How many weeks a calendar can show, everywhere in the app. */
export const PERIOD_WEEKS = [1, 2, 4, 6] as const;
export type PeriodWeeks = (typeof PERIOD_WEEKS)[number];
