import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { desktopInvoke } from "../lib/ipc";
import { listEmployees, employmentLabels } from "../lib/employees";
import { formatHours } from "../lib/duration";
import { listSchedules, type Schedule } from "../lib/schedules";
import { isWeekendOperationalDate } from "../lib/schedulingPolicy";
import { moveDate, planLabel } from "./reviewDates";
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
type Sort = "name" | "minutes" | "nights" | "weekends" | "holidays";
export function FairnessHistory({
  onClose,
  initialEnd,
}: {
  onClose: () => void;
  initialEnd?: string | undefined;
}) {
  const plans = useCommandQuery("finals", () => listSchedules("all"));
  const finals = plans.data?.filter((p) => p.status === "final") ?? [];
  return (
    <ReviewDialog title="Fairness history" onClose={onClose}>
      {plans.loading ? (
        <p role="status">Finding final schedules…</p>
      ) : plans.error ? (
        <p role="alert">{plans.error}</p>
      ) : !finals.length ? (
        <p>
          Finalize a schedule to start tracking scheduled hours, weekend and
          night shifts across rosters.
        </p>
      ) : (
        <History
          plans={finals}
          initialEnd={
            initialEnd ||
            finals.reduce(
              (last, p) => (p.end_date > last ? p.end_date : last),
              "",
            )
          }
        />
      )}
    </ReviewDialog>
  );
}

function History({
  plans,
  initialEnd,
}: {
  plans: Schedule[];
  initialEnd: string;
}) {
  const [end, setEnd] = useState(initialEnd);
  const start = moveDate(end, -55);
  const [sort, setSort] = useState<Sort>("minutes");
  const [peer, setPeer] = useState("all");
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const available = plans.filter(
    (p) => start && p.start_date <= end && p.end_date >= start,
  );
  const selected = available.filter((p) =>
    chosen ? chosen.has(p.id) : !p.archived_at,
  );
  const dates = Array.from({ length: 56 }, (_, i) => moveDate(start, i));
  const counts = dates.map(
    (d) => selected.filter((p) => p.start_date <= d && p.end_date >= d).length,
  );
  const dup = counts.findIndex((n) => n > 1);
  const gaps = dates.filter((_, i) => !counts[i]);
  const schedules = selected.map((p) => ({
    id: p.id,
    expected_revision: p.revision,
  }));
  const request = { schedules, start, end };
  const ready = schedules.length > 0 && dup < 0 && !!start;
  const work = useCommandQuery(ready ? JSON.stringify(request) : null, () =>
    desktopInvoke<DailyWork[]>("get_fairness_history", { request }),
  );
  const staff = useCommandQuery("staff", () =>
    listEmployees("active", null, ""),
  );
  const rows = useMemo(() => {
    const employees = new Map(staff.data?.map((e) => [e.id, e]));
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
      };
      totals.set(id, row);
      return row;
    }
    for (const e of employees.values()) ensure(e.id, e.display_name);
    for (const d of work.data ?? []) {
      const row = ensure(d.employee_id, d.name ?? "Former employee");
      row.minutes += d.minutes;
      row.shifts += d.shifts;
      row.nights += d.nights;
      row.holidays += d.holidays;
      if (isWeekendOperationalDate(d.date)) row.weekends += d.shifts;
    }
    return [...totals.values()]
      .filter((r) => {
        const emp = employees.get(r.id);
        return (
          peer === "all" ||
          (peer === "night"
            ? emp?.can_work_night_shift
            : peer === "weekend"
              ? emp?.can_work_weekends
              : emp?.employment_type === peer)
        );
      })
      .map((r) => ({ ...r, group: employees.get(r.id)?.employment_type }))
      .sort(
        (a, b) =>
          (sort === "name" ? 0 : b[sort] - a[sort]) ||
          a.name.localeCompare(b.name),
      );
  }, [staff.data, work.data, sort, peer]);
  const error = staff.error || work.error;
  return (
    <>
      <div className="review-fields">
        <label>
          Eight weeks ending
          <input
            type="date"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
              setChosen(null);
            }}
          />
          From {start || "—"}
        </label>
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
            <option value="holidays">Holidays</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>
      <fieldset className="review-sources">
        <legend>Final rosters · {selected.length} selected</legend>
        {available.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              checked={selected.includes(p)}
              onChange={(e) => {
                const ids = new Set(selected.map((s) => s.id));
                if (e.target.checked) ids.add(p.id);
                else ids.delete(p.id);
                setChosen(ids);
              }}
            />
            {planLabel(p)} · {new Date(p.updated_at).toLocaleString()}
          </label>
        ))}
        {!available.length && (
          <p>No final schedule covers these dates. Choose another end date.</p>
        )}
      </fieldset>
      {available.length > 0 && !selected.length && (
        <p>Select a final roster to see scheduled hours and shift counts.</p>
      )}
      {dup >= 0 && (
        <p className="notice notice-warn" role="alert">
          Multiple final schedules cover {dates[dup]}. Deselect overlapping
          rosters to avoid counting work twice.
        </p>
      )}
      {ready && gaps.length > 0 && (
        <details className="notice notice-warn">
          <summary>Partial history · {gaps.length} of 56 days missing</summary>
          <p>{gaps.join(", ")}</p>
        </details>
      )}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {ready &&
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
                included.
              </p>
              <strong>
                {rows.length} staff ·{" "}
                {formatHours(rows.reduce((n, r) => n + r.minutes, 0))} scheduled
                · {rows.reduce((n, r) => n + r.nights, 0)} nights ·{" "}
                {rows.reduce((n, r) => n + r.weekends, 0)} weekend shifts
              </strong>
              <ReviewTable
                key={sort + peer + end}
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
                    <td>{r.group ? employmentLabels[r.group] : "Inactive"}</td>
                    <td>{formatHours(r.minutes)}</td>
                    <td>{r.shifts}</td>
                    <td>{r.nights}</td>
                    <td>{r.weekends}</td>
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
