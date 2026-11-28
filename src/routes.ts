export const managerRoutes = [
  {
    path: "/",
    key: "schedule",
    label: "Schedule",
    detail: "Build, edit, check, finalize, print, and export schedules",
  },
  {
    path: "/schedules",
    key: "schedules",
    label: "All schedules",
    detail: "Find, open, and archive saved schedules",
  },
  {
    path: "/employees",
    key: "employees",
    label: "Employees",
    detail: "Staff list, hour limits, rotations, and restrictions",
  },
  {
    path: "/availability-pto",
    key: "availability_pto",
    label: "Availability and PTO",
    detail: "When employees can work and their time off",
  },
  {
    path: "/shift-templates",
    key: "shift_templates",
    label: "Shift templates",
    detail: "Shift times, paid hours, and board colors",
  },
  {
    path: "/positions-coverage",
    key: "positions_coverage",
    label: "Positions and coverage",
    detail: "Positions and how many people each day needs",
  },
  {
    path: "/holidays",
    key: "holidays",
    label: "Holidays",
    detail: "Holiday dates, yearly group rotation, and coverage",
  },
  {
    path: "/backup",
    key: "backup",
    label: "Backup",
    detail: "Save a backup copy or restore from one",
  },
  {
    path: "/settings",
    key: "settings",
    label: "Settings",
    detail: "Workweek, two-week pay period start, rest rules, and theme",
  },
  {
    path: "/about",
    key: "about",
    label: "About",
    detail: "Version, database health, limitations, and licenses",
  },
] as const;

export type ManagerRoute = (typeof managerRoutes)[number];

/** Addresses of screens merged into Schedule, kept so old links still work. */
export const legacyRoutes = [
  "/schedule-editor",
  "/validation",
  "/generate-schedule",
] as const;
