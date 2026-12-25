import { THEMES } from "./themes";

/**
 * Single Source of Truth (SSoT) for Shift Happens navigation, feature metadata,
 * Welcome Guide tour cards, Help topics, Command Palette actions, and printable
 * quick-reference content.
 *
 * Update routes, labels, or feature summaries here once and AppRail, Welcome,
 * Help (F1), Printable Quick Reference, and Ctrl+K Find stay in sync.
 */

export const managerRoutes = [
  {
    path: "/",
    key: "schedule",
    label: "Schedule",
    group: "workspace",
    detail:
      "Build a draft, change shifts on the board, review problems, finalize, print and export",
  },
  {
    path: "/inbox",
    key: "inbox",
    label: "Inbox",
    group: "inbox",
    detail:
      "Late schedules, time-off requests, backup reminders and where you stopped",
  },
  {
    path: "/schedules",
    key: "schedules",
    label: "All schedules",
    group: "workspace",
    detail:
      "Every schedule by month and what to publish next, plus importing, copying a week, comparing drafts, and fairness and coverage history",
  },
  {
    path: "/employees",
    key: "employees",
    label: "Staff",
    group: "people",
    detail:
      "One sheet per person: hours, weekends and holidays, a set schedule and what they never work",
  },
  {
    path: "/availability-pto",
    key: "availability_pto",
    label: "Time off",
    group: "people",
    detail:
      "Requests to answer, and everyone's time off and availability on one calendar",
  },
  {
    path: "/shift-templates",
    key: "shift_templates",
    label: "Shifts",
    group: "setup",
    detail:
      "Shift codes and times, paid hours, night and rest rules, and card colors",
  },
  {
    path: "/positions-coverage",
    key: "positions_coverage",
    label: "Weekly needs",
    group: "setup",
    detail:
      "How many people each position needs each day, one date at a time, and coverage plans for holidays",
  },
  {
    path: "/holidays",
    key: "holidays",
    label: "Holidays",
    group: "setup",
    detail:
      "Holiday dates, the groups that take turns, and staffing on a holiday",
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
    label: "Rules & appearance",
    group: "utility",
    detail:
      "Rest between shifts, days in a row, work week and pay periods, publish reminders, color themes and the layout",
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
 * Welcome Guide tour cards, one for each place in the navigation. They link to
 * live routes in `managerRoutes`, so names stay accurate automatically.
 */
export const welcomeTourAreas: readonly {
  readonly id: string;
  readonly title: string;
  readonly routeKeys: readonly ManagerRouteKey[];
  readonly summary: string;
}[] = [
  {
    id: "inbox",
    title: "Inbox",
    routeKeys: ["inbox"],
    summary:
      "The app opens here. Late schedules, open shifts and time-off requests wait in one list, most urgent first, with live context and instant actions beside each item.",
  },
  {
    id: "schedule",
    title: "Schedule",
    routeKeys: ["schedule", "schedules"],
    summary:
      "Build a draft, then change it on the board for 1, 2, 4 or 6 weeks at a time. Review what is left, make the schedule final, and print or export it.",
  },
  {
    id: "people",
    title: "People",
    routeKeys: ["employees", "availability_pto"],
    summary:
      "One sheet per person for hours, weekends, a set schedule and what they never work. Time off shows everyone's requests and days off on one calendar.",
  },
  {
    id: "setup",
    title: "Setup",
    routeKeys: [
      "shift_templates",
      "positions_coverage",
      "settings",
      "holidays",
      "backup",
    ],
    summary: `Shift times, how many people each day needs, rest rules, holidays, backups and ${THEMES.length} color themes. Common shifts, positions and holidays are already filled in.`,
  },
];

/** One-time setup steps, aligned between Help and the printed quick reference. */
export const setupSteps = [
  {
    path: routeByKey.settings.path,
    title: "Check the rules",
    detail:
      "Set the day your work week starts, the first day of a pay period, the least rest between shifts and the most days in a row.",
  },
  {
    path: routeByKey.employees.path,
    title: "Add your people",
    detail:
      "Add people one at a time or import a roster. Check each person's hours, weekends and what they never work.",
  },
  {
    path: routeByKey.shift_templates.path,
    title: "Review shifts",
    detail:
      "Check the shift times, the paid hours, which shifts are nights and the card colors.",
  },
  {
    path: routeByKey.positions_coverage.path,
    title: "Review weekly needs",
    detail:
      "Check how many people each position needs on every day of a normal week.",
  },
  {
    path: routeByKey.availability_pto.path,
    title: "Enter time off and availability",
    detail:
      "Approved time off keeps a person off the schedule. A request only adds a warning until you answer it.",
  },
  {
    path: routeByKey.holidays.path,
    title: "Review holidays",
    detail:
      "Check this year's dates, which group works each holiday, and holidays that fall on the same day.",
  },
] as const;

/** Routine workflow for each schedule period. */
export const monthlySteps = [
  {
    path: "/?open=generate",
    title: "Build a draft",
    detail:
      "Choose a calendar month or other dates. The draft fills every shift it can within your rules.",
  },
  {
    path: "/",
    title: "Adjust the board",
    detail:
      "Choose any shift to see who could work it, give it to someone else, add a note or lock it.",
  },
  {
    path: "/?open=issues",
    title: "Review what needs a look",
    detail:
      "Open the checks to see problems and warnings, grouped by cause. They refresh as you edit.",
  },
  {
    path: "/",
    title: "Finalize",
    detail: "Fix problems, accept the warnings that are fine, then finalize.",
  },
  {
    path: "/",
    title: "Print or export",
    detail:
      "Print one page for the wall or a calendar for each person, or export to Excel (.xlsx) or PDF.",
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
    meaning: "Open for editing, building, and rule checks.",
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
    meaning: "The schedule that opens when you choose Schedule.",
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
      "In People, choose Import roster. Download the header template or copy it into a spreadsheet. Enter one person per row, using Full-time, Part-time or PRN. Display name and holiday group can be blank.",
      "Choose an XLSX file, CSV or TSV, or paste cells with the header. Preview the rows and decide each name match. Invalid rows are skipped. Import adds active people with standard defaults. Check their hours and what they never work before you build a draft.",
    ],
  },
  {
    title: "Import a schedule from Excel",
    text: [
      "In All schedules, choose Tools → Import schedule and pick an XLSX file with one row per person and one column per date. Codes such as T1, B, P, M and OR become shifts. A cell with two codes, such as T1/T4, T2/T5, T3/T4 or T3/T5, is a double shift: each shift goes in at its own time, hours the shifts share count once, and each shift keeps its own lunch. Blue cells become approved days off and grey cells become unavailable days. Comments in the file are never read.",
      "Connect each name on the sheet to someone on the staff list, add them as a new person, or skip their days. Click days to connect only some of them. Names you connect are remembered for the next import, except a name used on several rows for different people. They are listed on that person's sheet in People, where you can forget them.",
      "Review the shifts and issues before importing as a new draft. Project days, and shifts beyond what the weekly needs ask for, are added as extra shifts. A shift that can't be assigned, such as one during approved time off, stays open or is left out. Shifts with warnings are still imported.",
    ],
  },
  {
    title: "Enter time off and answer requests",
    text: [
      "In People, open Time off. On the calendar, drag across the days in someone's row and choose what they are: approved time off, a request, or days they can't, can or would like to work. With the keyboard, hold Shift, press Left or Right, then press Enter. For the same weekday every week, choose Repeat on selected weekdays and untick the exceptions. Each date is saved on its own, so you can change one later.",
      "Waiting requests are listed beside the calendar and in the Inbox. Each one names the shifts it affects. Approve or deny it there, and choose Undo if you change your mind. Approving never moves a shift: the person stays on it until you give it to someone else, and the schedule can't be made final before then.",
    ],
  },
  {
    title: "Give someone a set schedule",
    text: [
      "In People, choose the person, then choose Change beside Set schedule. Choose whether it repeats every week or every two weeks, then pick a shift for each day they normally work. To remove it, choose Clear all, or choose Off for every day, then save.",
      "A new draft offers each person their set shifts first and keeps them for those shifts. Time off, restrictions and work rules still apply, so a set shift can go to someone else or stay open. Two-week set schedules count week 1 from the pay period start in Rules.",
    ],
  },
  {
    title: "Build a draft schedule",
    text: [
      "In All schedules, choose Start or Plan beside the dates, or choose Tools → New schedule, other dates. Shift Happens suggests a name and fills each shift using your rules, availability and rotations.",
      "Automatic drafting never schedules two shifts for the same person on one day, breaks your minimum rest or recovery settings, or exceeds your consecutive-day limit. If nobody fits within those rules, the shift stays open for you to decide.",
      "To plan part of a draft again, choose More schedule actions → Lock and rebuild. Lock the shifts you want to keep, then choose Rebuild. It changes as little as it can, and Undo takes the whole rebuild back.",
      "To reuse a week, open All schedules and choose Tools → Copy a week. Review changes to staffing and coverage before creating a separate draft. The current schedule stays selected.",
      "To add a one-off shift, such as a Project day, choose More schedule actions → Add extra shift on a draft. For an early-morning shift that belongs to the night before, set Timing to Starts next day. Only added shifts can be removed; mark a coverage shift open instead.",
    ],
  },
  {
    title: "Fill open shifts",
    text: [
      "Shifts filled, along the bottom of the schedule, gives the filled and needed shifts of each day. 5/6 means one shift is still open. Choose an open day to see who can take its open shift.",
      "In Staff view, choose an open shift to sort everyone into ready, possible with a trade-off, and not possible. Choose the hours in a person’s row to assign it. Show as a list opens the same people in a panel, sometimes with a move for two people.",
      "To fill several in a row, press B or choose Stamp beside Open shifts. Only people who could take the shift stay lit. Select one to give it to them, and the next open shift is picked up for you. Press Escape to stop. Each one is saved at once, and Undo takes it back.",
    ],
  },
  {
    title: "Type a change",
    text: [
      "Press Ctrl+K or choose Find in the left rail on any screen to open the command bar. On an open schedule, type a name, a day and a shift, such as “maria fri t1”, to preview changes live on the board before pressing Enter, or press Shift+Enter to stage multiple changes in a row.",
      "You can also type time off, a call-off, a swap or taking someone off a shift, jump to a person or a date, or prefix with ? to search Help. If something could mean two things, you are asked which one.",
    ],
  },
  {
    title: "Compare schedules and review fairness",
    text: [
      "In All schedules, choose Tools → Compare drafts for two active drafts covering the same dates. Review shortfalls, weekly overtime and rule findings. Open any changed shift to inspect it.",
      "In Rules, say how long before it starts each schedule should reach staff. The Inbox and All schedules then show the date for every draft and say when one is late. Untick Remind me to turn the reminders off.",
      "Choose Tools → Coverage history to compare open shifts by position and weekday. Expand a gap count to see dates. Record the actual staff publication date for each active final to see lead time. Reopening resets the date and keeps the last staff roster for comparison.",
      "Open Fairness history from the same menu or from the Fairness view. Choose an end date and select final schedules. Resolve overlapping dates before comparing scheduled hours, nights and weekends. Sort by night or weekend share to compare each person’s percentage of scheduled shifts. Expand a count to see dates.",
    ],
  },
  {
    title: "Review and fix issues",
    text: [
      "Choose the number to check at the top of the schedule. Problems and warnings are grouped by cause, so one cause can cover many shifts. Problems, such as a shift during approved time off, must be fixed before you can finalize. Warnings, such as overtime or an unmet preference, can be accepted there or in the review, with a note if you like. An accepted warning comes back when its facts change.",
      "Choose a cause to see it lit up on the board and what you can do about it. The checks refresh as you edit.",
    ],
  },
  {
    title: "Finalize or reopen a schedule",
    text: [
      "Choose Review and finalize when the schedule is ready. Fix what must be fixed, accept the rest with a note if you like, then finalize.",
      "Under Schedules before and after, choose the previous and next final rosters where available. Review rest, overlaps and split workweeks separately from the draft checks.",
      "More schedule actions → Changes since publication compares staffing with the last roster staff received. Print the changes before recording a new publication date on a final roster. Only recording publication replaces this comparison.",
      "Reopen as draft saves the previous final assignments. After editing, choose More schedule actions and Changes since last final to print a list of affected people and newly open shifts.",
    ],
  },
  {
    title: "Cover a last-minute call-off",
    text: [
      "Choose Call-off above the schedule, or right-click the shift, and pick who is out. In Time off, Details on a request offers Cover… on each affected shift. You see the day without them and who to call, in order. Press Yes, No answer or No for each person. Yes gives them the shift. Reopen a final schedule first.",
      "Any problem is shown beside the name, and Yes accepts it. You are asked again only if a new one appears. Approved time off and staff restrictions still block people.",
      "Record any time off separately in Time off. Review the changes before finalizing again.",
    ],
  },
  {
    title: "Print or export",
    text: [
      "Print opens on the wall page: everyone on one landscape page, in black and white, for 1, 2, 4 or 6 weeks. Choose Each person for a calendar for everyone or for the people you pick. Both come in Letter or A4. The preview shows the same pages the printer and the PDF get.",
      "Other layouts has the weekly grid, a summary and the full shift log. For the weekly grid, choose Larger or Fit week under Text & fit, and check wrapped names and the estimated pages. Very long weeks continue on another sheet. Export saves an Excel workbook (.xlsx) or PDF using the schedule exactly as currently saved.",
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
    title: "Archive or delete a person",
    text: [
      "In People, choose the person and open the More menu. Archiving keeps a former staff member on past schedules but leaves them out of new ones.",
      "Deleting permanently removes someone who isn't on any schedule, such as a duplicate or someone added by mistake, along with their availability, time off, and restrictions. Archive anyone listed on a schedule that was ever finalized, including its saved final and published rosters. For other drafts, take the person off the draft or delete the draft first.",
    ],
  },
  {
    title: "Change the look, the layout or the welcome guide",
    text: [
      `Shift Happens includes ${THEMES.length} color themes—covering classic, low-glare clinical, warm paper, focused dark, high-contrast WCAG AAA, and colorblind-safe palettes. Switch anytime from the theme button at the bottom of the menu on the left, or in Appearance.`,
      "Appearance also lets you customize automatic day, dusk, and night shift lighting hours and switch navigation rail density (Compact, Wide, or Auto-hide) with Ctrl+B.",
      "To see the first-time walkthrough or your setup progress again, open Help and choose Welcome guide.",
    ],
  },
] as const;

/** The one shortcut list: Help, the Welcome guide (first six) and the "?"
 * overlay all show it, so a shortcut is described in one place. */
export const shortcutCategories = [
  "Navigation",
  "Inbox triage",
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
    action:
      "Type a change on an open schedule, or find a screen, action, theme or help guide",
    category: "Navigation",
  },
  {
    keys: "Ctrl+I",
    action: "Open the Inbox, or go back to the screen you came from",
    category: "Navigation",
  },
  {
    keys: "Ctrl+S",
    action: "Save unsaved changes in Rules, Shifts, People and setup forms",
    category: "Board editing",
  },
  {
    keys: "Ctrl+Z",
    action: "Undo the last shift edit or swap (Schedule)",
    category: "Board editing",
  },
  {
    keys: "Ctrl+B",
    action: "Cycle navigation rail (Compact / Wide / Auto-hide)",
    category: "Navigation",
  },
  {
    keys: "?",
    action: "Show or hide these keyboard shortcuts",
    category: "Navigation",
  },
  {
    keys: "F1",
    action: "Open searchable help and quick reference",
    category: "Navigation",
  },
  {
    keys: "Ctrl+P",
    action: "Open Print & share studio for the active schedule",
    category: "Views and tools",
  },
  {
    keys: "/",
    action: "Focus the staff or position filter on Schedule",
    category: "Navigation",
  },
  {
    keys: "Shift+Enter",
    action: "Stage a typed change in the command bar to apply as a batch",
    category: "Board editing",
  },
  {
    keys: "Ctrl+Y or Ctrl+Shift+Z",
    action: "Redo a shift edit or swap (Schedule)",
    category: "Board editing",
  },
  {
    keys: "Down / Up or J / K",
    action: "Next or previous item in the Inbox",
    category: "Inbox triage",
  },
  {
    keys: "Enter",
    action: "Open the selected Inbox item",
    category: "Inbox triage",
  },
  {
    keys: "A / D",
    action: "Approve or deny the selected time off request in the Inbox",
    category: "Inbox triage",
  },
  {
    keys: "Z",
    action: "Undo the last time off decision in the Inbox",
    category: "Inbox triage",
  },
  {
    keys: "F",
    action: "Show or hide the free staff panel (Schedule)",
    category: "Views and tools",
  },
  {
    keys: "Arrow keys",
    action: "Move around the schedule board. Up and down stay on one day.",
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
    action: "Start or stop stamping open shifts onto people (Staff view)",
    category: "Board editing",
  },
  {
    keys: "1–9",
    action: "Pick up that open shift while stamping",
    category: "Board editing",
  },
  {
    keys: "Ctrl/Shift+Click",
    action: "Multi-select shifts for batch Lock, Unlock, or Mark open",
    category: "Selection and swaps",
  },
  {
    keys: "Escape",
    action:
      "Close the open dialog or drawer, go back to everyone, cancel a swap, or stop stamping",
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
  "Building a draft and the schedule check use only the open schedule. Rest and days in a row shown for a person when you fill a shift also count their shifts in the schedules right before and after it. The review offers a separate check of overlaps, rest and weekly overtime across selected adjacent final rosters.",
  "Shift Happens is an administrative scheduling aid and supplements—rather than replaces—your hospital's official scheduling, timekeeping, and payroll systems.",
] as const;
