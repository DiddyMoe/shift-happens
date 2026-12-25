import { useMemo, useRef, useState, type ReactNode } from "react";
import { DirtyBar } from "../components/DirtyBar";
import {
  Confirmation,
  HowItWorks,
  LoadError,
  SaveStatusPill,
} from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import type { Position } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import { shiftTimeOfDay } from "./weeklyNeeds";
import { CellShiftsDialog } from "./CellShiftsDialog";
import { CopyDayDialog } from "./CopyDayDialog";
import { ProfileList } from "./DayProfiles";
import { NeedsGrid, type DayTotals } from "./NeedsGrid";
import { SupplyBar } from "./SupplyBar";
import type { WeeklyNeeds as Needs } from "./useWeeklyNeeds";
import {
  cellKey,
  cellName,
  cellOf,
  cellTotal,
  dayList,
  mixOf,
  peopleAtWork,
  positionCode,
  saveSteps,
  shiftClock,
  usualLine,
  withTotal,
  type Cell,
  type NeedLine,
} from "./weeklyNeeds";

const plural = (count: number, one: string) =>
  `${count} ${count === 1 ? one : `${one}s`}`;

/** A normal week: how many people each position needs on each day. */
export function WeeklyNeeds({
  needs,
  positions,
  shifts,
  workweekStart = "sunday",
  version,
  refreshSources,
  start,
  actions,
  children,
}: {
  needs: Needs;
  /** Null until read. */
  positions: readonly Position[] | null;
  shifts: readonly ShiftTemplate[] | null;
  workweekStart?: Weekday;
  version: number;
  refreshSources: () => void;
  /** Goes before the heading. */
  start: ReactNode;
  /** Goes before Save. */
  actions: ReactNode;
  /** Page messages, shown above the week. */
  children: ReactNode;
}) {
  const grid = useRef<HTMLTableElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const [active, setActive] = useState<Cell | null>(null);
  const [picking, setPicking] = useState<{
    cell: Cell;
    startCount: number;
    typedAt?: number | undefined;
  } | null>(null);
  const [copying, setCopying] = useState(false);
  const [removals, setRemovals] = useState<readonly string[] | null>(null);
  const [outcome, setOutcome] = useState<{
    saved: number;
    failures: readonly { name: string; message: string }[];
  } | null>(null);
  const [blocked, setBlocked] = useState("");
  const [curveDay, setCurveDay] = useState<Weekday | "avg" | "active">(
    "active",
  );
  const effectiveCurveDay: Weekday | "avg" =
    curveDay === "active" ? (active?.day ?? "avg") : curveDay;
  const { week, changed, saving, current: needsCurrent } = needs;
  const count = changed.size;
  const canSave = count > 0 && needs.ready && !saving && !!positions;
  const byId = new Map(positions?.map((p) => [p.id, p]));
  const shiftsById = useMemo(
    () => new Map(shifts?.map((s) => [s.id, s])),
    [shifts],
  );

  const orderedWeekdays = useMemo(() => {
    const startIdx = sundayFirst.indexOf(workweekStart);
    return [...sundayFirst.slice(startIdx), ...sundayFirst.slice(0, startIdx)];
  }, [workweekStart]);

  const cells = useMemo(
    () =>
      [...needsCurrent].map(([key, lines]) => ({
        ...cellOf(key),
        lines,
      })),
    [needsCurrent],
  );
  const days = orderedWeekdays.map((day): DayTotals => {
    const plan = week?.[day];
    const lines = cells.filter((cell) => cell.day === day);
    return {
      day,
      missing: !plan ? "No plan" : plan.error ? "Not loaded" : "",
      plan: needs.planName(day),
      shifts: lines.reduce((sum, cell) => sum + cellTotal(cell.lines), 0),
      minutes: lines
        .flatMap((cell) => cell.lines)
        .reduce(
          (sum, line) =>
            sum +
            line.count * (shiftsById.get(line.shiftId)?.paid_minutes ?? 0),
          0,
        ),
    };
  });
  // Unified 0700–0700 hospital-day stacked staffing curve (Day / Evening / Night).
  const stackedCurve = useMemo(() => {
    const buckets = Array.from({ length: 24 }, (_, slot) => ({
      hour: (7 + slot) % 24,
      day: 0,
      evening: 0,
      night: 0,
    }));
    const targetDays =
      effectiveCurveDay === "avg"
        ? orderedWeekdays.filter((d) => week?.[d] && !week[d].error)
        : [effectiveCurveDay];
    const denom = Math.max(1, targetDays.length);
    for (const d of targetDays) {
      const dayCells = cells.filter((c) => c.day === d);
      for (const cell of dayCells) {
        for (const line of cell.lines) {
          if (line.count <= 0) continue;
          const tpl = shiftsById.get(line.shiftId);
          if (!tpl) continue;
          const s = parseLocalTime(tpl.start_time);
          const e = parseLocalTime(tpl.end_time);
          if (!s.ok || !e.ok) continue;
          const startMin = localTimeMinutes(s.value);
          const endMin = localTimeMinutes(e.value);
          const len = (endMin - startMin + 1440) % 1440 || 1440;
          const tod = shiftTimeOfDay(tpl) ?? "day";
          for (let slot = 0; slot < 24; slot++) {
            const hStart = ((7 + slot) % 24) * 60;
            const hEnd = hStart + 60;
            const overlaps = [0, -1440].some(
              (off) => startMin + off < hEnd && startMin + off + len > hStart,
            );
            if (overlaps) buckets[slot]![tod] += line.count;
          }
        }
      }
    }
    const avgBuckets = buckets.map((b) => ({
      hour: b.hour,
      day: b.day / denom,
      evening: b.evening / denom,
      night: b.night / denom,
      total: (b.day + b.evening + b.night) / denom,
    }));
    const peak = Math.max(1, ...avgBuckets.map((b) => b.total));
    const min = Math.min(...avgBuckets.map((b) => b.total));
    return { buckets: avgBuckets, peak, min };
  }, [cells, effectiveCurveDay, orderedWeekdays, shiftsById, week]);
  const failed = days.filter((day) => day.missing === "Not loaded");
  const unplanned = days.filter((day) => day.missing === "No plan");
  const open = days.filter((day) => !day.missing).map(({ day }) => day);
  const complete = !!week && !failed.length;
  const rows = (positions ?? [])
    .filter((p) => isActive(p) || cells.some((c) => c.positionId === p.id))
    .sort((a, b) => a.sort_order - b.sort_order);
  const work = complete ? peopleAtWork(cells, shiftsById) : null;

  const focusCell = (key?: string) =>
    grid.current?.querySelector<HTMLElement>(
      key ? `[data-cell="${CSS.escape(key)}"]` : '[data-cell][tabindex="0"]',
    ) ?? heading.current;
  function change(next: ReadonlyMap<string, readonly NeedLine[]>) {
    setOutcome(null);
    setBlocked("");
    needs.edit(next);
  }
  function setNumber(
    cell: Cell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) {
    const key = cellKey(cell);
    const lines = withTotal(
      mixOf(from, needs.saved.get(key) ?? []),
      total,
      usualLine(cell, needs.saved, needs.current, shiftsById),
    );
    if (!lines) return setPicking({ cell, startCount: total, typedAt });
    change(new Map([[key, lines]]));
    announce(String(total));
  }
  function copyDay(from: Weekday, to: readonly Weekday[]) {
    change(
      new Map(
        to.flatMap((day) =>
          rows.map((position) => [
            cellKey({ day, positionId: position.id }),
            needs.linesAt(from, position.id),
          ]),
        ),
      ),
    );
    setCopying(false);
    announce(`${weekdayLabels[from]} copied to ${dayList(to)}. Not saved yet.`);
  }
  function fillRow(
    positionId: string,
    fromDay: Weekday,
    targetDays: readonly Weekday[],
  ) {
    if (saving || targetDays.length === 0) return;
    const sourceLines = needs.linesAt(fromDay, positionId);
    change(
      new Map(
        targetDays.map((day) => [cellKey({ day, positionId }), sourceLines]),
      ),
    );
    announce(
      `Filled ${positionCode(byId.get(positionId))} across ${dayList(targetDays)}. Not saved yet.`,
    );
  }

  function askToSave() {
    if (!canSave || !week) return;
    const bare = days.find(
      ({ day, shifts: left }) => !left && !!week[day]?.items.length,
    );
    if (bare) {
      const message = `${weekdayLabels[bare.day]} needs at least one shift. Give it one, then save.`;
      setBlocked(message);
      announce(message, "assertive");
      const emptied = [...changed.keys()].find(
        (key) => cellOf(key).day === bare.day,
      );
      focusCell(emptied)?.focus();
      return;
    }
    // One line for each shift a position loses, with its days.
    const lost = new Map<string, Weekday[]>();
    for (const step of saveSteps(week, changed, byId)) {
      if (step.kind !== "archive") continue;
      const { day, positionId } = cellOf(step.key);
      const name = `${positionCode(byId.get(positionId))} ${shiftClock(shiftsById.get(step.row.shift_template_id))}`;
      lost.set(name, [...(lost.get(name) ?? []), day]);
    }
    if (lost.size)
      setRemovals([...lost].map(([name, on]) => `${name}: ${dayList(on)}`));
    else void save();
  }
  async function save() {
    setRemovals(null);
    setBlocked("");
    setOutcome(null);
    const { saved, failures } = await needs.save(byId);
    setOutcome({
      saved,
      failures: failures.map(({ key, message }) => ({
        name: cellName(key, byId),
        message,
      })),
    });
    if (failures.length)
      announce(
        `${plural(failures.length, "change")} not saved. ${saved ? `${plural(saved, "change")} saved.` : ""}`,
        "assertive",
      );
    else announce(`Saved ${plural(saved, "change")}.`);
    refreshSources();
  }

  const overtaken = needs.overtaken;
  useAnnouncement(
    overtaken.length && !saving
      ? `${plural(overtaken.length, "number")} you changed also changed somewhere else.`
      : null,
  );
  const activeLines = active && needs.linesAt(active.day, active.positionId);

  return (
    <>
      <header className="view-head wn-head">
        {start}
        <div>
          <h1 id="page-title" ref={heading} tabIndex={-1}>
            Weekly needs
          </h1>
          <p>A normal week. Holidays have their own.</p>
        </div>
        <div className="push cluster">
          {actions}
          <SaveStatusPill
            dirty={count > 0}
            feedback={
              outcome && !outcome.failures.length
                ? {
                    message: `Saved ${plural(outcome.saved, "change")}.`,
                    stale: false,
                    failed: false,
                  }
                : null
            }
          />
        </div>
      </header>
      <DirtyBar
        dirty={count > 0}
        busy={saving}
        saveLabel={`Save ${plural(count, "change")}`}
        saveDisabled={!canSave}
        onSave={askToSave}
        onDiscard={() => {
          setOutcome(null);
          setBlocked("");
          needs.putBack();
          announce("Every number is as it was last saved.");
        }}
      />
      {children}
      {needs.error && (
        <LoadError message={needs.error} onRetry={needs.reload} />
      )}
      {week && positions && shifts && (
        <>
          <SupplyBar
            minutes={days.reduce((sum, day) => sum + day.minutes, 0)}
            shifts={days.reduce((sum, day) => sum + day.shifts, 0)}
            complete={complete}
            version={version}
          />
          {complete && rows.length > 0 && (
            <section
              className="wn-curve-card"
              aria-label="24-hour stacked staffing curve (0700 to 0700)"
            >
              <div className="wn-curve-head">
                <div className="cluster" style={{ gap: 8 }}>
                  <strong>
                    24-hour staffing curve (0700–0700) ·{" "}
                    {effectiveCurveDay === "avg"
                      ? "Week avg"
                      : weekdayLabels[effectiveCurveDay]}
                  </strong>
                  <span className="fine-print">
                    <b className="display">
                      {Math.round(stackedCurve.min * 10) / 10}
                    </b>{" "}
                    to{" "}
                    <b className="display">
                      {Math.round(stackedCurve.peak * 10) / 10}
                    </b>{" "}
                    on duty
                  </span>
                </div>
                <div
                  className="pill-row"
                  role="group"
                  aria-label="Select day for 24-hour curve"
                >
                  <button
                    type="button"
                    className="pill"
                    aria-pressed={effectiveCurveDay === "avg"}
                    onClick={() => setCurveDay("avg")}
                  >
                    Avg
                  </button>
                  {orderedWeekdays.map((d) => (
                    <button
                      key={d}
                      type="button"
                      className="pill"
                      aria-pressed={effectiveCurveDay === d}
                      onClick={() => setCurveDay(d)}
                    >
                      {shortWeekdays[sundayFirst.indexOf(d)]}
                    </button>
                  ))}
                </div>
              </div>
              <div className="wn-curve-plot">
                <svg
                  viewBox="0 0 240 62"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label="Hourly stacked required headcount from 0700 to 0700 by Day, Evening, and Night shifts"
                >
                  {stackedCurve.buckets.map((b, slot) => {
                    const x = slot * 10 + 1;
                    const scale = 54 / stackedCurve.peak;
                    const hNight = b.night * scale;
                    const hEve = b.evening * scale;
                    const hDay = b.day * scale;
                    const yNight = 58 - hNight;
                    const yEve = yNight - hEve;
                    const yDay = yEve - hDay;
                    return (
                      <g key={slot}>
                        <title>{`${String(b.hour).padStart(2, "0")}00: ${Math.round(b.total * 10) / 10} needed (Day ${Math.round(b.day * 10) / 10}, Eve ${Math.round(b.evening * 10) / 10}, Night ${Math.round(b.night * 10) / 10})`}</title>
                        {hNight > 0 && (
                          <rect
                            x={x}
                            y={yNight}
                            width={8}
                            height={hNight}
                            className="is-night"
                          />
                        )}
                        {hEve > 0 && (
                          <rect
                            x={x}
                            y={yEve}
                            width={8}
                            height={hEve}
                            className="is-evening"
                          />
                        )}
                        {hDay > 0 && (
                          <rect
                            x={x}
                            y={yDay}
                            width={8}
                            height={hDay}
                            className="is-day"
                          />
                        )}
                      </g>
                    );
                  })}
                </svg>
                <div className="wn-curve-axis" aria-hidden="true">
                  <span>0700</span>
                  <span>1300</span>
                  <span>1900</span>
                  <span>0100</span>
                  <span>0700</span>
                </div>
              </div>
            </section>
          )}
          {failed.length > 0 && (
            <LoadError
              message={`${dayList(failed.map(({ day }) => day))} couldn't be loaded, so nothing can be saved yet. ${week[failed[0]!.day]?.error ?? ""}`}
              onRetry={needs.reload}
            />
          )}
          {unplanned.length > 0 && (
            <p className="notice notice-warn">
              {dayList(unplanned.map(({ day }) => day))}{" "}
              {unplanned.length === 1 ? "has" : "have"} no default coverage
              plan, so new schedules ask for nobody then. Pick one under More,
              Coverage plans and holidays.
            </p>
          )}
          {blocked && <p className="notice notice-error">{blocked}</p>}
          {!!outcome?.failures.length && (
            <div className="notice notice-error wn-failures">
              <p>
                {plural(outcome.failures.length, "change")} not saved
                {outcome.saved > 0 &&
                  `, ${plural(outcome.saved, "other")} saved`}
                . {outcome.failures.length === 1 ? "It is" : "They are"} still
                outlined below, so you can try again.
              </p>
              <ul>
                {outcome.failures.map(({ name, message }) => (
                  <li key={name}>
                    <strong>{name}:</strong> {message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {overtaken.length > 0 && !saving && (
            <div className="notice notice-warn">
              <p>
                Changed somewhere else too:{" "}
                {overtaken
                  .map(
                    (key) =>
                      `${cellName(key, byId)} (now ${cellTotal(needs.saved.get(key) ?? [])})`,
                  )
                  .join(", ")}
                . Saving puts your number there.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  change(
                    new Map(
                      overtaken.map((key) => [key, needs.saved.get(key) ?? []]),
                    ),
                  );
                  focusAfterRender(() => focusCell());
                }}
              >
                Use the newer {overtaken.length === 1 ? "number" : "numbers"}
              </button>
            </div>
          )}
          {rows.length ? (
            <>
              <div className="wn-tools">
                {active && activeLines ? (
                  <>
                    <p className="wn-tools-cell">
                      <b>{cellName(cellKey(active), byId)}</b>{" "}
                      {activeLines.length
                        ? activeLines
                            .map(
                              (line) =>
                                `${activeLines.length > 1 ? `${line.count} on ` : ""}${shiftClock(shiftsById.get(line.shiftId))}`,
                            )
                            .join(", ")
                        : "nobody needed"}
                    </p>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-disabled={saving || !open.includes(active.day)}
                      onClick={() => {
                        if (!saving && open.includes(active.day))
                          setPicking({ cell: active, startCount: 1 });
                      }}
                    >
                      Choose shifts…
                    </button>
                  </>
                ) : (
                  <p>
                    Click a number to step, type a digit, or drag the corner
                    handle across weekdays to fill.
                  </p>
                )}
                <div className="push cluster">
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-disabled={open.length < 2 || saving}
                    onClick={() => {
                      if (open.length > 1 && !saving) setCopying(true);
                    }}
                  >
                    Copy a day…
                  </button>
                </div>
              </div>
              <NeedsGrid
                gridRef={grid}
                positions={rows}
                days={days}
                linesAt={needs.linesAt}
                savedTotal={(cell) => {
                  const key = cellKey(cell);
                  return changed.has(key)
                    ? cellTotal(needs.saved.get(key) ?? [])
                    : null;
                }}
                shifts={shiftsById}
                active={active}
                onActive={(cell) => {
                  setActive(cell);
                  setCurveDay("active");
                }}
                onNumber={setNumber}
                onFillRow={fillRow}
                onOpen={(cell) => {
                  if (!saving) setPicking({ cell, startCount: 1 });
                }}
                locked={saving}
              />
              {work && (
                <HowItWorks label="Through the day in words">
                  <ProfileList
                    week={work}
                    orderedDays={orderedWeekdays}
                    isShown={() => true}
                  />
                </HowItWorks>
              )}
            </>
          ) : (
            <div className="empty">
              <p>
                No positions yet. Add the first one in the Positions tab above.
              </p>
            </div>
          )}
        </>
      )}
      {picking && (
        <CellShiftsDialog
          title={cellName(cellKey(picking.cell), byId)}
          lines={needs.linesAt(picking.cell.day, picking.cell.positionId)}
          startCount={picking.startCount}
          typedAt={picking.typedAt}
          shifts={shifts ?? []}
          onUse={(lines) => {
            change(new Map([[cellKey(picking.cell), lines]]));
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {copying && (
        <CopyDayDialog
          start={
            active && open.includes(active.day)
              ? active.day
              : open.includes("monday")
                ? "monday"
                : open[0]!
          }
          days={open}
          onCopy={copyDay}
          onClose={() => setCopying(false)}
        />
      )}
      {removals && (
        <Confirmation
          title="Take these shifts out of the week?"
          confirmLabel="Save"
          busy={false}
          onConfirm={() => void save()}
          onCancel={() => setRemovals(null)}
        >
          <ul className="wn-removals">
            {removals.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>
            Schedules already made stay as they are. If you changed one of these
            shifts for a single date, check that date again.
          </p>
        </Confirmation>
      )}
    </>
  );
}
