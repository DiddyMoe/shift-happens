# Shift Happens

Shift Happens is a local-first Windows desktop app for hospital department
managers who build staff schedules. Track employees, availability and time off
(PTO), shift templates, daily staffing coverage, and rotating holidays—then
generate a draft schedule you can refine on a visual board, check against your
rules, finalize, print, or export to Excel and PDF.

Everything stays privately on your computer in a local SQLite workspace. There
is no server, cloud account, or internet connection required.

> **Intended use:** Shift Happens is an administrative planning aid for one
> department manager. It holds no patient information, offers no clinical
> advice, and is not a medical device. It supplements—rather than replaces—your
> workplace's official scheduling, timekeeping, and payroll systems.

---

## Getting started

Download the latest Windows installer (`ShiftHappens_<version>_x64-setup.exe`)
or portable app (`ShiftHappens_<version>_x64-portable.exe`) from the
[Releases page](https://github.com/DiddyMoe/shift-happens/releases).

The first time you open Shift Happens, select **Start new** to set up your
local storage with ready-to-use shift templates, positions, daily coverage
defaults, and holidays. If you are moving from another computer, select
**Restore backup** instead and choose your saved backup file. After
**Start new**, an interactive **Welcome Guide** then opens
automatically to help you pick a comfortable color theme, see how the workspace
is organized, and complete your setup checklist. You can replay the Welcome
Guide anytime from **Settings → Welcome & System** or the sidebar footer.

If you close the window or press Alt+F4 with unsaved edits, choose **Keep editing**
to return to your work or **Discard and close** to exit.

## What's in the app

- **Schedule (`/`):** Generate a draft for a calendar month or custom date
  range, then refine shifts on the weekly board. Jump directly to any week or
  **Today**, switch between staff, position, day handoff and fairness views,
  filter staff or hide unscheduled rows, and click any shift magnet
  to compare eligible staff with their weekly hours and warnings upfront. Open
  **Review issues** for all findings across the schedule. **Flagged in view**
  counts distinct shifts in the visible dates. One finding can involve two
  shifts, and a shift can have several findings. **Next flagged shift** can
  take you to a different week. Use **Finalize…** to check rules and
  lock the schedule in one step. In Finalize, select adjacent final rosters
  to review overlaps, rest and split workweeks. After reopening, use
  **More schedule actions → Changes since last final** for a printable list.
  **Changes since publication** compares the current staffing with the last
  roster staff received, even across several unpublished revisions. Print
  changes before recording a new publication on the final roster. Shift notes
  and lock changes stay off the sheet. The daily coverage footer shows pending
  checks, openings, blockers and warnings. Select a flagged day to review it.
  Use **Cover a call-off** in the same menu to find replacements for one
  person's affected shifts. Tab enters or leaves the board in one step.
  Use the arrows to move between shifts, Page Up and Page Down to change
  periods, or **Keys** to see all board shortcuts. In compact windows, look
  under **View** for keyboard shortcuts and the staff availability overlay.
  On narrow screens the schedule sidebar folds automatically. Use Ctrl+B
  to expand it.
- **Share / Print:** Preview the staff copy or manager detail before exporting
  Excel or PDF. Staff files omit internal IDs and notes. Print a wall grid,
  summary table or detailed shift log. For a wall grid, choose landscape
  Letter or A4 and standard, larger or fit-to-week sizing. Check the page
  estimate and wrapping warnings before printing at 100% scale.
- **All schedules:** Filter schedules by status (**Active**, **Drafts**,
  **Due soon**, **Awaiting publication**, **Final**, **Archived**, or **All**),
  search by name, switch your current
  schedule, or archive older records right from the list. Compare two drafts
  for the same dates, copy a week into a new draft, or open **Fairness history**
  to compare scheduled hours and shifts across final rosters over 4, 8 or 12
  weeks or a custom range of up to a year.
  Sort by night or weekend share and expand counts to see dates. Each
  percentage uses that person’s scheduled shifts as the denominator.
  **Coverage history** shows open and edited slots by position and weekday.
  Expand a gap count to see the dates. In **Awaiting publication**, select
  **Record publication…** to review changes and record when staff received
  the final. Printing or exporting leaves the schedule in this list.
  Reopening resets the date and retains
  the last published assignments. Clearing a recorded publication manually
  also clears the comparison.
  To enable **Due soon**, set **Settings → Scheduling rules → Publication
  reminders** to 0–365 days before the first day. The filter includes drafts
  due through seven days from today and overdue drafts that have not ended.
  Leave the setting blank to turn reminders off.
- **People:** Manage **Employees** (organized into **Profile & hours**,
  **Eligibility & rotation**, **Restrictions**, and **Schedule & time off**
  tabs; **Schedule & time off** also holds each person's weekly or two-week
  **Set schedule**, which generation offers them first) and **Availability &
  PTO** (two- or four-week timeline, pending requests, and a searchable list).
  **Import roster** accepts Excel, CSV, TSV or pasted spreadsheet cells.
  If a name matches, choose **Add separately** to give the new employee a
  distinct display name. The board uses full names to distinguish shared
  display names. Staff copies use the saved display names with numbers for
  duplicates. Check the **Staff copy** label in **By staff** before sharing.
  Numbers are specific to that roster and can change as assignments change.
  Select weekdays and skip exceptions when entering recurring availability.
  Use Shift with Left or Right and press Enter to create a range on the
  timeline. Choose **Review & approve** to see shifts affected by a request
  and select **Cover…** on a shift to review replacements. Requested PTO in
  the list can also be approved or denied in one click, with **Undo**.
- **Setup:** Configure **Shift templates** (hours, paid time, night and recovery
  flags, curated board magnet colors, and a 24-hour clock of active shifts),
  **Positions & coverage** (separate tabs for **Daily coverage**, **Positions**,
  and **Staff position restrictions**, with a weekly matrix for adjusting
  counts), and **Holidays** (year stepper, yearly group rotation summary, a
  12-month strip of the year's holidays, live date previews, and custom holiday
  staffing).
- **Settings & 19 Color Themes:** Pick from 19 themes across five categories
  (**Adaptive**, **Classic**, **Calm Clinical & Light**, **Focused Dark**, and
  **Accessibility**, including WCAG AAA high-contrast and Okabe-Ito
  colorblind-safe palettes) with instant autosave. Configure workweek, pay
  period, and rest rules, or reopen the **Welcome Guide**.
- **Quick navigation:** Collapse or expand the sidebar (`Ctrl+B`), jump to any
  screen, action, or theme with **Quick Jump** (`Ctrl+K`), or open searchable
  **Help** (`F1`) with a one-page printable quick reference.
- **Backup:** Save a single verified backup file anywhere you choose, or restore
  from one with an automatic safety copy made first.

## Where your data lives

- **Workspace file:**
  `%LOCALAPPDATA%\com.diddymoe.shifthappens\shift-happens.sqlite` (development
  builds use a separate `development` subfolder so they never touch installed
  data). No database is created until you choose **Start new** or
  **Restore backup** on first launch.
- **Automatic safety copies:** Upgrades save a verified copy in
  `migration-backups/`, and restores preserve your replaced data in
  `restore-backups/`. Shift Happens never deletes its own backups, and
  uninstalling keeps your data intact.
- **Security:** The local workspace, backups, and exports are standard
  unencrypted files. Protection relies on your personal Windows sign-in and
  full-disk encryption (such as BitLocker). Always store backups and exports in
  hospital-approved locations. See [SECURITY.md](SECURITY.md) for the full
  security model and how to report issues.

---

## Developing and building

### Prerequisites (Windows)

- Node.js 24 LTS (`22.22` or newer) and npm
- Rust `1.94` or newer (stable MSVC toolchain)
- Microsoft C++ Build Tools (**Desktop development with C++**) and the Windows
  SDK
- Microsoft Edge WebView2

Follow the
[Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/) to
install these tools. For cross-compiling and running from WSL with
`cargo-xwin`, see
[Developing from WSL](docs/technical-reference.md#developing-from-wsl).

### Run the development app

Close any installed copy of Shift Happens first (only one instance can run at a
time), then run from the project folder:

```sh
npm ci --ignore-scripts
npm run dev
```

`npm run dev` automatically selects the native Windows or WSL runner. Frontend
changes reload immediately; Rust changes rebuild and reopen the window.

### Build and release commands

| Command                   | Output                                                          |
| ------------------------- | --------------------------------------------------------------- |
| `npm run tauri:build`     | Release `ShiftHappens.exe` without an installer                 |
| `npm run tauri:installer` | Per-user Windows installer (`ShiftHappens_<ver>_x64-setup.exe`) |
| `npm run release:windows` | Full release build with all checks and SHA-256 sums\*           |

\* Requires a clean Git checkout, `cargo-deny` 0.20.2, and the full 7-Zip CLI.
Pushing a `v<version>` tag matching `package.json` runs the GitHub Actions
release workflow automatically. See the
[technical reference](docs/technical-reference.md#windows-installer-and-local-release)
for full details.

### Verification checks

This repository deliberately has **no automated tests**; verify changes directly
in the app alongside these static checks (see [AGENTS.md](AGENTS.md)):

```sh
npm run format:check   # Prettier formatting
npm run typecheck      # TypeScript type checks
npm run lint           # ESLint (zero warnings)
npm run build          # Production frontend build
npm run rust:fmt       # Rust formatting
npm run rust:clippy    # Rust lint (Windows)
```

### Maintenance notes

- **Bump the version:** Update `package.json` via
  `npm version patch --no-git-tag-version`; `npm run build` syncs Rust files
  automatically.
- **Keep user data across updates:** Never change the Tauri identifier, database
  filename, or shipped SQL migrations—only add new numbered migrations.
- **Refresh license notices:** Run `npm run notices` after changing dependencies
  to update the list displayed in **About**.
- **Reset development data:** Close the dev app, remove the `development`
  `.sqlite` file and its `-wal`/`-shm` sidecars, relaunch, and choose **Start
  new**. (Never delete an installed database—use **Backup** and
  **Restore** instead.)

### Project layout

| Path                          | Purpose                                                           |
| ----------------------------- | ----------------------------------------------------------------- |
| `src/`                        | React 19 + TypeScript frontend (screens, themes, Welcome, styles) |
| `src-tauri/src/`              | Rust backend (SQLite, scheduling rules, generator, export, CLI)   |
| `src-tauri/migrations/`       | Embedded SQLite schema migrations                                 |
| `src-tauri/installer/`        | Windows NSIS installer template                                   |
| `scripts/`                    | Version sync, third-party notices, and release build scripts      |
| `docs/technical-reference.md` | Full architecture, scheduling rules, CLI, and release reference   |

## License

[MIT](LICENSE). Bundled dependencies keep their own licenses: see
[third-party notices](src/generated/third-party-notices.txt), the PDF font's
[OFL](src-tauri/assets/fonts/OFL.txt), and the installer template's
[MIT](src-tauri/installer/LICENSE-MIT) and
[Apache-2.0](src-tauri/installer/LICENSE-APACHE) licenses.
