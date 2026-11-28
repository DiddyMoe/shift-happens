# Security Policy

## Reporting a vulnerability

Report security issues privately:

1. Open the repository's **Security** tab and choose **Report a vulnerability**.
2. Do not post vulnerability details in a public issue. If private reporting isn't
   available, open a public issue asking for a private contact without including
   the details.

Please include the app version (from **About**), steps to reproduce, and the
potential impact. Shift Happens has one maintainer, so responses are best
effort.

## Supported versions

Shift Happens is pre-1.0. Only the latest release and the `main` branch receive
security fixes.

## Security model

Shift Happens is a local Windows desktop app for one manager on one computer. It
has no server, user accounts, network connections, telemetry, updater, or remote
content. All data lives in a SQLite database inside the signed-in user's
`%LOCALAPPDATA%` folder.

Because the app does not encrypt its database, backups, or exports, it relies on
your Windows environment and assumes:

- Each manager signs in with their own Windows account (never a shared or kiosk
  account).
- The drive uses full-disk encryption, such as BitLocker.
- Notes never contain patient or medical information.

Under these assumptions, Windows account permissions keep other users out of the
data folder, and full-disk encryption protects a lost or stolen computer.

### In scope

Issues in the app itself, including:

- Crafted backups or inputs that execute code, corrupt or replace data without
  confirmation, bypass restore/integrity checks, or cause unbounded work
- Unsafe file writes or path handling
- Formula or content injection in exported Excel or PDF files
- Personal scheduling data leaked into logs or CLI diagnostics

### Out of scope

- Someone using the computer while it is signed in and unlocked
- Malware, administrators, or other programs running under the same Windows
  account
- Backups, Excel/PDF exports, and printouts after they are saved (store backups
  on an access-controlled network drive or a BitLocker-encrypted removable
  drive)
- Computers without full-disk encryption or with shared Windows accounts

Check these assumptions before relying on Shift Happens in your environment.

## Unencrypted local storage

Leaving local files unencrypted is a deliberate, documented decision rather than
an oversight. The reasoning — and the conditions that would change it — are
explained in the
[technical reference](docs/technical-reference.md#desktop-security).
