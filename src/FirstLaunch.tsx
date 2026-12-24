import { useEffect, useState } from "react";
import { RestoreOutcomeNotice, RestoreSteps } from "./Backup";
import { useRestore } from "./hooks/useRestore";
import { useAnnouncement } from "./lib/announce";
import { readCommandResult } from "./lib/ipc";
import { magnetStyle } from "./lib/magnetColor";
import { errorText } from "./lib/recordFeedback";
import { createDatabase, type StartupReport } from "./lib/startup";
import { followTheme, rememberedTheme } from "./lib/theme";

// Times and colors of the built-in shift templates.
const SHIFTS = {
  day: { name: "Day", time: "0645–1515", color: "#DBEAFE" },
  t3: { name: "T3", time: "0900–1730", color: "#CCFBF1" },
  evening: { name: "Evening", time: "1500–2330", color: "#EDE9FE" },
  midnight: { name: "Midnight", time: "1900–0700", color: "#E5E7EB" },
  buyer: { name: "Buyer", time: "0700–1530", color: "#FFEDD5" },
  t12: { name: "T12", time: "1230–2100", color: "#FEF3C7" },
} as const;
const { day, t3, evening, midnight, buyer, t12 } = SHIFTS;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const FIRST_DATE = 3;
const STAFF = [
  ["Alex M.", "40 h", [null, day, day, day, day, day, null]],
  [
    "Jordan P.",
    "40 h",
    [null, evening, evening, null, evening, evening, evening],
  ],
  ["Sam R.", "34.5 h", [midnight, midnight, null, null, midnight, null, null]],
  ["Casey T.", "40 h", [null, t3, t3, t3, t3, t3, null]],
  [
    "Morgan L.",
    "34.5 h",
    [null, null, midnight, midnight, null, midnight, null],
  ],
  ["Riley K.", "40 h", [day, null, day, day, null, day, day]],
  ["Taylor B.", "40 h", [null, buyer, buyer, buyer, buyer, buyer, null]],
  ["Drew H.", "32 h", [t12, null, null, evening, evening, null, t12]],
] as const;

/** A sample of the weekly board. It is a picture, not a working schedule. */
function ExampleWeek() {
  return (
    <div
      className="first-launch-week"
      role="img"
      aria-label={`Example week showing ${STAFF.length} staff members and their shifts`}
    >
      <div className="first-launch-week-head">
        <p className="first-launch-week-dates">January 3–9</p>
        <p>Example week</p>
      </div>
      <div className="first-launch-grid">
        <div className="first-launch-staff-head">Staff</div>
        {DAYS.map((name, index) => (
          <div className="first-launch-date" key={name}>
            {name} <span>{FIRST_DATE + index}</span>
          </div>
        ))}
        {STAFF.map(([name, hours, shifts]) => (
          <div className="first-launch-row" key={name}>
            <div className="first-launch-person">
              {name}
              <span>{hours}</span>
            </div>
            {shifts.map((shift, index) => (
              <div className="first-launch-cell" key={DAYS[index]}>
                {shift && (
                  <div className="magnet" style={magnetStyle(shift.color)}>
                    <span className="magnet-tab" />
                    <span className="magnet-title">
                      <span>{shift.name}</span>
                    </span>
                    <span className="magnet-time">{shift.time}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** No database yet: nothing is saved until the manager starts new or restores
 * a backup. */
export function FirstLaunch({
  report,
  onCreated,
}: {
  report: StartupReport;
  onCreated: (report: StartupReport) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const restore = useRestore();
  const busy = creating || restore.phase !== "idle";
  useAnnouncement(error, "assertive");
  useEffect(() => followTheme(rememberedTheme("system")), []);
  async function create() {
    setCreating(true);
    setError("");
    try {
      onCreated(readCommandResult(await createDatabase()));
    } catch (error) {
      setError(errorText(error));
      setCreating(false);
    }
  }
  return (
    <main className="first-launch" tabIndex={-1}>
      <div className="first-launch-intro">
        <div className="first-launch-brand">
          <img src="./icon.svg" alt="" width="40" height="40" />
          <p>Shift Happens</p>
        </div>
        <div className="first-launch-start">
          <h1>Plan your department’s shifts</h1>
          <p className="first-launch-lede">
            Shifts, positions and holidays are filled in for you. Change
            anything you like.
          </p>
          <div className="first-launch-actions">
            {/* Not disabled while busy: a disabled button would drop keyboard
                focus, and the restore question returns focus here. */}
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) void create();
              }}
            >
              {creating ? "Setting up…" : "Start new"}
            </button>
            <button
              type="button"
              className="btn"
              aria-disabled={busy}
              onClick={() => {
                if (busy) return;
                setError("");
                void restore.choose();
              }}
            >
              {restore.phase === "checking"
                ? "Checking the backup…"
                : "Restore backup"}
            </button>
          </div>
          {error && <p className="notice notice-error">{error}</p>}
          {report.restore && <RestoreOutcomeNotice outcome={report.restore} />}
          <RestoreSteps restore={restore} firstLaunch />
          <p className="first-launch-hint">
            Moving from another computer? Restore your backup file.
          </p>
        </div>
        <p>
          Works without internet. Your schedules are saved on this computer.
        </p>
      </div>
      <div className="first-launch-preview">
        <ExampleWeek />
      </div>
    </main>
  );
}
