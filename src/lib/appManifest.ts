import { THEMES } from "./themes";

/**
 * Single Source of Truth (SSoT) for Shift Happens navigation, feature metadata,
 * Welcome Guide tour cards, Help topics, Command Palette actions, and printable
 * quick-reference content.
 *
 * Update routes, labels, or feature summaries here once and Sidebar, Welcome,
 * Help (F1), Printable Quick Reference, and Ctrl+K Quick Jump stay in sync.
 */

export const managerRoutes = [
  {
    path: "/",
    key: "schedule",
    label: "Schedule",
    group: "workspace",
    detail:
      "Generate drafts, edit shifts on the board, review issues, finalize, print, and export",
  },
  {
    path: "/schedules",
    key: "schedules",
    label: "All schedules",
    group: "workspace",
    detail:
      "Compare drafts, track publication deadlines, copy a week, import a schedule and review coverage or fairness history",
  },
  {
    path: "/employees",
    key: "employees",
    label: "Employees",
    group: "people",
    detail:
      "Staff profiles, hour targets, weekend and holiday rotations, and all restrictions",
  },
  {
    path: "/availability-pto",
    key: "availability_pto",
    label: "Availability & PTO",
    group: "people",
    detail: "When staff can work and their requested or approved time off",
  },
  {
    path: "/shift-templates",
    key: "shift_templates",
    label: "Shift templates",
    group: "setup",
    detail:
      "Shift hours, paid time, night and recovery flags, and board magnet colors",
  },
  {
    path: "/positions-coverage",
    key: "positions_coverage",
    label: "Positions & coverage",
    group: "setup",
    detail: "Department roles and how many staff each day or holiday needs",
  },
  {
    path: "/holidays",
    key: "holidays",
    label: "Holidays",
    group: "setup",
    detail:
      "Holiday dates, alternating group rotation, and custom holiday staffing",
  },
  {
    path: "/backup",
    key: "backup",
    label: "Backup",
    group: "utility",
    detail: "Save a complete verified backup file or restore from one",
  },
  {
    path: "/settings",
    key: "settings",
    label: "Settings",
    group: "utility",
    detail:
      "Color themes, workweek and pay-period rules, rest limits, and welcome guide",
  },
  {
    path: "/about",
    key: "about",
    label: "About",
    group: "footer",
    detail: "App version, local database health, intended use, and licenses",
  },
] as const;

export type ManagerRoute = (typeof managerRoutes)[number];
export type ManagerRouteKey = ManagerRoute["key"];

/** Addresses of screens merged into Schedule, kept so old links still work. */
export const legacyRoutes = [
  "/schedule-editor",
  "/validation",
  "/generate-schedule",
] as const;

export const routeByKey: Record<ManagerRouteKey, ManagerRoute> =
  Object.fromEntries(
    managerRoutes.map((route) => [route.key, route]),
  ) as Record<ManagerRouteKey, ManagerRoute>;

function keysFor(group: ManagerRoute["group"]) {
  return managerRoutes
    .filter((route) => route.group === group)
    .map((route) => route.key);
}

export const navGroups = [
  { label: null, keys: keysFor("workspace") },
  { label: "People", keys: keysFor("people") },
  { label: "Setup", keys: keysFor("setup") },
];
export const utilityKeys = keysFor("utility");

/**
 * Welcome Guide workspace tour cards, explicitly anchored to live routes in
 * `managerRoutes` so layout and naming updates stay accurate automatically.
 */
export const welcomeTourAreas: readonly {
  readonly id: string;
  readonly title: string;
  readonly routeKeys: readonly ManagerRouteKey[];
  readonly summary: string;
}[] = [
  {
    id: "schedule",
    title: "Schedule & board",
    routeKeys: ["schedule", "schedules"],
    summary:
      "Generate a monthly or custom draft, view shifts by staff or position, jump between weeks, review rule issues, and finalize when you are ready to print or export.",
  },
  {
    id: "people",
    title: "Employees & availability",
    routeKeys: ["employees", "availability_pto"],
    summary:
      "Keep staff profiles, hour limits, rotations, and every restriction organized in clear tabs, alongside employee availability and time-off requests.",
  },
  {
    id: "setup",
    title: "Shifts, coverage & holidays",
    routeKeys: ["shift_templates", "positions_coverage", "holidays"],
    summary:
      "Customize shift hours, board colors, daily staffing targets, and alternating holiday sets. Ready-to-use defaults are already pre-loaded for you.",
  },
  {
    id: "settings",
    title: "Themes, rules & backups",
    routeKeys: ["settings", "backup"],
    summary: `Choose from ${THEMES.length} accessible color themes, configure workweek and rest rules, reopen this welcome guide anytime, and save verified local backups.`,
  },
];

/** One-time setup steps, aligned between Help and the printed quick reference. */
export const setupSteps = [
  {
    path: routeByKey.settings.path,
    title: "Check settings",
    detail:
      "Set your workweek start, two-week pay period start, rest limits, and preferred color theme.",
  },
  {
    path: routeByKey.employees.path,
    title: "Add employees",
    detail:
      "Add staff individually or import a roster. Review hour targets, eligible shifts, rotations and restrictions.",
  },
  {
    path: routeByKey.shift_templates.path,
    title: "Review shift templates",
    detail:
      "Confirm shift times, paid hours, night or recovery flags, and board colors.",
  },
  {
    path: routeByKey.positions_coverage.path,
    title: "Review positions & coverage",
    detail:
      "Verify department roles and make sure every weekday has a default coverage template.",
  },
  {
    path: routeByKey.availability_pto.path,
    title: "Enter availability & PTO",
    detail:
      "Record when staff can work and log time off. Approved PTO blocks shifts; requested PTO adds a warning.",
  },
  {
    path: routeByKey.holidays.path,
    title: "Review holidays",
    detail:
      "Check yearly holiday dates, group rotations, and any date collisions before drafting.",
  },
] as const;

/** Routine workflow for each schedule period. */
export const monthlySteps = [
  {
    path: "/?open=generate",
    title: "Generate a draft",
    detail:
      "Open Generate on Schedule to fill a calendar month or custom date range automatically.",
  },
  {
    path: "/",
    title: "Adjust the board",
    detail:
      "Click any shift magnet to compare eligible staff, reassign or open the shift, add a note, or lock it.",
  },
  {
    path: "/?open=issues",
    title: "Review issues",
    detail:
      "Open Issues to inspect errors and warnings. Checks refresh automatically as you edit.",
  },
  {
    path: "/",
    title: "Finalize",
    detail:
      "Fix any blocking errors, review remaining warnings, and finalize to mark the schedule ready to share.",
  },
  {
    path: "/",
    title: "Print or export",
    detail:
      "Print a clean landscape summary directly or export to Excel (.xlsx) or PDF.",
  },
  {
    path: routeByKey.backup.path,
    title: "Save a backup",
    detail:
      "Keep a verified copy of your data on a hospital-approved network drive or encrypted device.",
  },
] as const;

export const scheduleLabels = [
  {
    term: "Draft",
    meaning: "Open for editing, generating, and rule checks.",
  },
  {
    term: "Final",
    meaning:
      "Read-only for printing and sharing. You can reopen a final schedule as a draft anytime.",
  },
  {
    term: "Archived",
    meaning:
      "Kept as a read-only historical record and hidden from your daily schedule switcher.",
  },
  {
    term: "Current",
    meaning: "The schedule that opens automatically when you start the app.",
  },
  {
    term: "Most recent",
    meaning: "Shown automatically when no schedule is marked as current.",
  },
] as const;

export const howTo = [
  {
    title: "Import a roster",
    text: [
      "In Employees, choose Import roster. Download the header template or copy it into a spreadsheet. Enter one employee per row, using Full-time, Part-time or PRN. Display name and holiday group can be blank.",
      "Choose an XLSX file, CSV or TSV, or paste cells with the header. Preview the rows and decide each name match. Invalid rows are skipped. Import adds active profiles with standard defaults. Review eligibility and hours before generating.",
    ],
  },
  {
    title: "Import a schedule from Excel",
    text: [
      "In All schedules, choose Import a schedule and pick an XLSX file with one row per person and one column per date. Codes such as T1, B, P, M and OR become shifts. A cell with two codes, such as T1/T4, T2/T5, T3/T4 or T3/T5, is a double shift: each shift goes in at its own time, hours the shifts share count once, and each shift keeps its own lunch. Blue cells become approved days off and grey cells become unavailable days. Comments in the file are never read.",
      "Connect each name on the sheet to someone on the staff list, add them as a new employee, or skip their days. Click days to connect only some of them. Names you connect are remembered for the next import and listed on the employee's profile, where you can forget them.",
      "Review the shifts and issues before importing as a new draft. Project days and shifts with no open coverage line are added as extra shifts. A shift that can't be assigned, such as one during approved time off, stays open or is left out. Shifts with warnings are still imported.",
    ],
  },
  {
    title: "Enter recurring availability and review PTO",
    text: [
      "Select Availability on the timeline and drag across dates, or use Shift with Left or Right and press Enter. Choose Repeat on selected weekdays. Select the weekdays and uncheck exceptions. Each date is saved individually so you can edit it later.",
      "Choose Review & approve on a pending request. Check affected shifts across active schedules. Follow a shift link to review staffing or save the PTO decision. Approving PTO leaves assignments in place.",
    ],
  },
  {
    title: "Give someone a set schedule",
    text: [
      "In Employees, open the employee and choose Schedule & time off. Under Set schedule, choose whether it repeats every week or every two weeks, then pick a shift for each day they normally work. Choose No set shift for every day to remove it.",
      "Generate offers each person their set shifts first and keeps them for those shifts. Time off, restrictions and work rules still apply, so a set shift can go to someone else or stay open. Two-week set schedules count week 1 from the two-week pay period start in Settings.",
    ],
  },
  {
    title: "Build a draft schedule",
    text: [
      "Open Schedule and choose Generate to pick a calendar month or custom date range. Shift Happens suggests a draft name automatically and fills each required shift using your staff rules, availability, and rotations.",
      "Automatic drafting never schedules two shifts for the same person on one day, breaks your minimum rest or recovery settings, or exceeds your consecutive-day limit. Whenever no eligible staff member fits within those rules, the shift stays open so you can review it directly.",
      "Open shifts still need coverage. Select one to review candidates and warnings before assigning it manually.",
      "To reuse a week, open All schedules and choose Copy a week. Review changes to staffing and coverage before creating a separate draft. The current schedule stays selected.",
      "To add a one-off shift, such as a Project day, choose More schedule actions → Add a shift on a draft. Only added shifts can be removed; mark a coverage shift open instead.",
    ],
  },
  {
    title: "Compare schedules and review fairness",
    text: [
      "In All schedules, choose Compare drafts for two active drafts covering the same dates. Review shortfalls, weekly overtime and rule findings. Open any changed shift to inspect it.",
      "Set Publish before start in Settings to show target dates for active drafts. Due soon includes overdue rosters still in progress and targets through seven days from today. Clear the field to turn reminders off.",
      "Use Coverage history to compare open slots by position and weekday. Expand a gap count to see dates. Record the actual staff publication date for each active final to see lead time. Reopening resets the date and keeps the last staff roster for comparison.",
      "Open Fairness history from All schedules or the Fairness view. Choose an end date and select final schedules. Resolve overlapping dates before comparing scheduled hours, nights and weekends. Sort by night or weekend share to compare each person’s percentage of scheduled shifts. Expand a count to see dates.",
    ],
  },
  {
    title: "Review and fix issues",
    text: [
      "Open Issues in the Schedule command bar to review every rule check for the active schedule. Blocking errors—such as approved PTO conflicts or employee restrictions—must be resolved before you can finalize. Warnings—such as open shifts, overtime, or unmet preferences—can be confirmed and accepted when finalizing.",
      "Click any issue to jump straight to that shift on the board. When you finish editing, Shift Happens refreshes the checks automatically.",
    ],
  },
  {
    title: "Finalize or reopen a schedule",
    text: [
      "Choose Finalize when you are ready to lock a schedule for sharing. Shift Happens checks your rules automatically and lets you confirm any remaining warnings or open shifts in a single step.",
      "Under Adjacent schedules, choose the previous and next final rosters where available. Review rest, overlaps and split workweeks separately from the draft checks.",
      "More schedule actions → Changes since publication compares staffing with the last roster staff received. Print the changes before recording a new publication date on a final roster. Only recording publication replaces this comparison.",
      "Reopen as draft saves the previous final assignments. After editing, choose More schedule actions and Changes since last final to print a list of affected people and newly open shifts.",
    ],
  },
  {
    title: "Cover a last-minute call-off",
    text: [
      "Choose Cover a call-off under More schedule actions or from a shift affected by PTO. Select the employee and actual absence window. Reopen a final schedule before editing. Review each shift, projected hours and rest gaps, then choose a replacement.",
      "If assigning someone causes overtime or exceeds their hour limit, Shift Happens displays each warning so you can confirm before saving. Approved PTO and employee restrictions still block ineligible assignments.",
      "Record any time off separately in Availability & PTO. Review the changes before finalizing again.",
    ],
  },
  {
    title: "Print or export",
    text: [
      "The wall grid offers Letter or A4 landscape. Choose Larger text or Fit week to one sheet. Check wrapped names and the estimated print pages. Very long weeks continue on another sheet.",
      "Print opens a paper preview where you can choose a monochrome-safe breakroom wall grid (by staff), a compact summary table, or the full shift detail log. Export saves an Excel workbook (.xlsx) or PDF using the schedule exactly as currently saved.",
      "Staff copy excludes notes and internal IDs. Choose Manager detail for internal records. Check the preview before sharing. Use Excel for names outside the PDF font’s supported Latin scripts.",
    ],
  },
  {
    title: "Back up and restore",
    text: [
      "Use Backup to save a single verified copy of all your staff, rules, and schedules. Saving a backup after finalizing each period—and storing it on a department network drive—protects your work if a computer fails.",
      "Restoring from a backup replaces your current data after automatically saving a safety copy first, then restarts Shift Happens.",
    ],
  },
  {
    title: "Archive or delete a schedule",
    text: [
      "Archiving removes an older schedule from your everyday switcher while keeping it available to view, print, or export under All schedules.",
      "Deleting permanently removes a draft that was never finalized, such as a test run. Once a schedule has been finalized, it is retained as a workplace record and can only be archived.",
    ],
  },
  {
    title: "Archive or delete an employee",
    text: [
      "Archiving keeps a former staff member on past schedules but leaves them out of new ones.",
      "Deleting permanently removes an employee who isn't on any schedule, such as a duplicate or someone added by mistake, along with their availability, time off, and restrictions. Archive anyone listed on a schedule that was ever finalized, including its saved final and published rosters. For other drafts, take the employee off the draft or delete the draft first.",
    ],
  },
  {
    title: "Customize appearance & welcome guide",
    text: [
      `Shift Happens includes ${THEMES.length} color themes—covering classic, low-glare clinical, warm paper, focused dark, high-contrast WCAG AAA, and colorblind-safe palettes. Switch anytime from Settings → Appearance & themes or the lighting and theme button in the sidebar footer.`,
      "To revisit the first-time walkthrough or check your setup progress, open Settings → Welcome & system and select Open welcome guide.",
    ],
  },
] as const;

/** The one shortcut list: Help, the Welcome guide (first six) and the "?"
 * overlay all show it, so a shortcut is described in one place. */
export const shortcutCategories = [
  "Navigation",
  "Board editing",
  "Selection and swaps",
  "Views and tools",
] as const;

export const shortcuts: readonly {
  readonly keys: string;
  readonly action: string;
  readonly category: (typeof shortcutCategories)[number];
}[] = [
  {
    keys: "Ctrl+K",
    action: "Open quick jump (screens, actions, and themes)",
    category: "Navigation",
  },
  {
    keys: "Ctrl+I",
    action: "Open the Inbox (pending PTO, due drafts, publication & backup)",
    category: "Navigation",
  },
  {
    keys: "Ctrl+B",
    action: "Collapse or expand the navigation sidebar",
    category: "Navigation",
  },
  {
    keys: "/",
    action: "Focus the staff or position filter on Schedule",
    category: "Navigation",
  },
  {
    keys: "F1",
    action: "Open help and quick reference",
    category: "Navigation",
  },
  {
    keys: "Ctrl+Z",
    action: "Undo the last shift edit or swap (Schedule)",
    category: "Board editing",
  },
  {
    keys: "Ctrl+Y or Ctrl+Shift+Z",
    action: "Redo a shift edit or swap (Schedule)",
    category: "Board editing",
  },
  {
    keys: "?",
    action: "Show these keyboard shortcuts",
    category: "Navigation",
  },
  {
    keys: "Ctrl+P",
    action: "Open Print preview for the active schedule",
    category: "Views and tools",
  },
  {
    keys: "F",
    action: "Show or hide the free staff panel (Schedule)",
    category: "Views and tools",
  },
  {
    keys: "Arrow keys",
    action:
      "Left and right step through shifts and daily coverage. Up and down stay on one day.",
    category: "Views and tools",
  },
  {
    keys: "Home / End",
    action: "Jump to the first or last board control",
    category: "Views and tools",
  },
  {
    keys: "PgUp / PgDn",
    action: "Change periods while focused on the schedule grid",
    category: "Views and tools",
  },
  {
    keys: "R / S / L / O",
    action: "On a focused shift: Reassign, Swap, Lock/Unlock, or Mark open",
    category: "Board editing",
  },
  {
    keys: "B",
    action: "Turn quick-fill mode on or off on the staff schedule board",
    category: "Board editing",
  },
  {
    keys: "Ctrl/Shift+Click",
    action: "Multi-select shifts for batch Lock, Unlock, or Mark open",
    category: "Selection and swaps",
  },
  {
    keys: "Escape",
    action: "Close the open dialog, drawer, or cancel swap",
    category: "Selection and swaps",
  },
  {
    keys: "Tab / Shift+Tab",
    action:
      "Move between controls or enter and leave the board at the last focused shift",
    category: "Navigation",
  },
  {
    keys: "Alt+Left / Alt+Right",
    action: "Navigate back or forward",
    category: "Navigation",
  },
];

export const privacy = [
  {
    title: "Local-only storage",
    text: "All staff, rules, and schedules remain on this computer inside your Windows user profile. Shift Happens requires no accounts, makes no network connections, and sends no telemetry. You can inspect or copy the exact storage path on About.",
  },
  {
    title: "No patient or medical details",
    text: "Shift and schedule notes are strictly for administrative staffing context. Never enter patient details, diagnoses, or medical leave reasons—those belong in your hospital's clinical and HR systems.",
  },
  {
    title: "Protecting your files",
    text: "Windows account sign-in and full-disk encryption (such as BitLocker) protect your local data, so always lock your computer (Windows+L) when stepping away. Saved backups, exports, and printouts are standard unencrypted files—store them only in hospital-approved locations.",
  },
  {
    title: "Record retention",
    text: "Finalized schedules cannot be deleted—only archived—so your department keeps an accurate scheduling record. Follow your hospital's retention policy (federal wage-and-hour guidelines typically expect work schedules to be kept for at least two years).",
  },
] as const;

export const limitations = [
  "Designed for one department manager on one Windows computer, with no employee self-service, cloud sync, or automatic updates.",
  "Hour totals, minimums, maximums, and overtime reflect only the open schedule, not shifts worked elsewhere. Period minimums are enforced in full only when the schedule covers the entire period.",
  "Automatic generation and rule enforcement use the active schedule. Finalize also offers a separate advisory review of overlaps, rest and weekly overtime across selected adjacent final rosters.",
  "Shift Happens is an administrative scheduling aid and supplements—rather than replaces—your hospital's official scheduling, timekeeping, and payroll systems.",
] as const;

/** Shared scheduling-notes compliance reminder used across forms. */
export const NOTES_PLACEHOLDER =
  "Scheduling notes only — do not enter patient or medical details.";
