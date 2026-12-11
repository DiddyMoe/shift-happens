# Shift Happens

A Windows desktop app for building hospital staff schedules. Track employees,
availability and PTO, shift templates, staffing needs, and holidays — then
generate a schedule you can edit, finalize, print, or export to Excel and PDF.

Everything stays on your computer in a local SQLite database. There is no
server, account, or cloud sync.

> **Intended use:** An administrative planning tool for one department manager.
> It holds no patient data, gives no clinical advice, and is not a medical
> device. It supplements your workplace's official scheduling, timekeeping, and
> payroll systems.

## What's in the app

- **Schedule:** Generate a draft for a calendar month or custom date range, then
  adjust shifts on the board. Select any shift to see who can take it.
  **Issues** checks your rules, and **Finalize…** locks the schedule when you're
  done.
- **All schedules:** Search, open, and archive past schedules.
- **People:** Manage **Employees** (hours, rotations, restrictions) and
  **Availability and PTO**.
- **Setup:** Configure **Shift templates**, **Positions and coverage** (how many
  people each day needs), and **Holidays**.
- **Backup:** Save a complete copy of your data to a file, or restore from one.
- **Settings:** Set workweek, two-week pay period start, rest rules, and theme
  (dark, light, or system).
- **Help (`F1`):** Getting started checklist, how-to guides, and keyboard
  shortcuts.

## Running locally (Windows)

### Prerequisites

- Node.js 24 LTS (22.22 or newer) and npm
- Rust 1.94 or newer (stable MSVC toolchain)
- Microsoft C++ Build Tools (**Desktop development with C++**) and the Windows
  SDK
- Microsoft Edge WebView2

Follow the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/)
to install these tools.

### Start the dev app

In PowerShell from the project folder:

```powershell
npm ci --ignore-scripts
npm run dev
```

The development app uses a separate, disposable database so it never touches an
installed copy's data. Close any installed copy first, since only one copy can
run at a time.

## Building

| Command                   | Output                                                |
| ------------------------- | ----------------------------------------------------- |
| `npm run tauri:build`     | Release `.exe` without an installer                   |
| `npm run tauri:installer` | Per-user Windows installer (`.exe`)                   |
| `npm run release:windows` | Full release build with all checks and SHA-256 sums\* |

\* Requires a clean Git checkout, `cargo-deny` 0.20.2, and the full 7-Zip CLI.
Builds are unsigned unless you pass signing credentials. See the
[technical reference](docs/technical-reference.md#windows-installer-and-local-release)
for details.

The program is `ShiftHappens.exe`. Both installer commands name the installer
`ShiftHappens_<version>_x64-setup.exe` (in the build's `bundle/nsis/` folder),
the same name GitHub releases use.

### Publishing a release

Push a tag matching `package.json` (for example, `v0.1.0`). GitHub Actions runs
the full Windows release build and attaches both the installer
(`ShiftHappens_<version>_x64-setup.exe`) and a portable executable
(`ShiftHappens_<version>_x64-portable.exe`) to a new release on the
[Releases page](https://github.com/DiddyMoe/shift-happens/releases).

### Building and running from WSL

The app only runs on Windows, but you can cross-compile and launch it from WSL.
Install `cargo-xwin`, LLVM, Clang, and LLD, then:

```sh
rustup target add x86_64-pc-windows-msvc
export XWIN_CACHE_DIR="$HOME/.cache/shifthappens-xwin"
export XWIN_ARCH=x86_64
npm run tauri:build -- --runner cargo-xwin --target x86_64-pc-windows-msvc
```

The first build downloads Microsoft's SDK libraries and outputs
`src-tauri/target/x86_64-pc-windows-msvc/release/ShiftHappens.exe`.

To run the dev app from WSL (close any installed copy first):

```sh
npm run dev
```

From WSL, `npm run dev` runs `npm run tauri:dev:wsl`; on Windows it runs
`npm run tauri:dev`.

Frontend edits reload immediately; Rust edits rebuild and reopen the window.

## Checking changes

```sh
npm run format:check   # Prettier formatting
npm run typecheck      # TypeScript type checks
npm run lint           # ESLint
npm run build          # Frontend production build
npm run rust:fmt       # Rust formatting
npm run rust:clippy    # Rust lint (on Windows)
```

From WSL (with the two `XWIN_` variables exported):

```sh
cargo xwin clippy --manifest-path src-tauri/Cargo.toml --locked --target x86_64-pc-windows-msvc --bins --lib -- -D warnings
```

This repository deliberately has **no automated tests**. Verify changes directly
by using the app and inspecting the results. See [AGENTS.md](AGENTS.md) for the
full verification policy.

## Where your data lives

- **Database:**
  `%LOCALAPPDATA%\com.diddymoe.shifthappens\shift-happens.sqlite` (dev builds
  use a `development` subfolder here). Nothing is created until you choose
  **Create database** the first time the app opens.
- **Automatic safety copies:** Database upgrades save a copy in
  `migration-backups`; restores save the replaced data in `restore-backups`.
- **Retention:** The app never deletes its own backups, and uninstalling keeps
  your data.

Use **Backup** in the app to save a copy anywhere you choose or to restore one.
Restores take effect after the app restarts.

The database, backups, and exports are not encrypted. Protection relies on your
Windows account and full-disk encryption such as BitLocker. See
[SECURITY.md](SECURITY.md) for details and how to report a problem.

## Maintenance

- **Bump the version:** `package.json` is the source of truth. Run
  `npm version patch --no-git-tag-version`; the build copies it into the Rust
  files automatically.
- **Keep updates on the same data:** Don't change the app identifier or the
  database file name, and only add new migrations (never edit shipped ones).
  See
  [Keeping data across updates](docs/technical-reference.md#keeping-data-across-updates).
- **Update license notices:** After changing dependencies, run
  `npm run notices` to refresh the list shown in **About**.
- **Reset development data:** Close the dev app, delete the development
  `.sqlite` file along with its `-wal` and `-shm` files, relaunch, and choose
  **Create database**. Never
  delete an installed database to clear a startup error — use **Backup** and
  **Restore** instead.

## Project layout

| Path                          | Purpose                                                          |
| ----------------------------- | ---------------------------------------------------------------- |
| `src/`                        | React and TypeScript frontend (screens, components, styles)      |
| `src-tauri/src/`              | Rust backend (database, rules, generation, backup, export, CLI)  |
| `src-tauri/migrations/`       | SQLite schema migrations                                         |
| `src-tauri/installer/`        | Windows NSIS installer template                                  |
| `scripts/`                    | Version sync, third-party license notices, Windows release build |
| `docs/technical-reference.md` | Detailed architecture, rules, CLI, and release reference         |

Built with Tauri 2, Rust, React 19, TypeScript, Vite, and Tailwind CSS. The
`.exe` also supports CLI commands for backup, export, validation, and
diagnostics (see the [technical reference](docs/technical-reference.md)).

## License

[MIT](LICENSE). Bundled dependencies keep their own licenses: see
[third-party notices](src/generated/third-party-notices.txt), the PDF font's
[OFL](src-tauri/assets/fonts/OFL.txt), and the installer template's
[MIT](src-tauri/installer/LICENSE-MIT) and
[Apache-2.0](src-tauri/installer/LICENSE-APACHE) licenses.
