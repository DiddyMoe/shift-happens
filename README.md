# Shift Happens

Shift Happens is a local-first Windows desktop app for hospital department
managers who build staff schedules. Track people, availability and time off,
shifts, how many people each day needs, and rotating holidays—then
generate a draft schedule you can refine on a visual board, check against your
rules, finalize, print, or export to Excel and PDF.

Everything stays privately on your computer in a local SQLite workspace. There
is no server, cloud account, or internet connection required.

> **Intended use:** Shift Happens is an administrative planning aid for one
> department manager. It supplements—rather than replaces—your workplace's
> official scheduling, timekeeping, and payroll systems.

---

## Getting started

Download the latest Windows installer (`ShiftHappens_<version>_x64-setup.exe`)
or portable app (`ShiftHappens_<version>_x64-portable.exe`) from the
[Releases page](https://github.com/IsoChronus/shift-happens/releases).

The first time you open Shift Happens, select **Start new** to set up your
local storage with ready-to-use shifts, positions, weekly needs and
holidays. If you are moving from another computer, select
**Restore backup** instead and choose your saved backup file. After
**Start new**, an interactive **Welcome Guide** then opens
automatically to help you pick a comfortable color theme, see how the workspace
is organized, and complete your setup checklist. You can replay the Welcome
Guide anytime from **Help**.

If you close the window or press Alt+F4 with unsaved edits, choose **Keep editing**
to return to your work or **Discard and close** to exit. A shift note you were
still typing saves by itself, and the window then closes without an answer.

## What's in the app

- **Inbox:** The app opens here.
  **Waiting for you** lists drafts that have to reach staff, final schedules
  not yet marked as published, time off requests and an overdue backup, with a
  button for each. Press Up or Down to move between them and Enter to open one.
  Beside it, **Where you stopped** shows the last shifts you changed on a small
  board, so you can pick up from there.
- **Schedule (`/`):** Build a draft for a calendar month or other dates, then
  refine it on one board that shows 1, 2, 4 or 6 weeks. **Shifts filled** along
  the bottom gives the filled and needed shifts of each day, such as 5/6.
  - **Fill shifts:** Select an open shift, or an open day, to see on the board who
    can take it, with weekly hours and any trade-off. Select the hours to assign
    it. **Stamp** (`B`) picks up one open shift after another and lights up
    only the people who could take it.
  - **Lock and rebuild:** In the **⋯** menu, lock the shifts you want to keep and
    plan the others again. It changes as little as it can, and one **Undo**
    takes all of it back.
  - **Check:** **N to check** opens all findings, grouped by cause. One finding
    can involve two shifts, and a shift can have several findings.
  - **Call-off:** Open it above the board, or right-click a shift, to see the
    day without one person and who to call, in order. Select **Also record
    approved sick time off** to save the absence with the shift change.
    Undo leaves the approval in place. To put the employee back on the shift,
    first change the approval in **Time off**.
  - **Handoff and Fairness:** See who hands over to whom on one 0700 to 0700
    clock, or compare everyone's hours, weekends, evenings and nights.
  - **Review and finalize:** Decide what is left and lock the schedule. Select
    adjacent final rosters there to review overlaps, rest and split workweeks.
  - **Changes:** After reopening, **More schedule actions → Changes since last
    final** gives a printable list. **Changes since publication** compares the
    current staffing with the last roster staff received, even across several
    unpublished revisions. Print changes before recording a new publication on
    the final roster. Shift notes and lock changes stay off the sheet.
  - **Keyboard:** Tab enters or leaves the board in one step. Use the arrows to
    move between shifts and Page Up and Page Down to change periods. Press
    **?** to see all shortcuts.
- **Print:** Print one black-and-white page for the wall, for 1, 2, 4
  or 6 weeks, or a calendar for each person. Both come in Letter or A4. Other
  layouts include the weekly grid, a summary table and the detailed shift log. For
  the weekly grid, choose standard, larger or fit-to-week sizing and check the
  page estimate and wrapping warnings. Print at 100% scale. Preview the staff
  copy or manager detail before exporting Excel or PDF. Staff files omit
  internal IDs and notes. **Phone calendar** saves a calendar file for one
  employee or the full roster. A QR code lets staff add a single shift.
- **All schedules:** One row for each schedule on a line of months, with the
  date it has to reach staff, how late it is, and the periods nobody has
  started. Choose **Start** or **Plan** to build a draft. **Table view** has
  filters and a search by name or date. Under **Tools** you can start a
  schedule for other dates, import one from Excel, compare drafts for the
  same dates, or copy a week into a new draft. **History & analytics**
  compares scheduled hours and shifts across final schedules over 4, 8 or
  12 weeks or a custom range of up to a year. Coverage history shows open
  and edited shifts by position and weekday. Expand a count to see the dates
  or choose **Export CSV** to save a report.
  A final schedule stays marked as not published until you record when staff
  received it. Printing or exporting does not do that. Reopening clears the
  date and keeps the last published assignments for comparison. Clearing a
  recorded date by hand also clears the comparison.
- **People:** A list with one sheet per person. Hours, weekends, holiday group,
  **Never works** and the weekly or two-week **Set schedule** each have their
  own **Change**. **Who can work what** shows everyone in one table. **Import
  roster** accepts Excel, CSV, TSV or pasted spreadsheet cells. If a name
  matches, choose **Add separately** to give the new person a distinct display
  name. The board uses full names to tell shared display names apart. Staff
  copies use the saved display names with numbers for duplicates, and those
  numbers can change as assignments change.
- **Time off:** One calendar for 1, 2, 4 or 6 weeks, with the requests that
  wait for an answer beside it and a searchable list. Drag across days to add
  time off or availability, or hold Shift, press Left or Right, then press
  Enter. Approve or deny a request there or in the Inbox, with **Undo**. Choose
  **Details** on a request to see the shifts it affects, and **Cover…** on a
  shift to compare replacements. For the same weekday every week, select
  weekdays and skip the exceptions.
- **Setup:** **Shifts** (every shift drawn on one clock, with hours, paid time,
  day, evening or night categories and recovery flags, plus the hours nobody covers, the
  hours that overlap at handoff and how many shifts are active), **Weekly
  needs** (how many people each position needs on each day, compared with the
  staff's weekly minimums, with single dates, positions, coverage plans and
  position restrictions one click away), **Rules** (rest between shifts, days in
  a row, publish dates, work week and pay periods, each showing what a change
  does to the current schedule before you save it), **Holidays** (dates for each
  year, the group that works each one, and holiday staffing) and **Backup**.
- **Appearance:** Choose from 19 color themes, including WCAG AAA high-contrast
  and Okabe-Ito colorblind-safe palettes.
- **Quick navigation:** Jump to any screen, action or theme with **Find**
  (`Ctrl+K`). On an open schedule, **Find** also takes a typed
  change, such as a name, a day and a shift, and shows it on the board before
  you save. Switch to the Inbox and back (`Ctrl+I`), or open searchable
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
