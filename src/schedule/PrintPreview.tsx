import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { shortWeekdays, weekdayOffset } from "../lib/calendar";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { formatLocalTimestamp } from "../lib/fileDetails";
import { formatHours } from "../lib/duration";
import {
  cellText,
  compactHeaders,
  exportHeaders,
  type ExportRow,
  type ExportSnapshot,
  type PrintLayoutMode,
} from "../lib/exports";
import { clockAt } from "../lib/handoffWeeks";
import type { Weekday } from "../lib/ipc";
import { paidOnce } from "../lib/schedulingPolicy";

function column(row: ExportRow, name: (typeof exportHeaders)[number]) {
  return cellText(row.cells[exportHeaders.indexOf(name)]);
}

interface WallShift {
  key: string;
  isOpen: boolean;
  position: string;
  time: string;
}

interface WallRow {
  id: string | null;
  name: string;
  totalMinutes: number;
  byDate: Map<string, WallShift[]>;
}

export type WallPaper = "Letter" | "A4";
export type WallSize = "standard" | "large" | "fit";

export interface WallPreviewMeta {
  readonly pages: number;
  readonly cramped: number;
  readonly spill: number;
  readonly sparse: boolean;
  readonly weekCount: number;
}

/** Counts the pages of a week too tall for one. In print, WebView2 repeats the
 * table's heading and totals on every page, so `perPage` is the height left for
 * staff rows. It moves a row that doesn't fit to the next page and only splits
 * one that is taller than a page. */
function splitWeekPages(
  rows: number[],
  aboveTable: number,
  belowTable: number,
  perPage: number,
) {
  let pages = 1;
  let used = aboveTable;
  for (const row of rows) {
    if (used > 0 && used + row > perPage) {
      pages++;
      used = 0;
    }
    used += row;
    if (used > perPage) {
      const filled = Math.ceil(used / perPage) - 1;
      pages += filled;
      used -= filled * perPage;
    }
  }
  return used + belowTable > perPage ? pages + 1 : pages;
}

function WallGridPreview({
  snapshot,
  weekStart,
  paper,
  size,
  previewZoom = 1,
  onMetaChange,
}: {
  snapshot: ExportSnapshot;
  weekStart: Weekday;
  paper: WallPaper;
  size: WallSize;
  previewZoom?: number | undefined;
  onMetaChange?: ((meta: WallPreviewMeta) => void) | undefined;
}) {
  const root = useRef<HTMLElement>(null);
  const metaCallback = useRef(onMetaChange);
  useLayoutEffect(() => {
    metaCallback.current = onMetaChange;
  });
  const { weeks, sparse } = useMemo(() => {
    const start = parseLocalDate(snapshot.start_date);
    const end = parseLocalDate(snapshot.end_date);
    if (!start.ok || !end.ok) return { weeks: [], sparse: false };
    const back = weekdayOffset(start.value, weekStart);
    const span = localDateOrdinal(end.value) - localDateOrdinal(start.value);
    const result = [];
    const weekByDate = new Map<string, Map<string | null, WallRow>>();
    for (let offset = -back; offset <= span; offset += 7) {
      const days = [];
      const staff = new Map<string | null, WallRow>();
      for (let d = 0; d < 7; d++) {
        const cur = addLocalDays(start.value, offset + d);
        if (!cur.ok) continue;
        const date = formatLocalDate(cur.value);
        const inRange = offset + d >= 0 && offset + d <= span;
        const weekday = localWeekday(cur.value);
        days.push({
          date,
          weekday,
          inRange,
          weekendClass:
            weekday === 0 || weekday === 6 ? "is-weekend" : undefined,
        });
        if (inRange) weekByDate.set(date, staff);
      }
      const covered = days.filter((d) => d.inRange);
      result.push({ index: result.length, days, staff, covered });
    }

    // Use the same historical facts as the full log. The compact table
    // combines multiple fields and formats paid minutes as H:MM.
    const names = new Map<string | null, Set<string>>();
    const paidRows: {
      person: WallRow;
      shift: {
        assigned_employee_id: string | null;
        actual_start_datetime: string;
        actual_end_datetime: string;
        shift_paid_minutes_snapshot: number;
      };
    }[] = [];
    for (const row of snapshot.rows) {
      const date = column(row, "Schedule date");
      const staff = weekByDate.get(date);
      if (!staff) continue;
      const isOpen = column(row, "State") === "Open";
      // Group by identity even when a display name changes mid-roster.
      const id = isOpen ? null : String(row.print_group ?? row.detail_key);
      const name = isOpen ? "Open shifts" : column(row, "Employee");
      const captured = names.get(id);
      if (captured) captured.add(name);
      else names.set(id, new Set([name]));
      const person = staff.get(id) ?? {
        id,
        name,
        totalMinutes: 0,
        byDate: new Map<string, WallShift[]>(),
      };
      const from = column(row, "Actual start");
      const to = column(row, "Actual end");
      const startsTomorrow = from.slice(0, 10) > date;
      const items = person.byDate.get(date) ?? [];
      items.push({
        key: row.detail_key,
        isOpen,
        position: column(row, "Position"),
        time: `${startsTomorrow ? "+1d " : ""}${clockAt(from)}–${clockAt(to)}`,
      });
      person.byDate.set(date, items);
      paidRows.push({
        person,
        shift: {
          assigned_employee_id: id,
          actual_start_datetime: from,
          actual_end_datetime: to,
          shift_paid_minutes_snapshot: Number(column(row, "Paid minutes")),
        },
      });
      staff.set(id, person);
    }
    // Time a person's shifts share, as in a double shift, is paid once.
    const paid = paidOnce(paidRows.map((r) => r.shift));
    for (const { person, shift } of paidRows)
      person.totalMinutes += paid(shift);
    // Reassigning a shift after a rename can leave more than one captured
    // display name for the same person. Keep the label stable across weeks.
    const ordered = Array.from(
      names,
      ([id, captured]) => [id, [...captured].join(" / ")] as const,
    ).sort(([a, x], [b, y]) =>
      a === null ? -1 : b === null ? 1 : x.localeCompare(y),
    );
    const labels = new Map(ordered);
    for (const { staff } of result) {
      for (const person of staff.values()) person.name = labels.get(person.id)!;
    }
    // Avoid multiplying a sparse roster into hundreds of thousands of
    // empty rows. In this case keep the same relative name order each week.
    const sparse = ordered.length * result.length > 10_000;
    const order = new Map(ordered.map(([id], i) => [id, i]));
    return {
      sparse,
      weeks: result.map(({ index, days, staff, covered }) => ({
        index,
        days,
        covered,
        rows: sparse
          ? [...staff.values()].sort(
              (a, b) => order.get(a.id)! - order.get(b.id)!,
            )
          : ordered.map(
              ([id, name]) =>
                staff.get(id) ?? {
                  id,
                  name,
                  totalMinutes: 0,
                  byDate: new Map<string, WallShift[]>(),
                },
            ),
      })),
    };
  }, [snapshot, weekStart]);

  useLayoutEffect(() => {
    const container = root.current;
    if (!container) return;
    let canceled = false;
    function measure() {
      if (canceled || !container) return;
      // CSS absolute units use 96px/in. The named print pages have half-inch
      // margins. Measure natural layout first, then write all scales together.
      const availableHeight = (paper === "A4" ? 210 / 25.4 - 1 : 7.5) * 96 - 6;
      const sheets = [
        ...container.querySelectorAll<HTMLElement>(".wall-grid-week"),
      ];
      for (const sheet of sheets) sheet.style.zoom = "1";
      const zoom = Math.max(0.25, previewZoom);
      // WebView2 rounds thin table and shift borders differently on paper
      // and on scaled displays. Leave room per row for the accumulated
      // difference so the legend doesn't spill onto a page of its own.
      const rowAllowance = size === "fit" ? 2 : 0;
      const rowHeight = (row: Element) =>
        row.getBoundingClientRect().height / zoom + rowAllowance;
      const cramped = new Set<string>();
      let pages = 0,
        spill = 0;
      const scales = sheets.map((sheet) => {
        // Measure the contents: the sheet's padding and border are screen-only.
        const top = sheet.firstElementChild!.getBoundingClientRect().top;
        const bottom = sheet.lastElementChild!.getBoundingClientRect().bottom;
        const height =
          (bottom - top) / zoom +
          rowAllowance * sheet.querySelectorAll("tr").length;
        const scale =
          size === "fit"
            ? Math.min(1, Math.max(0.75, availableHeight / height))
            : 1;
        for (const name of sheet.querySelectorAll<HTMLElement>(
          ".wall-person",
        )) {
          if (name.getClientRects().length > 1) cramped.add(name.innerText);
        }
        if (height * scale > availableHeight + 0.5) {
          const { tHead, tFoot } = sheet.querySelector("table")!;
          spill++;
          pages += splitWeekPages(
            [...sheet.querySelectorAll("tbody tr")].map(rowHeight),
            (tHead!.getBoundingClientRect().top - top) / zoom,
            (bottom - tFoot!.getBoundingClientRect().bottom) / zoom,
            availableHeight / scale - rowHeight(tHead!) - rowHeight(tFoot!),
          );
        } else pages++;
        return scale;
      });
      sheets.forEach((sheet, i) => {
        sheet.style.zoom = String(scales[i]);
      });
      metaCallback.current?.({
        pages,
        cramped: cramped.size,
        spill,
        sparse,
        weekCount: weeks.length,
      });
    }
    void document.fonts.ready.then(measure);
    return () => {
      canceled = true;
    };
  }, [paper, size, weeks, sparse, previewZoom]);

  // Page estimates and font size changes only affect the controls and CSS.
  // Reuse the rendered cells when the roster and page legend are unchanged.
  const sheets = useMemo(() => {
    const prepared = formatLocalTimestamp(snapshot.exported_at_utc);
    return weeks.map((week) => (
      <section
        key={week.index}
        data-wall-week={week.index}
        className="wall-grid-week"
      >
        <header className="schedule-print-header">
          <h2>
            {snapshot.schedule_name} ·{" "}
            {snapshot.status === "final" ? "Final" : "Draft"}
            {snapshot.archived_at ? " (Archived)" : ""}
          </h2>
          <p>
            Week {week.index + 1}
            {week.covered.length < 7 ? " (partial)" : ""} ·{" "}
            {week.covered[0]?.date
              ? displayLocalDate(week.covered[0].date)
              : ""}{" "}
            –{" "}
            {week.covered.at(-1)?.date
              ? displayLocalDate(week.covered.at(-1)!.date)
              : ""}{" "}
            · Prepared {prepared}
          </p>
        </header>
        <table className="wall-grid-table">
          <colgroup>
            <col className="wall-staff-col" />
            {week.days.map((d) => (
              <col key={d.date} />
            ))}
            <col className="wall-hours-col" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Staff</th>
              {week.days.map((d) => (
                <th key={d.date} scope="col" className={d.weekendClass}>
                  {/* Month and day only, to keep seven day columns narrow. */}
                  {shortWeekdays[d.weekday]} {d.date.slice(5)}
                  {!d.inRange && <div>Outside roster</div>}
                </th>
              ))}
              <th scope="col">Hrs</th>
            </tr>
          </thead>
          <tbody>
            {week.rows.map((r) => (
              <tr key={r.id ?? "open"}>
                <th scope="row">
                  <span className={r.id === null ? undefined : "wall-person"}>
                    {r.name}
                  </span>
                </th>
                {week.days.map((d) => {
                  if (!d.inRange) return <td key={d.date}>—</td>;
                  const items = r.byDate.get(d.date) ?? [];
                  return (
                    <td key={d.date} className={d.weekendClass}>
                      {items.length > 0 && (
                        <div className="wall-grid-cell">
                          {items.map((item) => (
                            <div
                              key={item.key}
                              className={`wall-grid-shift${item.isOpen ? " is-open" : ""}`}
                            >
                              <span className="wall-grid-shift-pos">
                                {item.position}
                              </span>
                              <span className="wall-grid-shift-time">
                                {item.time}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                  );
                })}
                <td>
                  {r.totalMinutes > 0 ? formatHours(r.totalMinutes) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="wall-grid-totals">
              <th scope="row">Shifts filled</th>
              {week.days.map((d) => {
                if (!d.inRange) return <td key={d.date}>—</td>;
                let filled = 0;
                let open = 0;
                for (const r of week.rows) {
                  for (const item of r.byDate.get(d.date) ?? []) {
                    if (item.isOpen) open++;
                    else filled++;
                  }
                }
                return (
                  <td key={d.date} className={d.weekendClass}>
                    <strong
                      className={open > 0 ? "wall-grid-totals-open" : undefined}
                    >
                      {filled}/{filled + open}
                    </strong>
                  </td>
                );
              })}
              <td>
                <strong>
                  {formatHours(
                    week.rows.reduce(
                      (sum, r) => sum + (r.id === null ? 0 : r.totalMinutes),
                      0,
                    ),
                  )}
                </strong>
              </td>
            </tr>
          </tfoot>
        </table>
        <div className="wall-grid-legend">
          <span>+1d Starts the following day</span>
          <span>Dashed box · Open shift</span>
          <span>Landscape {paper}</span>
        </div>
      </section>
    ));
  }, [weeks, snapshot, paper]);

  return (
    <article
      ref={root}
      className={`schedule-print-preview wall-preview wall-paper-${paper} wall-size-${size}`}
      aria-label="Weekly grid print preview"
    >
      {weeks.length === 0 ? <p>No shifts in this schedule.</p> : sheets}
    </article>
  );
}

export function PrintPreview({
  snapshot,
  weekStart,
  mode,
  paper = "Letter",
  size = "standard",
  previewZoom = 1,
  onWallMetaChange,
}: {
  snapshot: ExportSnapshot;
  mode: PrintLayoutMode;
  weekStart: Weekday;
  paper?: WallPaper | undefined;
  size?: WallSize | undefined;
  previewZoom?: number | undefined;
  onWallMetaChange?: ((meta: WallPreviewMeta) => void) | undefined;
}) {
  if (mode === "wall_grid")
    return (
      <WallGridPreview
        snapshot={snapshot}
        weekStart={weekStart}
        paper={paper}
        size={size}
        previewZoom={previewZoom}
        onMetaChange={onWallMetaChange}
      />
    );
  return (
    <ShiftListPreview snapshot={snapshot} includeDetails={mode === "details"} />
  );
}

/** The summary table or full log. Memoized because zooming and resizing
 * re-render the preview, and a full log can hold over a million elements. */
const ShiftListPreview = memo(function ShiftListPreview({
  snapshot,
  includeDetails,
}: {
  snapshot: ExportSnapshot;
  includeDetails: boolean;
}) {
  return (
    <article
      className="schedule-print-preview"
      aria-label="Read-only print preview"
    >
      <header className="schedule-print-header">
        <h2>{snapshot.schedule_name}</h2>
        <p>
          {displayLocalDate(snapshot.start_date)} to{" "}
          {displayLocalDate(snapshot.end_date)} ·{" "}
          {snapshot.status === "final" ? "Final" : "Draft"}
          {snapshot.archived_at ? " (Archived)" : ""}
        </p>
        <p>Prepared {formatLocalTimestamp(snapshot.exported_at_utc)}</p>
      </header>
      {!snapshot.rows.length && <p>No shifts in this schedule.</p>}
      <div
        className="print-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable print preview table"
      >
        <table className="schedule-print-table">
          <thead>
            <tr>
              {compactHeaders.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {snapshot.rows.map((row) => (
              <tr key={row.detail_key}>
                {row.compact.map((cell, i) => (
                  <td key={i}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {includeDetails && (
        <section className="schedule-print-details">
          <h2>Assignment details</h2>
          <h3>Schedule notes</h3>
          <p className="literal-text">
            {snapshot.schedule_notes || "No schedule notes."}
          </p>
          {snapshot.rows.map((row, index) => (
            <section key={row.detail_key} className="print-assignment-detail">
              <h3>
                Shift {index + 1}: {column(row, "Schedule date")} /{" "}
                {column(row, "Position")} / {column(row, "Shift")}
              </h3>
              <dl>
                {row.cells.map((cell, i) => (
                  <div
                    key={i}
                    className={
                      exportHeaders[i]?.toLowerCase().includes("note")
                        ? "is-notes"
                        : undefined
                    }
                  >
                    <dt>{exportHeaders[i]}</dt>
                    <dd>{cellText(cell)}</dd>
                  </div>
                ))}
                {row.details.map((field, i) => (
                  <div
                    key={`detail-${i}`}
                    className={
                      field.label.toLowerCase().includes("note")
                        ? "is-notes"
                        : undefined
                    }
                  >
                    <dt>{field.label}</dt>
                    <dd>{field.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </section>
      )}
    </article>
  );
});
