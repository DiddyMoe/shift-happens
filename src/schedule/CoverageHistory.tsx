import { shortWeekdays, weekdayNames } from "../lib/calendar";
import { Activity, useMemo, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { desktopInvoke } from "../lib/ipc";
import {
  displayLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";

import type { Schedule } from "../lib/schedules";
import {
  buildSafeCsv,
  chooseCsvDestination,
  downloadTextFallback,
  exportReportCsv,
} from "../lib/calendarExport";
import { Confirmation, HowItWorks, LoadError } from "../RecordControls";
import { CopyPath } from "../components/CopyPath";
import { useAnnouncement } from "../lib/announce";
import { Publication } from "./Publication";

interface PositionDay {
  date: string;
  position_id: string;
  position: string;
  slots: number;
  open_slots: number;
  edited: number;
}
interface Report {
  days: PositionDay[];
  publications: Record<string, string>;
}
/**
 * One label per position: its name on the latest date. Position names need
 * not be unique, so positions that share one are numbered in the order they
 * first appear.
 */
function positionLabels(
  rows: readonly {
    positionId: string;
    name: string;
    first: string;
    latest: string;
  }[],
) {
  const positions = new Map<
    string,
    { name: string; first: string; latest: string }
  >();
  for (const row of rows) {
    const seen = positions.get(row.positionId);
    if (!seen) {
      const { name, first, latest } = row;
      positions.set(row.positionId, { name, first, latest });
      continue;
    }
    if (row.latest > seen.latest) {
      seen.latest = row.latest;
      seen.name = row.name;
    }
    if (row.first < seen.first) seen.first = row.first;
  }
  const byName = new Map<string, [string, string][]>();
  for (const [id, { name, first }] of positions)
    byName.set(name, [...(byName.get(name) ?? []), [id, first]]);
  const labels = new Map<string, string>();
  for (const [name, ids] of byName) {
    ids.sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
    ids.forEach(([id], index) =>
      labels.set(id, ids.length > 1 ? `${name} (${index + 1})` : name),
    );
  }
  return labels;
}

function summarize(days: PositionDay[]) {
  const groups = new Map<
    string,
    {
      positionId: string;
      name: string;
      first: string;
      latest: string;
      weekday: number;
      dates: number;
      gaps: string[];
      slots: number;
      open: number;
      edited: number;
    }
  >();
  let slots = 0,
    open = 0,
    edited = 0;
  for (const day of days) {
    const date = parseLocalDate(day.date);
    if (!date.ok) return null;
    const weekday = localWeekday(date.value);
    const key = weekday + ":" + day.position_id;
    const row = groups.get(key) ?? {
      positionId: day.position_id,
      name: day.position,
      first: day.date,
      latest: day.date,
      weekday,
      dates: 0,
      gaps: [],
      slots: 0,
      open: 0,
      edited: 0,
    };
    if (day.date > row.latest) {
      row.latest = day.date;
      row.name = day.position;
    }
    if (day.date < row.first) row.first = day.date;
    row.dates++;
    if (day.open_slots) row.gaps.push(day.date);
    row.slots += day.slots;
    row.open += day.open_slots;
    row.edited += day.edited;
    slots += day.slots;
    open += day.open_slots;
    edited += day.edited;
    groups.set(key, row);
  }
  const labels = positionLabels([...groups.values()]);
  const rows = [...groups.values()]
    .map((row) => ({ ...row, name: labels.get(row.positionId) ?? row.name }))
    .sort(
      (a, b) =>
        b.gaps.length - a.gaps.length ||
        b.open - a.open ||
        a.name.localeCompare(b.name) ||
        a.weekday - b.weekday,
    );
  return { slots, open, edited, rows };
}

export function CoverageHistory({
  plans,
  details,
  start,
  end,
  onDirty,
  onBusy,
}: {
  plans: Schedule[];
  details: ReadonlyMap<string, string>;
  start: string;
  end: string;
  onDirty: (id: string, dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
}) {
  const today = useLocalToday();
  const request = {
    schedules: plans.map((p) => ({ id: p.id, expected_revision: p.revision })),
    start,
    end,
  };
  const report = useCommandQuery(
    JSON.stringify(request),
    () => desktopInvoke<Report>("get_coverage_history", { request }),
    250,
  );
  const [gapsOnly, setGapsOnly] = useState(false);
  const [showFullTable, setShowFullTable] = useState(false);
  const [selectedCell, setSelectedCell] = useState<{
    positionId: string;
    weekday: number | null;
  } | null>(null);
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
  const selectedToggle = useRef<HTMLButtonElement>(null);
  const [subTab, setSubTab] = useState<"gaps" | "publications">("gaps");
  const summary = useMemo(
    () => (report.data ? summarize(report.data.days) : null),
    [report.data],
  );
  const heatmap = useMemo(() => {
    if (!summary) return [];
    const byPos = new Map<
      string,
      {
        name: string;
        weekdays: Map<number, { open: number; slots: number; gapDays: number }>;
      }
    >();
    for (const r of summary.rows) {
      let pos = byPos.get(r.positionId);
      if (!pos) {
        pos = { name: r.name, weekdays: new Map() };
        byPos.set(r.positionId, pos);
      }
      const prev = pos.weekdays.get(r.weekday) ?? {
        open: 0,
        slots: 0,
        gapDays: 0,
      };
      pos.weekdays.set(r.weekday, {
        open: prev.open + r.open,
        slots: prev.slots + r.slots,
        gapDays: prev.gapDays + r.gaps.length,
      });
    }
    return [...byPos.entries()]
      .map(([id, pos]) => ({ id, ...pos }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [summary]);
  // Publication rows read their saved dates once, on mount, so they wait for
  // the report that matches these schedules rather than show an older one.
  const waiting = report.loading || report.stale || !report.data;
  useAnnouncement(!report.error && waiting ? "Loading coverage…" : null);
  useAnnouncement(
    !report.error && !waiting && !summary
      ? "A shift has an invalid operational date."
      : null,
    "assertive",
  );
  if (report.error)
    return <LoadError message={report.error} onRetry={report.reload} />;
  if (waiting) return <p className="status-line">Loading coverage…</p>;
  if (!summary)
    return (
      <p className="notice notice-error">
        A shift has an invalid operational date.
      </p>
    );
  const repeated = summary.rows.filter((r) => r.gaps.length >= 2);
  // Round down so any open slot keeps the rate below 100%.
  const fillRate =
    summary.slots > 0
      ? Math.floor(((summary.slots - summary.open) * 100) / summary.slots)
      : 100;
  const baseRows = gapsOnly ? repeated : summary.rows;
  // Another window or set of rosters may not include the chosen position.
  const selected = selectedCell
    ? heatmap.find((p) => p.id === selectedCell.positionId)
    : undefined;
  const rows = selected
    ? baseRows.filter(
        (r) =>
          r.positionId === selected.id &&
          (selectedCell?.weekday === null ||
            r.weekday === selectedCell?.weekday),
      )
    : baseRows;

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
          message: "Saved coverage history CSV.",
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
        "Position",
        "Weekday",
        "Gap Dates Count",
        "Dates Checked",
        "Open Shifts",
        "Shifts Needed",
        "Edited",
        "Gap Dates",
      ],
      rows.map((r) => [
        r.name,
        weekdayNames[r.weekday],
        r.gaps.length,
        r.dates,
        r.open,
        r.slots,
        r.edited,
        [...r.gaps].sort().map(displayLocalDate).join("; "),
      ]),
    );
    const filename = `Coverage history ${start} to ${end}.csv`;
    if (downloadTextFallback(filename, csv, "text/csv;charset=utf-8")) {
      setCsvFeedback({ message: `Downloaded ${filename}`, failed: false });
      return;
    }
    const path = await chooseCsvDestination(filename);
    if (!path) return;
    await finishCsvExport(path, csv, null);
  }
  return (
    <>
      <div className="kpi-strip">
        <div className={`kpi-tile${fillRate === 100 ? " is-ok" : " is-warn"}`}>
          <span className="kpi-label">Fill rate</span>
          <span className="kpi-value">{fillRate}%</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Shifts needed</span>
          <span className="kpi-value">{summary.slots}</span>
        </div>
        <div className={`kpi-tile${summary.open > 0 ? " is-warn" : " is-ok"}`}>
          <span className="kpi-label">Open shifts</span>
          <span className="kpi-value">{summary.open}</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Changed by hand</span>
          <span className="kpi-value">{summary.edited}</span>
        </div>
        <div
          className={`kpi-tile${repeated.length > 0 ? " is-danger" : " is-ok"}`}
        >
          <span className="kpi-label">Repeated gaps</span>
          <span className="kpi-value">{repeated.length}</span>
        </div>
      </div>

      <div className="hist-subbar">
        <div
          className="segmented"
          role="group"
          aria-label="Coverage history sections"
        >
          <button
            type="button"
            aria-pressed={subTab === "gaps"}
            onClick={() => setSubTab("gaps")}
          >
            Coverage gaps ({summary.rows.length})
          </button>
          <button
            type="button"
            aria-pressed={subTab === "publications"}
            onClick={() => setSubTab("publications")}
          >
            Publication lead times ({plans.length})
          </button>
        </div>
        {subTab === "gaps" && (
          <div className="cluster" style={{ gap: 10 }}>
            <label className="choice-line">
              <input
                type="checkbox"
                checked={gapsOnly}
                onChange={(e) => setGapsOnly(e.target.checked)}
              />
              Repeated gaps only ({repeated.length})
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
            Replace it with this coverage history export?
          </p>
        </Confirmation>
      )}

      {/* Hidden, not unmounted, so open publication edits survive a tab switch. */}
      <Activity mode={subTab === "gaps" ? "visible" : "hidden"}>
        {heatmap.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div
              className="cluster"
              style={{ justifyContent: "space-between", marginBottom: 6 }}
            >
              <strong style={{ fontSize: 13 }}>
                Open shifts by position and weekday
              </strong>
              {selected && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={(event) => {
                    selectedToggle.current?.focus({
                      preventScroll: event.detail > 0,
                    });
                    setSelectedCell(null);
                  }}
                >
                  Showing {selected.name}
                  {selectedCell?.weekday !== null &&
                  selectedCell?.weekday !== undefined
                    ? ` · ${weekdayNames[selectedCell.weekday]}`
                    : ""}{" "}
                  · Clear ×
                </button>
              )}
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Position</th>
                    {shortWeekdays.map((d) => (
                      <th key={d} scope="col" className="num">
                        {d}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {heatmap.map(({ id, name: pos, weekdays: wk }) => (
                    <tr key={id}>
                      <td>
                        <button
                          ref={selected?.id === id ? selectedToggle : undefined}
                          type="button"
                          className="btn-link"
                          aria-pressed={
                            selectedCell?.positionId === id &&
                            selectedCell.weekday === null
                          }
                          onClick={() =>
                            setSelectedCell((cur) =>
                              cur?.positionId === id && cur.weekday === null
                                ? null
                                : { positionId: id, weekday: null },
                            )
                          }
                        >
                          <strong>{pos}</strong>
                        </button>
                      </td>
                      {shortWeekdays.map((_, wd) => {
                        const cell = wk.get(wd);
                        const isCellSelected =
                          selectedCell?.positionId === id &&
                          selectedCell.weekday === wd;
                        const tone = !cell
                          ? ""
                          : cell.gapDays >= 2
                            ? "tag-danger"
                            : cell.open > 0
                              ? "tag-warn"
                              : "tag-ok";
                        return (
                          <td key={wd} className="num">
                            {cell ? (
                              <button
                                type="button"
                                className={`tag ${tone} display hist-heat-btn${isCellSelected ? " is-selected" : ""}`}
                                aria-pressed={isCellSelected}
                                title={`${pos} on ${weekdayNames[wd]}: ${cell.open} of ${cell.slots} shifts open, on ${cell.gapDays} ${cell.gapDays === 1 ? "date" : "dates"}. Click to filter table.`}
                                onClick={() =>
                                  setSelectedCell((cur) =>
                                    cur?.positionId === id && cur.weekday === wd
                                      ? null
                                      : { positionId: id, weekday: wd },
                                  )
                                }
                              >
                                {cell.open > 0 ? `${cell.open} open` : "✓"}
                              </button>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {selected ? (
          <div
            className="panel-quiet hist-drilldown"
            role="region"
            aria-label="Selected gap breakdown"
          >
            <div
              className="cluster"
              style={{ justifyContent: "space-between", marginBottom: 8 }}
            >
              <strong>
                {selected.name}
                {selectedCell?.weekday !== null &&
                selectedCell?.weekday !== undefined
                  ? ` · ${weekdayNames[selectedCell.weekday]}`
                  : " · All weekdays"}
              </strong>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => {
                  selectedToggle.current?.focus();
                  setSelectedCell(null);
                }}
              >
                Close breakdown
              </button>
            </div>
            {rows.length > 0 ? (
              <ul className="ruled-list">
                {rows.map((r) => (
                  <li key={`${r.weekday}:${r.positionId}`}>
                    <div
                      className="cluster"
                      style={{ justifyContent: "space-between" }}
                    >
                      <span>
                        <strong>{weekdayNames[r.weekday]}</strong> · {r.open}{" "}
                        open of {r.slots} shifts ({r.edited} edited)
                      </span>
                      <span
                        className={`tag ${r.gaps.length >= 2 ? "tag-danger" : r.gaps.length > 0 ? "tag-warn" : "tag-ok"} display`}
                      >
                        {r.gaps.length} of {r.dates} gap{" "}
                        {r.gaps.length === 1 ? "date" : "dates"}
                      </span>
                    </div>
                    {r.gaps.length > 0 && (
                      <p className="fine-print" style={{ marginTop: 4 }}>
                        Gap dates:{" "}
                        {[...r.gaps]
                          .sort()
                          .map((d) => displayLocalDate(d))
                          .join(", ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="fine-print">
                No repeated gaps matched this selection.
              </p>
            )}
          </div>
        ) : (
          rows.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-expanded={showFullTable}
                onClick={() => setShowFullTable((v) => !v)}
              >
                {showFullTable
                  ? "Hide full breakdown table"
                  : `Show full breakdown table (${rows.length} rows)`}
              </button>
            </div>
          )
        )}
        {!selected && showFullTable && rows.length > 0 && (
          <div className="review-results">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Position</th>
                    <th scope="col">Weekday</th>
                    <th scope="col">Dates with gaps</th>
                    <th scope="col" className="num">
                      Open shifts
                    </th>
                    <th scope="col" className="num">
                      Shifts needed
                    </th>
                    <th scope="col" className="num">
                      Edited
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.weekday}:${r.positionId}`}>
                      <td>
                        <strong>{r.name}</strong>
                      </td>
                      <td>{weekdayNames[r.weekday]}</td>
                      <td>
                        {r.gaps.length ? (
                          <details className="fairness-dates">
                            <summary>
                              <span
                                className={`tag ${r.gaps.length >= 2 ? "tag-danger" : "tag-warn"} display`}
                              >
                                {r.gaps.length} of {r.dates}
                              </span>
                            </summary>
                            <div>
                              {[...r.gaps]
                                .sort()
                                .map((d) => displayLocalDate(d))
                                .join(", ")}
                            </div>
                          </details>
                        ) : (
                          <span className="tag tag-ok display">
                            0 of {r.dates}
                          </span>
                        )}
                      </td>
                      <td className="num display">{r.open}</td>
                      <td className="num display">{r.slots}</td>
                      <td className="num display">{r.edited}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {!rows.length && !selected && (
          <p className="summary-line">
            {gapsOnly
              ? "No position had open shifts on two or more occurrences of the same weekday."
              : "No shifts were needed in this window."}
          </p>
        )}
        <HowItWorks label="How coverage gaps are counted">
          <p>
            Scheduled figures only. Each shift counts once on its operational
            date. Edits include saved changes to staffing, notes or locks. Open
            and edited counts can overlap. Gaps show dates with open shifts out
            of dates requiring that position.
          </p>
        </HowItWorks>
      </Activity>
      <Activity mode={subTab === "publications" ? "visible" : "hidden"}>
        <section className="publication-history">
          <p className="fine-print">
            Record when staff received each final roster. Lead time uses the
            full roster&rsquo;s start date. Recording publication replaces the
            staff comparison. Reopening resets the date but keeps the
            comparison. Archived dates are read-only.
          </p>
          {plans.map((plan) => (
            <Publication
              key={plan.id + ":" + plan.revision}
              plan={plan}
              detail={details.get(plan.id)}
              initial={report.data?.publications[plan.id] ?? null}
              today={today}
              onDirty={(dirty) => onDirty(plan.id, dirty)}
              onBusy={onBusy}
            />
          ))}
        </section>
      </Activity>
    </>
  );
}
