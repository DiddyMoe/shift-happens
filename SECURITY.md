# Security Policy

## Reporting a vulnerability

Please report security issues privately rather than opening a public issue:

1. Open the repository's **Security** tab and select **Report a vulnerability**.
2. If private reporting is unavailable, open a brief public issue requesting a
   private contact without sharing technical details.

Include the app version (shown on **About**), clear steps to reproduce, and the
expected impact. Shift Happens is maintained by one person, so responses are
handled on a best-effort basis.

## Supported versions

Shift Happens is pre-1.0. Security fixes apply to the latest release and the
`main` branch.

## Security model

Shift Happens runs entirely offline on Windows for one department manager. It
has no backend server, cloud accounts, network requests, telemetry, or automatic
updater. All scheduling data is stored in a local SQLite workspace inside the
signed-in user's `%LOCALAPPDATA%` directory.

### Operating assumptions

Because Shift Happens intentionally stores its workspace, backups, and exports
as standard unencrypted files, safe use relies on your workplace environment:

- **Individual Windows accounts:** Each manager signs in with their own Windows
  account (never a shared or kiosk login) and locks the screen (`Windows+L`)
  when stepping away.
- **Full-disk encryption:** The computer uses operating-system drive encryption
  such as BitLocker to protect data if the device is lost or stolen.
- **No patient or medical details:** Notes are used strictly for administrative
  scheduling context and never hold patient information or medical leave
  reasons.
- **Approved storage for copies:** Backups, Excel/PDF exports, and printouts are
  kept in access-controlled department drives or encrypted removable storage.

Please confirm these assumptions match your hospital's IT policies before
relying on Shift Happens.

### In scope

Security issues in Shift Happens itself, including:

- Crafted backups or inputs that execute code, corrupt or replace data without
  explicit confirmation, bypass restore or integrity checks, or trigger
  unbounded work
- Unsafe file writes or path handling
- Spreadsheet formula injection or unsafe content in Excel and PDF exports
- Personal scheduling data leaking into diagnostic logs or CLI output

### Out of scope

- Physical access to a computer left signed in and unlocked
- Malware, administrators, or other software running under the same Windows
  account
- Backups, exports, or printouts after they have been saved to disk
- Environments using shared Windows accounts or unencrypted drives

## Unencrypted local storage

Leaving local files unencrypted is an intentional architectural choice rather
than an oversight. For the detailed rationale and the conditions that would
revisit this design, see
[Unencrypted local storage](docs/technical-reference.md#unencrypted-local-storage-accepted-risk)
in the technical reference.
