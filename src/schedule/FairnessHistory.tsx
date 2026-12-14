import { formatLocalTimestamp } from "../lib/fileDetails";
import { useMemo, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useDraftSwitch, type DraftSwitch } from "../hooks/useDraftSwitch";
import { DirtySwitchDialog } from "../RecordControls";
import { desktopInvoke } from "../lib/ipc";
import { listEmployees, employmentLabels } from "../lib/employees";
import { formatHours } from "../lib/duration";
import { staffLabels } from "../lib/staffLabels";
import {
  listSchedules,
  planChoiceDetails,
  planLabel,
  type Schedule,
} from "../lib/schedules";
import { isWeekendOperationalDate, shiftShare } from "../lib/schedulingPolicy";
import { moveDate } from "../lib/localDate";
import { CoverageHistory } from "./CoverageHistory";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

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
  | "nights"
  | "weekends"
  | "holidays"
  | "nightShare"
  | "weekendShare";

function Share({
  count,
  total,
  dates,
}: {
  count: number;
  total: number;
  dates: string[];
}) {
  if (!total) return <>—</>;
  const metric = (
    <>
      {count} of {total} <strong>{shiftShare(count, total)}</strong>
    </>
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

function dateLabel(date: string, count: number) {
  return count > 1 ? date + " × " + count : date;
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
  const [saving, setSaving] = useState(0);
  const coverage = mode === "coverage";
  const finals = plans.data ?? [];
  return (
    <ReviewDialog
      title={coverage ? "Coverage history" : "Fairness history"}
      busy={saving > 0}
      onClose={() => dates.change(onClose)}
    >
      {dates.pending && (
        <DirtySwitchDialog
          subject="publication dates"
          onCancel={dates.cancel}
          onDiscard={dates.discard}
        />
      )}
      {plans.loading ? (
        <p role="status">Finding final schedules…</p>
      ) : plans.error ? (
        <p role="alert">{plans.error}</p>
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
  function changeWindow(change: () => void) {
    edits.change(() => {
      dirtyPlans.current.clear();
      edits.setDirty(false);
      change();
    });
  }
  const [end, setEnd] = useState(initialEnd);
  const [sort, setSort] = useState<Sort>("minutes");
  const [peer, setPeer] = useState("all");
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const details = useMemo(() => planChoiceDetails(plans), [plans]);
  const { start, available, dates, dayIndex } = useMemo(() => {
    const start = moveDate(end, -55);
    const dates = start
      ? Array.from({ length: 56 }, (_, i) => moveDate(start, i))
      : [];
    return {
      start,
      available: start
        ? plans.filter((p) => p.start_date <= end && p.end_date >= start)
        : [],
      dates,
      dayIndex: new Map(dates.map((date, i) => [date, i])),
    };
  }, [plans, end]);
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
  const ready = selected.length > 0 && !duplicate;
  const work = useCommandQuery(
    !coverage && ready ? JSON.stringify(request) : null,
    () => desktopInvoke<DailyWork[]>("get_fairness_history", { request }),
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
        nightDates: string[];
        weekendDates: string[];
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
      if (d.nights) row.nightDates.push(dateLabel(d.date, d.nights));
      if (weekends.get(d.date)) {
        row.weekends += d.shifts;
        row.weekendDates.push(dateLabel(d.date, d.shifts));
      }
    }
    return [...totals.values()].map((r) => ({
      ...r,
      employee: employees.get(r.id),
      nightShare: r.shifts ? r.nights / r.shifts : -1,
      weekendShare: r.shifts ? r.weekends / r.shifts : -1,
      nightDates: r.nightDates.sort(),
      weekendDates: r.weekendDates.sort(),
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
        .sort(
          (a, b) =>
            (sort === "name" ? 0 : b[sort] - a[sort]) ||
            a.name.localeCompare(b.name),
        ),
    [staffTotals, sort, peer],
  );
  const error = staff.error || work.error;
  return (
    <>
      <div className="review-fields">
        <label>
          Eight weeks ending
          <input
            type="date"
            value={end}
            disabled={saving}
            onChange={(e) => {
              const value = e.target.value;
              changeWindow(() => {
                setEnd(value);
                setChosen(null);
              });
            }}
          />
          From {start || "—"}
        </label>
        {!coverage && (
          <>
            {" "}
            <label>
              Compare staff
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
            <label>
              Sort by
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as Sort)}
              >
                <option value="minutes">Scheduled hours</option>
                <option value="nights">Nights</option>
                <option value="weekends">Weekends</option>
                <option value="nightShare">Night share (%)</option>
                <option value="weekendShare">Weekend share (%)</option>
                <option value="holidays">Holidays</option>
                <option value="name">Name</option>
              </select>
            </label>
          </>
        )}
      </div>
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
                changeWindow(() => setChosen(ids));
              }}
            />
            {planLabel(p)} · {details.has(p.id) && details.get(p.id) + " · "}
            Updated {formatLocalTimestamp(p.updated_at)}
          </label>
        ))}
        {!available.length && (
          <p>No final schedule covers these dates. Choose another end date.</p>
        )}
      </fieldset>
      {available.length > 0 && !selected.length && (
        <p>Select a final roster to view history.</p>
      )}
      {duplicate && (
        <p className="notice notice-warn" role="alert">
          Multiple final schedules cover {duplicate}. Deselect overlapping
          rosters to avoid counting work twice.
        </p>
      )}
      {ready && gaps.length > 0 && (
        <details className="notice notice-warn">
          <summary>Partial history · {gaps.length} of 56 days missing</summary>
          <p>{gaps.join(", ")}</p>
        </details>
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
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {ready &&
        !coverage &&
        !error &&
        (staff.loading || work.loading ? (
          <p role="status">Loading daily totals…</p>
        ) : (
          !work.stale &&
          work.data && (
            <>
              <p className="fine-print">
                Scheduled paid hours only. Each assigned shift counts once on
                its operational date. Weekend means Saturday or Sunday. Filters
                use current staff settings. Active staff with no assignments are
                included. Percentages use each person’s scheduled shifts. Expand
                a count for dates. A weekend night counts in both columns.
              </p>
              <strong>
                {rows.length} staff ·{" "}
                {formatHours(rows.reduce((n, r) => n + r.minutes, 0))} scheduled
                · {rows.reduce((n, r) => n + r.nights, 0)} nights ·{" "}
                {rows.reduce((n, r) => n + r.weekends, 0)} weekend shifts
              </strong>
              <ReviewTable
                key={JSON.stringify([sort, peer, request])}
                headers={[
                  "Employee",
                  "Group",
                  "Hours",
                  "Shifts",
                  "Nights",
                  "Weekends",
                  "Holidays",
                ]}
                rows={rows}
                render={(r) => (
                  <>
                    <td>{r.name}</td>
                    <td>
                      {r.employee
                        ? employmentLabels[r.employee.employment_type]
                        : "Inactive"}
                    </td>
                    <td>{formatHours(r.minutes)}</td>
                    <td>{r.shifts}</td>
                    <td>
                      <Share
                        count={r.nights}
                        total={r.shifts}
                        dates={r.nightDates}
                      />
                    </td>
                    <td>
                      <Share
                        count={r.weekends}
                        total={r.shifts}
                        dates={r.weekendDates}
                      />
                    </td>
                    <td>{r.holidays}</td>
                  </>
                )}
              />
            </>
          )
        ))}
    </>
  );
}
