import { useEffect, useState } from "react";
import { RestoreOutcomeNotice, RestoreSteps } from "./Backup";
import { useRestore } from "./hooks/useRestore";
import { useAnnouncement } from "./lib/announce";
import { readCommandResult } from "./lib/ipc";
import { writePreference } from "./lib/preferences";
import { errorText } from "./lib/recordFeedback";
import { createDatabase, type StartupReport } from "./lib/startup";
import {
  applyTheme,
  followTheme,
  PENDING_FIRST_LAUNCH_THEME_KEY,
  rememberTheme,
  startingTheme,
} from "./lib/theme";
import { getThemeDefinition, type ThemePreference } from "./lib/themes";
import type { TimeOfDay } from "./lib/employees";
import { timeOfDayClass } from "./lib/timeOfDay";

interface SampleShift {
  readonly name: string;
  readonly time: string;
  readonly tod: TimeOfDay;
}

interface UnitPreset {
  readonly id: "medsurg" | "icu" | "outpatient" | "pharmacy";
  readonly label: string;
  readonly summary: string;
  readonly rows: readonly (readonly [
    string,
    string,
    readonly (SampleShift | null)[],
  ])[];
}

const S: Record<string, SampleShift> = {
  d12: { name: "D12", time: "0700–1930", tod: "day" },
  n12: { name: "N12", time: "1900–0730", tod: "night" },
  day: { name: "Day", time: "0645–1515", tod: "day" },
  t3: { name: "T3", time: "0900–1730", tod: "day" },
  eve: { name: "Eve", time: "1500–2330", tod: "evening" },
  mid: { name: "M", time: "1900–0700", tod: "night" },
  buy: { name: "B", time: "0700–1530", tod: "day" },
  t12: { name: "T12", time: "1230–2100", tod: "evening" },
  clinic: { name: "8–4:30", time: "0800–1630", tod: "day" },
  late: { name: "10–6:30", time: "1000–1830", tod: "evening" },
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const FIRST_DATE = 3;

const UNIT_PRESETS: readonly UnitPreset[] = [
  {
    id: "pharmacy",
    label: "Pharmacy / Lab 8h+12h",
    summary: "Day, Evening, Midnight & Buyer coverage across 7 days",
    rows: [
      ["Alex M.", "40 h", [null, S.day!, S.day!, S.day!, S.day!, S.day!, null]],
      [
        "Jordan P.",
        "40 h",
        [null, S.eve!, S.eve!, null, S.eve!, S.eve!, S.eve!],
      ],
      ["Sam R.", "34.5 h", [S.mid!, S.mid!, null, null, S.mid!, null, null]],
      ["Casey T.", "40 h", [null, S.t3!, S.t3!, S.t3!, S.t3!, S.t3!, null]],
      ["Morgan L.", "34.5 h", [null, null, S.mid!, S.mid!, null, S.mid!, null]],
      [
        "Riley K.",
        "40 h",
        [S.day!, null, S.day!, S.day!, null, S.day!, S.day!],
      ],
      [
        "Taylor B.",
        "40 h",
        [null, S.buy!, S.buy!, S.buy!, S.buy!, S.buy!, null],
      ],
      ["Drew H.", "32 h", [S.t12!, null, null, S.eve!, S.eve!, null, S.t12!]],
    ],
  },
  {
    id: "medsurg",
    label: "Med-Surg 3×12",
    summary: "Three 12-hour shifts per nurse with alternating weekend blocks",
    rows: [
      ["Alex M.", "36 h", [null, S.d12!, S.d12!, S.d12!, null, null, null]],
      ["Jordan P.", "36 h", [S.d12!, null, null, null, S.d12!, S.d12!, null]],
      ["Sam R.", "36 h", [null, S.n12!, S.n12!, null, null, S.n12!, null]],
      ["Casey T.", "36 h", [null, null, S.d12!, S.d12!, S.d12!, null, null]],
      ["Morgan L.", "36 h", [S.n12!, null, null, S.n12!, S.n12!, null, null]],
      ["Riley K.", "36 h", [null, S.d12!, null, null, null, S.d12!, S.d12!]],
      ["Taylor B.", "36 h", [null, null, S.n12!, S.n12!, null, null, S.n12!]],
      ["Drew H.", "24 h", [S.d12!, null, null, null, null, null, S.d12!]],
    ],
  },
  {
    id: "icu",
    label: "ICU / ED 24/7",
    summary: "Continuous 12h Day/Night + staggered mid-shift surge coverage",
    rows: [
      ["Alex M.", "36 h", [S.d12!, S.d12!, null, null, S.d12!, null, null]],
      ["Jordan P.", "36 h", [null, null, S.t12!, S.t12!, S.t12!, null, null]],
      ["Sam R.", "36 h", [S.n12!, S.n12!, null, null, null, S.n12!, null]],
      ["Casey T.", "36 h", [null, S.d12!, S.d12!, S.d12!, null, null, null]],
      ["Morgan L.", "36 h", [null, null, S.n12!, S.n12!, S.n12!, null, null]],
      ["Riley K.", "36 h", [S.t12!, null, null, null, S.t12!, S.t12!, null]],
      ["Taylor B.", "36 h", [null, null, null, S.d12!, S.d12!, S.d12!, null]],
      ["Drew H.", "36 h", [null, S.n12!, null, null, null, S.n12!, S.n12!]],
    ],
  },
  {
    id: "outpatient",
    label: "Outpatient 5×8",
    summary: "Weekday clinic blocks with late-afternoon staggered coverage",
    rows: [
      [
        "Alex M.",
        "40 h",
        [null, S.clinic!, S.clinic!, S.clinic!, S.clinic!, S.clinic!, null],
      ],
      [
        "Jordan P.",
        "40 h",
        [null, S.late!, S.late!, S.late!, S.late!, S.late!, null],
      ],
      [
        "Sam R.",
        "32 h",
        [null, S.clinic!, S.clinic!, null, S.clinic!, S.clinic!, null],
      ],
      [
        "Casey T.",
        "40 h",
        [null, S.day!, S.day!, S.day!, S.day!, S.day!, null],
      ],
      [
        "Morgan L.",
        "32 h",
        [null, null, S.late!, S.late!, S.late!, S.late!, null],
      ],
      [
        "Riley K.",
        "40 h",
        [null, S.clinic!, S.clinic!, S.clinic!, S.clinic!, S.clinic!, null],
      ],
    ],
  },
];

const QUICK_THEME_IDS: readonly ThemePreference[] = [
  "system",
  "light",
  "clinical-calm",
  "paper-sepia",
  "dark",
  "tokyo-night",
  "high-contrast-dark",
  "colorblind-safe",
];

/** Interactive unit-template sandbox preview using authentic time-of-day shift cards. */
function ExampleWeek({
  preset,
  onSelectPreset,
}: {
  preset: UnitPreset;
  onSelectPreset: (id: UnitPreset["id"]) => void;
}) {
  return (
    <div
      className="first-launch-week"
      aria-label={`Interactive example week for ${preset.label} showing ${preset.rows.length} staff members`}
    >
      <div className="first-launch-week-head">
        <div>
          <p className="first-launch-week-dates">Sample week · January 3–9</p>
          <p className="first-launch-week-sub">
            Theme preview ({preset.summary})
          </p>
        </div>
        <div
          className="first-launch-preset-tabs"
          role="group"
          aria-label="Sample shift pattern preview"
        >
          {UNIT_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="first-launch-preset-btn"
              aria-pressed={item.id === preset.id}
              onClick={() => onSelectPreset(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="first-launch-grid">
        <div className="first-launch-staff-head">Staff</div>
        {DAYS.map((name, index) => (
          <div className="first-launch-date" key={name}>
            {name} <span>{FIRST_DATE + index}</span>
          </div>
        ))}
        {preset.rows.map(([name, hours, shifts]) => (
          <div className="first-launch-row" key={name}>
            <div className="first-launch-person">
              {name}
              <span>{hours}</span>
            </div>
            {shifts.map((shift, index) => (
              <div className="first-launch-cell" key={DAYS[index]}>
                {shift && (
                  <div
                    className={`tod-card first-launch-card ${timeOfDayClass[shift.tod]}`}
                  >
                    <b>{shift.name}</b>
                    <small>{shift.time}</small>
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
  const [pickedTheme, setPickedTheme] = useState<ThemePreference>(() =>
    startingTheme("system"),
  );
  const [presetId, setPresetId] = useState<UnitPreset["id"]>("pharmacy");
  const restore = useRestore();
  const busy = creating || restore.phase !== "idle";
  useAnnouncement(error, "assertive");
  useEffect(() => followTheme(pickedTheme), [pickedTheme]);

  const preset =
    UNIT_PRESETS.find((p) => p.id === presetId) ?? UNIT_PRESETS[0]!;

  function chooseTheme(next: ThemePreference) {
    setPickedTheme(next);
    applyTheme(next);
    rememberTheme(next);
    writePreference(PENDING_FIRST_LAUNCH_THEME_KEY, next);
  }

  async function create() {
    setCreating(true);
    setError("");
    try {
      // Persist the theme chosen here so App.tsx saves it into SQLite settings
      // and opens the Welcome Guide straight at the workspace tour (Step 2).
      writePreference(PENDING_FIRST_LAUNCH_THEME_KEY, pickedTheme);
      writePreference("shifthappens.skipInitialWelcome", "true");
      onCreated(readCommandResult(await createDatabase()));
    } catch (err) {
      setError(errorText(err));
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
          <h1>Plan your department&rsquo;s shifts</h1>
          <p className="first-launch-lede">
            Common hospital shifts, positions, and holidays are ready to adjust.
            Pick a comfortable color theme, see how schedules look in it, and
            start your local workspace.
          </p>
          <div className="first-launch-themes">
            <span className="first-launch-themes-label">
              Workspace lighting &amp; accessibility
            </span>
            <div
              className="first-launch-swatches"
              role="group"
              aria-label="Choose initial theme"
            >
              {QUICK_THEME_IDS.map((id) => {
                const def = getThemeDefinition(id);
                return (
                  <button
                    key={id}
                    type="button"
                    className="first-launch-swatch"
                    aria-pressed={pickedTheme === id}
                    onClick={() => chooseTheme(id)}
                    title={def.description}
                  >
                    <span
                      className="first-launch-dot"
                      style={{
                        background: def.swatches[1],
                        borderColor: def.swatches[3],
                      }}
                      aria-hidden="true"
                    />
                    <span>{def.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="first-launch-actions">
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) void create();
              }}
            >
              {creating ? "Setting up…" : "Start new workspace"}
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
        <ExampleWeek preset={preset} onSelectPreset={setPresetId} />
      </div>
    </main>
  );
}
