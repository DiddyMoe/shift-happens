import { useEffect, useRef, useState, type ReactNode } from "react";
import { Confirmation, HowItWorks, LoadError } from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import { sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import type { Position } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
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
  const saveButton = useRef<HTMLButtonElement>(null);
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
  const { week, changed, saving } = needs;
  const count = changed.size;
  const canSave = count > 0 && needs.ready && !saving && !!positions;
  const byId = new Map(positions?.map((p) => [p.id, p]));
  const shiftsById = new Map(shifts?.map((s) => [s.id, s]));

  const cells = [...needs.current].map(([key, lines]) => ({
    ...cellOf(key),
    lines,
  }));
  const days = sundayFirst.map((day): DayTotals => {
    const plan = week?.[day];
    const lines = cells.filter((cell) => cell.day === day);
    return {
      day,
      missing: !plan ? "No plan" : plan.error ? "Not loaded" : "",
      plan: plan?.template.name ?? "",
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

  useEffect(() => {
    if (!canSave) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "s" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        !saveButton.current?.checkVisibility()
      )
        return;
      event.preventDefault();
      if (!event.repeat) saveButton.current.click();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canSave]);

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
        <h1 id="page-title" ref={heading} tabIndex={-1}>
          Weekly needs
        </h1>
        <p>A normal week. Holidays have their own.</p>
        <div className="push cluster">
          {actions}
          <button
            ref={saveButton}
            type="button"
            className="btn btn-primary"
            aria-disabled={!canSave}
            title="Save (Ctrl+S)"
            onClick={askToSave}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </header>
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
                  <p>Click a number, then − or +. Or type a number.</p>
                )}
                <div className="push cluster">
                  <span className="wn-tools-state">
                    {count
                      ? `${plural(count, "change")} not saved`
                      : outcome?.saved
                        ? `Saved ${plural(outcome.saved, "change")}.`
                        : ""}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-disabled={!count || saving}
                    onClick={() => {
                      if (!count || saving) return;
                      setOutcome(null);
                      setBlocked("");
                      needs.putBack();
                      announce("Every number is as it was last saved.");
                    }}
                  >
                    Put back
                  </button>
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
                onActive={setActive}
                onNumber={setNumber}
                onOpen={(cell) => {
                  if (!saving) setPicking({ cell, startCount: 1 });
                }}
                locked={saving}
                work={work}
              />
              {work && (
                <HowItWorks label="Through the day in words">
                  <ProfileList week={work} isShown={() => true} />
                </HowItWorks>
              )}
            </>
          ) : (
            <div className="empty">
              <p>No positions yet. Add the first one under More, Positions.</p>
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
