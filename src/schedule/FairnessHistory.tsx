import { formatLocalTimestamp } from "../lib/fileDetails";
import { useMemo, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useAnnouncement } from "../lib/announce";
import { useDraftSwitch, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { Confirmation, DirtySwitchDialog, HowItWorks } from "../RecordControls";
import { CopyPath } from "../components/CopyPath";
import { desktopInvoke } from "../lib/ipc";
import { listEmployees, employmentLabels } from "../lib/employees";
import { formatHours } from "../lib/duration";
import { staffLabels } from "../lib/staffLabels";
import {
  listSchedules,
  planChoiceDetails,
  type Schedule,
} from "../lib/schedules";
import { isWeekendOperationalDate, shiftShare } from "../lib/schedulingPolicy";
import {
  displayLocalDate,
  localDateOrdinal,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { CoverageHistory } from "./CoverageHistory";
import { ReviewDialog } from "./ReviewDialog";
import {
  buildSafeCsv,
  chooseCsvDestination,
  downloadTextFallback,
  exportReportCsv,
} from "../lib/calendarExport";
import { toggleLighterLoad, useLighterLoadIds } from "../lib/lighterLoad";
import { planLabel } from "../year/yearPlan";

function hardShifts(row: {
  shifts: number;
  nights: number;
  weekends: number;
}): {
  label: "Many" | "Some" | "Few" | "No shifts";
  cls: string;
} {
  if (row.shifts === 0) return { label: "No shifts", cls: "tag-muted" };
  const nightPct = (row.nights / row.shifts) * 100;
  const wkndPct = (row.weekends / row.shifts) * 100;
  if (nightPct >= 60 || wkndPct >= 50 || (nightPct >= 45 && wkndPct >= 35))
    return { label: "Many", cls: "tag-warn" };
  if (nightPct >= 35 || wkndPct >= 35)
    return { label: "Some", cls: "tag-muted" };
  return { label: "Few", cls: "tag-muted" };
}

interface DailyWork {
  employee_id: string;
  name: string | null;
  date: string;
  minutes: number;
  shifts: number;
  nights: number;
  holidays: number;
}
type Sort =
  | "name"
  | "minutes"
  | "shifts"
  | "nights"
  | "weekends"
  | "holidays"
  | "nightShare"
  | "weekendShare";

type WindowPreset = "4w" | "8w" | "12w" | "custom";

const WINDOW_PRESETS: readonly {
  id: WindowPreset;
  label: string;
  days: number | null;
}[] = [
  { id: "4w", label: "4 weeks", days: 28 },
  { id: "8w", label: "8 weeks", days: 56 },
  { id: "12w", label: "12 weeks", days: 84 },
  { id: "custom", label: "Custom range", days: null },
];

/** Matches HISTORY_DAY_LIMIT in roster_review.rs. */
const MAX_HISTORY_DAYS = 366;
/** The 8-week preset's start, used when switching to a custom range. */
const DEFAULT_START_OFFSET = -55;

function Share({
  count,
  total,
  dates,
  barTone,
}: {
  count: number;
  total: number;
  dates: string[];
  barTone: "night" | "weekend";
}) {
  if (!total) return <>—</>;
  const pct = Math.min(100, Math.round((count / total) * 100));
  const metric = (
    <span className="hist-share-cell">
      <span className="hist-share-track" aria-hidden="true">
        <span
          className={`hist-share-bar is-${barTone}${pct >= 50 ? " is-high" : ""}`}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="display">
        {count}/{total} <strong>{shiftShare(count, total)}</strong>
      </span>
    </span>
  );
  return count ? (
    <details className="fairness-dates">
      <summary>{metric}</summary>
      {dates.map((day) => (
        <div key={day}>{day}</div>
      ))}
    </details>
  ) : (
    metric
  );
}

interface DateCount {
  date: string;
  count: number;
}

/** Earliest first. Sorted before formatting: as text, Apr is before Jan. */
function dateLabels(dates: DateCount[]) {
  return dates
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map(({ date, count }) => {
      const formatted = displayLocalDate(date);
      return count > 1 ? `${formatted} × ${count}` : formatted;
    });
}

export function FairnessHistory({
  onClose,
  initialEnd,
  mode,
}: {
  mode: "history" | "coverage";
  onClose: () => void;
  initialEnd?: string | undefined;
}) {
  const plans = useCommandQuery("finals", () => listSchedules("all_finals"));
  const dates = useDraftSwitch();
  // A date form unregisters its own edit while its history tab is hidden.
  useWindowDraft(dates.dirty, "publication dates");
  const [saving, setSaving] = useState(0);
  const [activeTab, setActiveTab] = useState<"history" | "coverage">(mode);
  const coverage = activeTab === "coverage";
  const finals = plans.data ?? [];
  const handleClose = () => dates.change(onClose);
  useAnnouncement(plans.loading ? "Finding final schedules…" : null);
  useAnnouncement(plans.loading ? null : plans.error, "assertive");
  return (
    <ReviewDialog
      title="History & analytics"
      subtitle="Compare final schedules over 4, 8 or 12 weeks, or any dates you choose"
      busy={saving > 0}
      onClose={handleClose}
      footer={
        <>
          <span className="fine-print">
            Read-only totals from finalized schedules in the selected window.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={saving > 0}
            onClick={handleClose}
          >
            Close
          </button>
        </>
      }
    >
      <div
        className="segmented"
        role="group"
        aria-label="Analytics report"
        style={{ marginBottom: 12 }}
      >
        <button
          type="button"
          disabled={saving > 0}
          aria-pressed={activeTab === "history"}
          onClick={() => dates.change(() => setActiveTab("history"))}
        >
          Fairness history
        </button>
        <button
          type="button"
          disabled={saving > 0}
          aria-pressed={activeTab === "coverage"}
          onClick={() => dates.change(() => setActiveTab("coverage"))}
        >
          Coverage history
        </button>
      </div>
      {dates.pending && (
        <DirtySwitchDialog
          subject="publication dates"
          onCancel={dates.cancel}
          onDiscard={dates.discard}
        />
      )}
      {plans.loading ? (
        <p>Finding final schedules…</p>
      ) : plans.error ? (
        <p className="notice notice-error">{plans.error}</p>
      ) : !finals.length ? (
        <p>Finalize a schedule to review staffing across rosters.</p>
      ) : (
        <History
          edits={dates}
          saving={saving > 0}
          onBusy={(busy) => setSaving((n) => n + (busy ? 1 : -1))}
          coverage={coverage}
          plans={finals}
          initialEnd={
            initialEnd ||
            (finals.some((p) => !p.archived_at)
              ? finals.filter((p) => !p.archived_at)
              : finals
            ).reduce((last, p) => (p.end_date > last ? p.end_date : last), "")
          }
        />
      )}
    </ReviewDialog>
  );
}

function History({
  plans,
  initialEnd,
  coverage,
  edits,
  saving,
  onBusy,
}: {
  coverage: boolean;
  plans: readonly Schedule[];
  initialEnd: string;
  edits: DraftSwitch;
  saving: boolean;
  onBusy: (busy: boolean) => void;
}) {
  // Reloading the report replaces every publication form. Saving one
  // roster must not clear the guard for other unfinished dates.
  const dirtyPlans = useRef(new Set<string>());
  function markDate(id: string, dirty: boolean) {
    if (dirty) dirtyPlans.current.add(id);
    else dirtyPlans.current.delete(id);
    edits.setDirty(dirtyPlans.current.size > 0);
  }
  /**
   * Discards open publication edits and the source choice, then applies
   * `change`, which must load a different report.
   */
  function changeWindow(change: () => void) {
    edits.change(() => {
      dirtyPlans.current.clear();
      edits.setDirty(false);
      setChosen(null);
      change();
    });
  }
  const [preset, setPreset] = useState<WindowPreset>("8w");
  const [end, setEnd] = useState(initialEnd);
  const [customStart, setCustomStart] = useState(
    () => moveDate(initialEnd, DEFAULT_START_OFFSET) || initialEnd,
  );
  const [sort, setSort] = useState<Sort>("minutes");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [peer, setPeer] = useState("all");
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [datesTouched, setDatesTouched] = useState(false);
  const [csvFeedback, setCsvFeedback] = useState<{
    message: string;
    path?: string | undefined;
    failed: boolean;
  } | null>(null);
  const [overwritePending, setOverwritePending] = useState<{
    path: string;
    csv: string;
    token: string;
  } | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const lighterIds = useLighterLoadIds();

  async function finishCsvExport(
    path: string,
    csv: string,
    token: string | null,
  ) {
    setExportingCsv(true);
    try {
      const res = await exportReportCsv(path, csv, token);
      if (res.status === "requires_overwrite") {
        setOverwritePending({ path, csv, token: res.overwrite_token });
        return;
      }
      setOverwritePending(null);
      if (res.status === "success") {
        setCsvFeedback({
          message: "Saved fairness history CSV.",
          path: res.data.destination_path,
          failed: false,
        });
      } else {
        setCsvFeedback({
          message:
            "error" in res ? res.error.message : "CSV export could not finish.",
          failed: true,
        });
      }
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleExportCsv() {
    if (!rows.length || exportingCsv) return;
    setCsvFeedback(null);
    const csv = buildSafeCsv(
      [
        "Employee",
        "Group",
        "Paid Hours",
        "Shifts",
        "Nights",
        "Night Share",
        "Weekends",
        "Weekend Share",
        "Holidays",
        "Fewer Next Time",
      ],
      rows.map((r) => [
        r.name,
        r.employee ? employmentLabels[r.employee.employment_type] : "Inactive",
        formatHours(r.minutes),
        r.shifts,
        r.nights,
        r.shifts ? shiftShare(r.nights, r.shifts) : "—",
        r.weekends,
        r.shifts ? shiftShare(r.weekends, r.shifts) : "—",
        r.holidays,
        lighterIds.has(r.id) ? "Yes" : "No",
      ]),
    );
    const filename = `Fairness history ${start} to ${end}.csv`;
    if (downloadTextFallback(filename, csv, "text/csv;charset=utf-8")) {
      setCsvFeedback({ message: `Downloaded ${filename}`, failed: false });
      return;
    }
    const path = await chooseCsvDestination(filename);
    if (!path) return;
    await finishCsvExport(path, csv, null);
  }
  const details = useMemo(() => planChoiceDetails(plans), [plans]);

  const presetDays = WINDOW_PRESETS.find((w) => w.id === preset)?.days ?? null;

  const { start, available, dates, dayIndex, rangeError } = useMemo(() => {
    const startDate =
      preset === "custom"
        ? customStart
        : presetDays
          ? moveDate(end, -(presetDays - 1))
          : "";
    const invalid = (rangeError: string, start = startDate) => ({
      start,
      available: [] as Schedule[],
      dates: [] as string[],
      dayIndex: new Map<string, number>(),
      rangeError,
    });
    const parsedStart = parseLocalDate(startDate);
    const parsedEnd = parseLocalDate(end);
    if (!parsedStart.ok || !parsedEnd.ok)
      return invalid("Choose valid start and end dates.", "");
    const span =
      localDateOrdinal(parsedEnd.value) -
      localDateOrdinal(parsedStart.value) +
      1;
    if (span <= 0)
      return invalid("End date must be on or after the start date.");
    if (span > MAX_HISTORY_DAYS)
      return invalid(
        `Choose a range of at most ${MAX_HISTORY_DAYS} days (1 year).`,
      );
    const dates = Array.from({ length: span }, (_, i) =>
      moveDate(startDate, i),
    );
    return {
      start: startDate,
      available: plans.filter(
        (p) => p.start_date <= end && p.end_date >= startDate,
      ),
      dates,
      dayIndex: new Map(dates.map((date, i) => [date, i])),
      rangeError: "",
    };
  }, [plans, end, preset, presetDays, customStart]);

  const { selected, duplicate, gaps, request } = useMemo(() => {
    const selected = available.filter((p) =>
      chosen ? chosen.has(p.id) : !p.archived_at,
    );
    // Count starts and the day after each inclusive end, clipping to the window.
    const changes = new Int32Array(dates.length + 1);
    const schedules = selected.map((p) => {
      const first = dayIndex.get(p.start_date) ?? 0;
      const after = (dayIndex.get(p.end_date) ?? dates.length - 1) + 1;
      changes[first]!++;
      changes[after]!--;
      return { id: p.id, expected_revision: p.revision };
    });
    let count = 0;
    let duplicate: string | undefined;
    const gaps: string[] = [];
    for (const [i, day] of dates.entries()) {
      count += changes[i]!;
      if (!count) gaps.push(day);
      if (count > 1) duplicate ??= day;
    }
    return { selected, duplicate, gaps, request: { schedules, start, end } };
  }, [available, chosen, dates, dayIndex, start, end]);

  const ready = !rangeError && selected.length > 0 && !duplicate;
  const work = useCommandQuery(
    !coverage && ready ? JSON.stringify(request) : null,
    () => desktopInvoke<DailyWork[]>("get_fairness_history", { request }),
    250,
  );
  const staff = useCommandQuery(coverage ? null : "staff", () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const staffTotals = useMemo(() => {
    const historyNames = (work.data ?? []).map((d) => ({
      assigned_employee_id: d.employee_id,
      employee_display_name_snapshot: d.name ?? "Former employee",
    }));
    const names = staffLabels(staff.data ?? [], historyNames);
    const employees = new Map(names.employees().map((e) => [e.id, e]));
    const totals = new Map<
      string,
      {
        id: string;
        name: string;
        minutes: number;
        weekends: number;
        nights: number;
        shifts: number;
        holidays: number;
        nightDates: DateCount[];
        weekendDates: DateCount[];
      }
    >();
    function ensure(id: string, name: string) {
      const row = totals.get(id) ?? {
        id,
        name,
        minutes: 0,
        weekends: 0,
        nights: 0,
        shifts: 0,
        holidays: 0,
        nightDates: [],
        weekendDates: [],
      };
      totals.set(id, row);
      return row;
    }
    for (const e of employees.values()) ensure(e.id, e.display_name);
    const weekends = new Map<string, boolean>();
    for (const d of work.data ?? []) {
      if (!weekends.has(d.date))
        weekends.set(d.date, isWeekendOperationalDate(d.date));
      const row = ensure(
        d.employee_id,
        names.label(d.employee_id, d.name ?? "Former employee"),
      );
      row.minutes += d.minutes;
      row.shifts += d.shifts;
      row.nights += d.nights;
      row.holidays += d.holidays;
      if (d.nights) row.nightDates.push({ date: d.date, count: d.nights });
      if (weekends.get(d.date)) {
        row.weekends += d.shifts;
        row.weekendDates.push({ date: d.date, count: d.shifts });
      }
    }
    return [...totals.values()].map((r) => ({
      ...r,
      employee: employees.get(r.id),
      nightShare: r.shifts ? r.nights / r.shifts : -1,
      weekendShare: r.shifts ? r.weekends / r.shifts : -1,
      nightDates: dateLabels(r.nightDates),
      weekendDates: dateLabels(r.weekendDates),
    }));
  }, [staff.data, work.data]);

  const rows = useMemo(
    () =>
      staffTotals
        .filter(
          ({ employee }) =>
            peer === "all" ||
            (peer === "night"
              ? employee?.can_work_night_shift
              : peer === "weekend"
                ? employee?.can_work_weekends
                : employee?.employment_type === peer),
        )
        .sort((a, b) => {
          const dir = sortDir === "asc" ? 1 : -1;
          if (sort === "name") return dir * a.name.localeCompare(b.name);
          const diff = a[sort] - b[sort];
          return diff !== 0 ? dir * diff : a.name.localeCompare(b.name);
        }),
    [staffTotals, sort, sortDir, peer],
  );

  const fairnessKpis = useMemo(() => {
    if (!rows.length) return null;
    const totalMins = rows.reduce((n, r) => n + r.minutes, 0);
    const sortedMins = rows.map((r) => r.minutes).sort((a, b) => a - b);
    const mid = Math.floor(sortedMins.length / 2);
    const medianMins =
      sortedMins.length % 2 === 1
        ? sortedMins[mid]!
        : Math.round((sortedMins[mid - 1]! + sortedMins[mid]!) / 2);
    const nightShares = rows
      .filter((r) => r.shifts > 0)
      .map((r) => Math.round((r.nights / r.shifts) * 100));
    const wkndShares = rows
      .filter((r) => r.shifts > 0)
      .map((r) => Math.round((r.weekends / r.shifts) * 100));
    return {
      totalMins,
      medianMins,
      nightRange: nightShares.length
        ? `${Math.min(...nightShares)}% – ${Math.max(...nightShares)}%`
        : "—",
      wkndRange: wkndShares.length
        ? `${Math.min(...wkndShares)}% – ${Math.max(...wkndShares)}%`
        : "—",
    };
  }, [rows]);

  const error = staff.error || work.error;
  const duplicateText = duplicate
    ? `Multiple final schedules cover ${displayLocalDate(duplicate)}. Deselect overlapping rosters to avoid counting work twice.`
    : null;
  // A date error is announced once the date is left, as other field errors
  // are, not on each typed digit.
  useAnnouncement(datesTouched ? rangeError : null);
  useAnnouncement(duplicateText);
  useAnnouncement(error, "assertive");
  useAnnouncement(
    ready && !coverage && !error && (staff.loading || work.loading)
      ? "Loading daily totals…"
      : null,
  );
  const showSources =
    sourcesOpen ||
    Boolean(duplicate) ||
    available.length === 0 ||
    selected.length === 0;
  const coveredDays = dates.length - gaps.length;

  function selectPreset(next: WindowPreset, days: number | null) {
    const nextStart = days
      ? moveDate(end, 1 - days)
      : start || moveDate(end, DEFAULT_START_OFFSET) || end;
    const apply = () => {
      if (next === "custom") setCustomStart(nextStart);
      setPreset(next);
    };
    // The same dates keep the same report, so open publication edits stay too.
    if (nextStart === start) apply();
    else changeWindow(apply);
  }

  function shiftWindow(direction: -1 | 1) {
    const step = presetDays ?? Math.max(1, dates.length);
    const nextEnd = moveDate(end, direction * step);
    if (!nextEnd) return;
    changeWindow(() => {
      if (preset === "custom") {
        const nextStart = moveDate(customStart, direction * step);
        if (nextStart) setCustomStart(nextStart);
      }
      setEnd(nextEnd);
    });
  }

  function sortHeader(col: Sort, label: string, numeric = false) {
    const active = sort === col;
    const ascending = active ? sortDir === "asc" : col === "name";
    return (
      <th
        scope="col"
        className={numeric ? "num" : undefined}
        aria-sort={active ? (ascending ? "ascending" : "descending") : "none"}
      >
        <button
          type="button"
          className={`hist-sort-btn${active ? " is-active" : ""}`}
          onClick={() => {
            if (active) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
            else {
              setSort(col);
              setSortDir(col === "name" ? "asc" : "desc");
            }
          }}
        >
          {label}
          {active && <span aria-hidden="true"> {ascending ? "↑" : "↓"}</span>}
        </button>
      </th>
    );
  }

  return (
    <>
      <div className="hist-toolbar">
        <div className="hist-toolbar-row">
          <div className="segmented" role="group" aria-label="History window">
            {WINDOW_PRESETS.map((w) => (
              <button
                key={w.id}
                type="button"
                disabled={saving}
                aria-pressed={preset === w.id}
                onClick={() => selectPreset(w.id, w.days)}
              >
                {w.label}
              </button>
            ))}
          </div>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-sm"
              disabled={saving || !end}
              aria-label="Previous window"
              onClick={() => shiftWindow(-1)}
            >
              ‹
            </button>
            {preset === "custom" && (
              <label className="hist-inline-date">
                <span>Start</span>
                <input
                  type="date"
                  value={customStart}
                  disabled={saving}
                  onChange={(e) => {
                    const val = e.target.value;
                    changeWindow(() => setCustomStart(val));
                  }}
                  onBlur={() => setDatesTouched(true)}
                />
              </label>
            )}
            <label className="hist-inline-date">
              <span>{preset === "custom" ? "End" : "Ending"}</span>
              <input
                type="date"
                value={end}
                disabled={saving}
                onChange={(e) => {
                  const value = e.target.value;
                  changeWindow(() => setEnd(value));
                }}
                onBlur={() => setDatesTouched(true)}
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={saving || !end}
              aria-label="Next window"
              onClick={() => shiftWindow(1)}
            >
              ›
            </button>
          </div>
        </div>

        <div className="hist-toolbar-meta">
          <div className="cluster">
            {start && end && !rangeError && (
              <span className="display fine-print">
                {displayLocalDate(start)} – {displayLocalDate(end)} (
                {dates.length} {dates.length === 1 ? "day" : "days"})
              </span>
            )}
            {!rangeError && (
              <button
                type="button"
                className={`tag hist-sources-toggle${duplicate ? " tag-danger" : gaps.length > 0 ? " tag-warn" : " tag-ok"}`}
                aria-expanded={showSources}
                onClick={() => setSourcesOpen((v) => !v)}
              >
                {selected.length} final{" "}
                {selected.length === 1 ? "roster" : "rosters"} · {coveredDays}/
                {dates.length} days {showSources ? "▴" : "▾"}
              </button>
            )}
          </div>
          {!coverage && (
            <div className="cluster" style={{ gap: 8 }}>
              <label className="hist-inline-date">
                <span>Compare staff</span>
                <select value={peer} onChange={(e) => setPeer(e.target.value)}>
                  <option value="all">All staff</option>
                  <option value="night">Can work nights</option>
                  <option value="weekend">Can work weekends</option>
                  {Object.entries(employmentLabels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!rows.length}
                onClick={() => void handleExportCsv()}
              >
                Export CSV
              </button>
            </div>
          )}
        </div>
        {csvFeedback && (
          <div
            className={`notice ${csvFeedback.failed ? "notice-error" : "notice-success"}`}
            role={csvFeedback.failed ? "alert" : "status"}
          >
            <p>{csvFeedback.message}</p>
            {csvFeedback.path && <CopyPath path={csvFeedback.path} />}
          </div>
        )}
      </div>
      {overwritePending && (
        <Confirmation
          title="Replace existing CSV?"
          confirmLabel="Replace file"
          busy={exportingCsv}
          onCancel={() => setOverwritePending(null)}
          onConfirm={() =>
            void finishCsvExport(
              overwritePending.path,
              overwritePending.csv,
              overwritePending.token,
            )
          }
        >
          <p>
            A file already exists at <code>{overwritePending.path}</code>.
            Replace it with this fairness history export?
          </p>
        </Confirmation>
      )}

      {rangeError && <p className="notice notice-error">{rangeError}</p>}

      {!rangeError && showSources && (
        <fieldset className="review-sources" disabled={saving}>
          <legend>Final rosters · {selected.length} selected</legend>
          {available.map((p) => (
            <label key={p.id}>
              <input
                type="checkbox"
                checked={chosen ? chosen.has(p.id) : !p.archived_at}
                onChange={(e) => {
                  const ids = new Set(selected.map((s) => s.id));
                  if (e.target.checked) ids.add(p.id);
                  else ids.delete(p.id);
                  changeWindow(() => {
                    setChosen(ids);
                    // The list can be open only because of the old choice.
                    // Keep it open while the manager is using it.
                    setSourcesOpen(true);
                  });
                }}
              />
              {planLabel(p)} · {details.has(p.id) && details.get(p.id) + " · "}
              Updated {formatLocalTimestamp(p.updated_at)}
            </label>
          ))}
          {!available.length && (
            <p>
              No final schedule covers these dates. Choose another date window.
            </p>
          )}
        </fieldset>
      )}

      {!rangeError && available.length > 0 && !selected.length && (
        <p className="summary-line">Select a final roster to view history.</p>
      )}
      {duplicateText && <p className="notice notice-warn">{duplicateText}</p>}
      {ready && gaps.length > 0 && (
        <div className="notice notice-warn">
          <p>
            <strong>Partial history:</strong> {gaps.length} of {dates.length}{" "}
            days are not covered by a selected final roster.
          </p>
          <details>
            <summary>Missing dates ({gaps.length})</summary>
            <p className="muted">
              {gaps.map((day) => displayLocalDate(day)).join(", ")}
            </p>
          </details>
        </div>
      )}
      {ready && coverage && (
        <CoverageHistory
          plans={selected}
          details={details}
          start={start}
          end={end}
          onDirty={markDate}
          onBusy={onBusy}
        />
      )}
      {error && <p className="notice notice-error">{error}</p>}
      {ready &&
        !coverage &&
        !error &&
        (staff.loading || work.loading ? (
          <p className="status-line">Loading daily totals…</p>
        ) : (
          !work.stale &&
          work.data && (
            <>
              {fairnessKpis && (
                <div className="kpi-strip">
                  <div className="kpi-tile">
                    <span className="kpi-label">Staff shown</span>
                    <span className="kpi-value">{rows.length}</span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Total scheduled</span>
                    <span className="kpi-value">
                      {formatHours(fairnessKpis.totalMins)}
                    </span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Median hours</span>
                    <span className="kpi-value">
                      {formatHours(fairnessKpis.medianMins)}
                    </span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Night share</span>
                    <span className="kpi-value">{fairnessKpis.nightRange}</span>
                  </div>
                  <div className="kpi-tile">
                    <span className="kpi-label">Weekend share</span>
                    <span className="kpi-value">{fairnessKpis.wkndRange}</span>
                  </div>
                </div>
              )}

              <div className="review-results">
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {sortHeader("name", "Employee")}
                        <th scope="col">Group</th>
                        {sortHeader("minutes", "Hours", true)}
                        {sortHeader("shifts", "Shifts", true)}
                        {sortHeader("nightShare", "Night share", true)}
                        {sortHeader("weekendShare", "Weekend share", true)}
                        {sortHeader("holidays", "Holidays", true)}
                        <th scope="col">Nights and weekends</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => {
                        const hard = hardShifts(r);
                        const protectedNext = lighterIds.has(r.id);
                        return (
                          <tr key={r.id}>
                            <td>
                              <strong>{r.name}</strong>
                            </td>
                            <td className="hist-group">
                              {r.employee
                                ? employmentLabels[r.employee.employment_type]
                                : "Inactive"}
                            </td>
                            <td className="num display">
                              {formatHours(r.minutes)}
                            </td>
                            <td className="num display">{r.shifts}</td>
                            <td className="num">
                              <Share
                                count={r.nights}
                                total={r.shifts}
                                dates={r.nightDates}
                                barTone="night"
                              />
                            </td>
                            <td className="num">
                              <Share
                                count={r.weekends}
                                total={r.shifts}
                                dates={r.weekendDates}
                                barTone="weekend"
                              />
                            </td>
                            <td className="num display">{r.holidays}</td>
                            <td>
                              <div className="hist-hard">
                                <span className={`tag ${hard.cls}`}>
                                  {hard.label}
                                </span>
                                <button
                                  type="button"
                                  className={`btn btn-sm${protectedNext ? " btn-primary" : " btn-quiet"}`}
                                  aria-pressed={protectedNext}
                                  title="A reminder on this PC to give fewer nights and weekends next time"
                                  onClick={() => toggleLighterLoad(r.id)}
                                >
                                  Fewer next time
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <HowItWorks label="How history totals are calculated">
                <p>
                  Scheduled paid hours only. Each assigned shift counts once on
                  its operational date. Weekend means Saturday or Sunday.
                  Filters use current staff settings, and active staff with no
                  assignments are included. Percentages use each person&rsquo;s
                  scheduled shifts as the denominator. Expand any count to see
                  dates; a weekend night counts in both columns.
                  &ldquo;Many&rdquo; means at least 60% nights, 50% weekend
                  shifts, or 45% and 35% together; &ldquo;Some&rdquo; starts at
                  35% of either.
                </p>
              </HowItWorks>
            </>
          )
        ))}
    </>
  );
}
