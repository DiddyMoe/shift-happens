import {
  Fragment,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { dateSpanLabel, isOpen } from "../lib/board";
import { shortWeekdays } from "../lib/calendar";
import type { StaffCircadianProfile } from "../lib/circadian";
import { hoursText } from "../lib/duration";
import type { Employee, TimeOfDay } from "../lib/employees";
import { useLighterLoadIds } from "../lib/lighterLoad";
import { displayFriendlyDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import type {
  FatigueHighlight,
  StaffWindowMetrics,
} from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { TIMES_OF_DAY, timeOfDayClass, timeOfDayTitle } from "../lib/timeOfDay";
import type { AssignmentIssue } from "../lib/validation";
import type { DayCoverage } from "./boardCoverage";
import {
  boardCellKey,
  type BoardCellMark,
  type BoardFocus,
  type BoardTone,
} from "./boardFocus";
import { nightsAndWeekends, staffHoursLine, staffKindLine } from "./boardStaff";
import type { NeighborSide } from "./boardWeeks";
import { Magnet } from "./Magnet";
import type { CellGhost } from "./useAvailabilityOverlay";
import type { BoardDay } from "./useBoardNavigation";
import type { BoardHorizon, BoardLens, BoardView } from "./useBoardPreferences";
import type { useBoardRows } from "./useBoardRows";

export type BoardRow = ReturnType<typeof useBoardRows>["rows"][number];
type ByDate = ReadonlyMap<string, readonly Assignment[]>;
type CardHandlers = Pick<
  Parameters<typeof Magnet>[0],
  | "onSelect"
  | "onMultiToggle"
  | "onContextMenu"
  | "onDragStart"
  | "onDragEnd"
  | "onDropOnCard"
  | "onKeyDown"
  | "clickLocks"
>;

/** Never changes, so a row only redraws for what it shows. */
export interface BoardActions {
  readonly pickPerson: (employeeId: string) => void;
  /** Left out where a person has no actions. */
  readonly openStaffMenu?: (
    event: MouseEvent<HTMLElement>,
    employeeId: string,
    name: string,
  ) => void;
  readonly chooseEmptyDay: (
    event: MouseEvent<HTMLButtonElement>,
    person: { readonly key: string; readonly label: string },
    date: string,
  ) => void;
  readonly dragOverCell: (event: DragEvent<HTMLElement>, row: string) => void;
  readonly leaveCell: (event: DragEvent<HTMLElement>, row: string) => void;
  readonly dropOnCell: (event: DragEvent<HTMLElement>, row: string) => void;
}

interface Move {
  readonly assignment: Assignment;
  /** Allowed, but only after a confirmation. */
  readonly caution: boolean;
}

/** What a row reads of the focus. The proposed moves are left out: a row gets
 * its own as `incoming` and `leaving`. */
type RowFocus = {
  readonly [
    Part in
      | "source"
      | "reasons"
      | "timeOff"
      | "marks"
      | "flagged"
      | "changed"
      | "weeks"
  ]: BoardFocus[Part] | undefined;
};

/** What every row draws the same way. */
interface Shared {
  readonly days: readonly BoardDay[];
  readonly dayNames: readonly string[];
  readonly weeks: PeriodWeeks;
  /** Hours, nights and weekend shifts at the end of each row. */
  readonly withTotals: boolean;
  readonly boardLens: BoardLens;
  readonly focusedWeekIdx: number;
  readonly bulletScale: number;
  readonly horizon: BoardHorizon;
  readonly view: BoardView;
  readonly markedDate: string | undefined;
  readonly focus: RowFocus;
  readonly outsideText: ReadonlyMap<string, string>;
  readonly issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  readonly fatigue: ReadonlyMap<string, FatigueHighlight> | null;
  readonly circadian: ReadonlyMap<string, StaffCircadianProfile> | null;
  readonly lighterIds: ReadonlySet<string>;
  readonly openCollapsed: boolean;
  readonly onToggleOpenCollapsed: () => void;
  readonly ghosts: ReadonlyMap<string, CellGhost>;
  readonly showAvailable: boolean;
  readonly dragging: Assignment | null;
  readonly swapSourceId: string | undefined;
  readonly canDrag: boolean;
  readonly canAssign: boolean;
  readonly canOpen: boolean;
  readonly canEditDays: boolean;
  readonly stamping: boolean;
  readonly onToggleStamps: (() => void) | undefined;
  readonly onDropBenchEmployee:
    ((shift: Assignment, employeeId: string) => void) | undefined;
  readonly cards: CardHandlers;
  readonly actions: BoardActions;
}

const none: readonly Assignment[] = [];
const letters = ["S", "M", "T", "W", "T", "F", "S"];
const ghostText = {
  "pto-approved": "Time off",
  "pto-requested": "Asked off",
  unavailable: "Away",
  available: "Can work",
} as const;

const classes = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ") || undefined;

/** The first day of a run that belongs to another schedule than the day before. */
const isCut = (days: readonly BoardDay[], index: number) =>
  index > 0 && days[index]!.side !== days[index - 1]!.side;

function dayClasses(days: readonly BoardDay[], index: number, marked: boolean) {
  const day = days[index]!;
  return classes(
    day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
    day.startsWeek && "is-week-start",
    isCut(days, index) && "is-cut",
    day.side !== null && "is-neighbor",
    day.side === null && !day.inRange && "is-outside",
    marked && "is-marked-day",
  );
}

const markSigns: Record<BoardTone, string> = {
  ready: "✓",
  caution: "!",
  off: "–",
};

/** What a tool offers for one day of one person. */
export function CellMark({
  mark,
  boardKey,
  short,
}: {
  mark: BoardCellMark;
  boardKey: string;
  /** A day too narrow for words. They go to the tooltip. */
  short: boolean;
}) {
  const words =
    mark.title ?? (mark.note ? `${mark.label}, ${mark.note}` : mark.label);
  const title = mark.title || short ? words : undefined;
  const label = (short && mark.short) || mark.label;
  const sign = short && !mark.short && label.length > 3;
  const text = sign ? (
    <b aria-hidden="true">{markSigns[mark.tone]}</b>
  ) : (
    <>
      <b>{label}</b>
      {mark.note && !short && <small>{mark.note}</small>}
    </>
  );
  const className = `sb-mark is-${mark.tone}`;
  return mark.action ? (
    <button
      type="button"
      className={className}
      data-board-key={boardKey}
      tabIndex={-1}
      aria-label={mark.action.label}
      aria-disabled={mark.action.disabled || undefined}
      title={title}
      onClick={(event) => {
        // The second click of a double click may already meet the next shift.
        if (event.detail < 2 && !mark.action?.disabled) mark.action?.onSelect();
      }}
    >
      {text}
    </button>
  ) : (
    <span className={className} title={title}>
      {text}
      {sign && <span className="visually-hidden">{words}</span>}
    </span>
  );
}

const WeekRow = memo(function WeekRow({
  row,
  beside,
  incoming,
  leaving,
  employee,
  metrics,
  projected,
  selectedId,
  multiSelected,
  dimmed,
  picked,
  lit,
  tone,
  dropStatus,
  openInWindow,
  shared,
}: {
  row: BoardRow;
  /** The neighboring schedules' shifts of this row. */
  beside: ByDate | undefined;
  /** Shifts a proposal would give to this row. */
  incoming: ReadonlyMap<string, readonly Move[]> | undefined;
  /** Its own shifts that a proposal would take away. */
  leaving: ReadonlySet<string> | undefined;
  employee: Employee | undefined;
  metrics: StaffWindowMetrics | undefined;
  projected: StaffWindowMetrics | undefined;
  /** Empty unless this row holds the selected shift. */
  selectedId: string;
  multiSelected: ReadonlySet<string> | undefined;
  dimmed: boolean;
  picked: boolean;
  lit: boolean;
  tone: BoardTone | undefined;
  dropStatus: "eligible" | "requires_confirmation" | "blocked" | undefined;
  /** Null when only days of the schedules beside this one are in view. */
  openInWindow: number | null;
  shared: Shared;
}) {
  const {
    days,
    dayNames,
    weeks,
    withTotals,
    horizon,
    view,
    markedDate,
    focus,
    issues,
    fatigue,
    ghosts,
    dragging,
    cards,
    actions,
  } = shared;
  const { openStaffMenu } = actions;
  const staff = view === "employees";
  const person = staff && !row.open;
  const short = weeks > 2;
  // The day a shift needs someone gets a column wide enough for words.
  const askedDate = focus.source === "gap" ? markedDate : undefined;
  const reason = person ? focus.reasons?.get(row.key) : undefined;
  const timeOff = person
    ? focus.timeOff?.filter((entry) => entry.employeeId === row.key)
    : undefined;
  const ghostAt = (index: number) => {
    const day = days[index];
    if (
      !person ||
      !day ||
      row.allByDate.has(day.date) ||
      beside?.has(day.date) ||
      (!day.inRange && day.side === null)
    )
      return undefined;
    const ghost = ghosts.get(boardCellKey(row.key, day.date));
    return ghost?.kind === "available" && !shared.showAvailable
      ? undefined
      : ghost;
  };
  const ownDays = days.some((day) => day.inRange);
  const circadianProfile = person ? shared.circadian?.get(row.key) : undefined;
  const isLighterLoad = person && shared.lighterIds.has(row.key);
  const shownMetrics = projected ?? metrics;
  const targetMin =
    shownMetrics?.targetMinutes ??
    (employee?.minimum_paid_minutes
      ? employee.minimum_period === "two_week"
        ? Math.round((employee.minimum_paid_minutes / 2) * weeks)
        : employee.minimum_paid_minutes * weeks
      : null);
  const bulletScale = shared.bulletScale;
  const bulletFillPct = shownMetrics
    ? Math.min(100, (shownMetrics.visiblePaidMinutes / bulletScale) * 100)
    : 0;
  const bulletTargetPct =
    targetMin !== null ? Math.min(96, (targetMin / bulletScale) * 100) : null;
  const hasOvertime = Boolean(shownMetrics && shownMetrics.overtimeMinutes > 0);
  const hasTimeOff =
    person &&
    days.some(
      (day) =>
        day.inRange &&
        ghosts.get(boardCellKey(row.key, day.date))?.kind === "pto-approved",
    );
  const line = staffHoursLine(employee, metrics, projected, hasTimeOff);
  const names = row.copyNames && [...row.copyNames].join(" / ");
  // Where the full name starts in "Alex M. · Alex Moore", which tells two
  // people called "Alex M." apart.
  const sharedName = employee
    ? row.label.lastIndexOf(` · ${employee.first_name} ${employee.last_name}`)
    : -1;
  const fullNameAt = sharedName + " · ".length;
  const totals =
    person && withTotals
      ? nightsAndWeekends([
          ...[...row.allByDate.values()]
            .flat()
            .filter((a) => !leaving?.has(a.id)),
          ...days
            .flatMap((day) => incoming?.get(day.date) ?? [])
            .map((move) => move.assignment),
        ])
      : null;

  let head: ReactNode;
  if (row.open)
    head = (
      <span className="sb-open-name">
        <button
          type="button"
          className="sb-open-collapse"
          data-board-key="open-toggle"
          tabIndex={-1}
          aria-expanded={!shared.openCollapsed}
          title={
            shared.openCollapsed
              ? "Expand pinned open shifts row"
              : "Collapse pinned open shifts row"
          }
          onClick={shared.onToggleOpenCollapsed}
        >
          {shared.openCollapsed ? "▸" : "▾"}
        </button>
        <b>Open shifts</b>
        {openInWindow !== null && (
          <span className={`sb-open-count${openInWindow ? "" : " is-none"}`}>
            {openInWindow}
            <span className="visually-hidden"> in view</span>
          </span>
        )}
        {shared.onToggleStamps && (
          <button
            type="button"
            className="sb-stamp"
            aria-label="Stamp open shifts"
            aria-pressed={shared.stamping}
            title="Stamp open shifts onto people (B)"
            data-stamps-start
            onClick={shared.onToggleStamps}
          >
            Stamp
          </button>
        )}
      </span>
    );
  else if (person)
    head = (
      <>
        <button
          type="button"
          className="sb-person"
          data-board-key={`name-${row.key}`}
          tabIndex={-1}
          aria-pressed={picked}
          title={
            names
              ? `${row.label} · on some shifts as ${names}`
              : `${row.label}. Click to dim everyone else.`
          }
          onClick={() => actions.pickPerson(row.key)}
        >
          <span className="sb-person-head">
            <span className="sb-person-name">
              {sharedName > 0 ? (
                <>
                  <span className="sb-shared-name">
                    {row.label.slice(0, fullNameAt)}
                  </span>
                  {row.label.slice(fullNameAt)}
                </>
              ) : (
                row.label
              )}
            </span>
            {isLighterLoad && (
              <span
                className="sb-strain-pip is-lighter"
                title="Marked for lighter load in Fairness history"
              >
                Lighter
              </span>
            )}
            {circadianProfile && (
              <span
                className={`sb-battery-pip is-${circadianProfile.level}`}
                title={`14d recovery: ${circadianProfile.recoveryScore}% · ${circadianProfile.quickTurnarounds} quick turns, ${circadianProfile.circadianFlips} flips`}
              >
                {circadianProfile.recoveryScore}%
              </span>
            )}
            {!circadianProfile && hasOvertime && (
              <span className="sb-strain-pip is-ot" title="Weekly overtime">
                OT
              </span>
            )}
          </span>
          {reason ? (
            <small
              className={`sb-reason is-${reason.tone}`}
              title={reason.text}
            >
              {reason.text}
            </small>
          ) : (
            ownDays && (
              <span className="sb-telemetry-line">
                {shownMetrics && (!short || !withTotals) && (
                  <span
                    className="sb-bullet"
                    aria-hidden="true"
                    title={
                      line.alert
                        ? `${line.text} · ${line.alert}`
                        : line.text || staffKindLine(employee)
                    }
                  >
                    <span
                      className={`sb-bullet-fill${hasOvertime ? " is-ot" : line.alert ? " is-short" : ""}`}
                      style={{ width: `${bulletFillPct}%` }}
                    />
                    {bulletTargetPct !== null && (
                      <i
                        className="sb-bullet-target"
                        style={{ left: `${bulletTargetPct}%` }}
                      />
                    )}
                  </span>
                )}
                <small>
                  {short
                    ? projected && line.text.includes("→")
                      ? line.text
                      : shownMetrics
                        ? `${hoursText(shownMetrics.visiblePaidMinutes)}h`
                        : staffKindLine(employee)
                    : line.text}
                  {!short && line.alert && (
                    <>
                      {" "}
                      <b>{line.alert}</b>
                    </>
                  )}
                </small>
              </span>
            )
          )}
        </button>
        {openStaffMenu && (
          <button
            type="button"
            className="sb-person-more"
            aria-label={`Actions for ${row.label}`}
            aria-haspopup="menu"
            title={`Actions for ${row.label}`}
            tabIndex={-1}
            data-board-key={`more-${row.key}`}
            onClick={(event) => openStaffMenu(event, row.key, row.label)}
          >
            <span aria-hidden="true">⋯</span>
          </button>
        )}
      </>
    );
  else
    head = (
      <span className="sb-person">
        <span className="sb-person-name" title={row.label}>
          {row.label}
        </span>
        {ownDays && !short && (
          <small>{plural(row.weekItems.length, "shift")}</small>
        )}
      </span>
    );

  return (
    <tr
      className={classes(
        row.open && "is-open-row",
        row.open && shared.openCollapsed && "is-open-collapsed",
        dimmed && "is-dimmed",
        picked && "is-picked",
        lit && "is-lit",
        tone && `is-${tone}`,
        shared.boardLens === "hours" && hasOvertime && "is-lens-ot",
        shared.boardLens === "hours" &&
          !hasOvertime &&
          line.alert &&
          "is-lens-short",
        dropStatus === "eligible" && "is-drop-valid",
        dropStatus === "requires_confirmation" && "is-drop-warn",
        dropStatus === "blocked" && "is-drop-blocked",
      )}
    >
      <th
        scope="row"
        className="sb-name"
        onContextMenu={
          person && openStaffMenu
            ? (event) => openStaffMenu(event, row.key, row.label)
            : undefined
        }
      >
        <div className="sb-name-box">{head}</div>
      </th>
      {days.map((day, index) => {
        const { date } = day;
        const weekIdx = Math.floor(index / 7);
        const isContextDay =
          shared.focusedWeekIdx >= 0 && weekIdx !== shared.focusedWeekIdx;
        const isFocusedDay =
          shared.focusedWeekIdx >= 0 && weekIdx === shared.focusedWeekIdx;
        const cellHorizon: BoardHorizon = isFocusedDay
          ? "1w"
          : isContextDay
            ? "6w"
            : horizon;
        const cellKey = boardCellKey(row.key, date);
        const own = row.byDate.get(date) ?? none;
        const near = beside?.get(date) ?? none;
        const moves = incoming?.get(date);
        const hasCards = Boolean(own.length || near.length || moves);
        const narrow =
          (short || isContextDay) && !isFocusedDay && date !== askedDate;
        const wanted = person ? focus.marks?.get(cellKey) : undefined;
        // The card itself says why the day is taken.
        const mark =
          wanted?.tone === "off" && narrow && hasCards ? undefined : wanted;
        const ghost = moves ? undefined : ghostAt(index);
        const proposedOff = timeOff?.find(
          (entry) => entry.startDate <= date && entry.endDate >= date,
        );
        const canDropHere =
          dragging !== null &&
          shared.canDrag &&
          day.inRange &&
          staff &&
          dragging.schedule_date === date &&
          dropStatus !== "blocked" &&
          (row.open
            ? !dragging.open_shift && shared.canOpen
            : dragging.assigned_employee_id !== row.key &&
              employee !== undefined &&
              shared.canAssign);
        // A filter can hide a shift the person works that day.
        const canChooseDay =
          shared.canEditDays &&
          day.inRange &&
          person &&
          !row.allByDate.has(date) &&
          !moves &&
          !mark?.action &&
          employee !== undefined;
        const startsRun =
          ghost && (index === 0 || ghostAt(index - 1)?.kind !== ghost.kind);
        const tag = proposedOff
          ? !short && (date === proposedOff.startDate || index === 0)
            ? "Time off"
            : null
          : ghost && startsRun
            ? short
              ? ghost.kind === "pto-requested"
                ? "?"
                : null
              : ghostText[ghost.kind]
            : null;
        const cards_ =
          row.open && shared.openCollapsed ? (
            own.length > 0 && (
              <button
                type="button"
                className="sb-open-day-pill"
                data-board-key={`open-pill-${date}`}
                tabIndex={-1}
                title={`${own.length} open ${own.length === 1 ? "shift" : "shifts"} on ${dayNames[index]} — click to expand open row`}
                onClick={shared.onToggleOpenCollapsed}
              >
                {own.length} open
              </button>
            )
          ) : (
            <>
              {moves?.map((move) => (
                <Magnet
                  key={`move-${move.assignment.id}`}
                  byTime
                  isPreview
                  assignment={move.assignment}
                  view={view}
                  selected={false}
                  horizon={cellHorizon}
                  issueSeverity={move.caution ? "warning" : undefined}
                />
              ))}
              {own.map((a) => {
                const issue = issues?.get(a.id);
                const bridge = circadianProfile?.bridgesByShift.get(a.id);
                return (
                  <Magnet
                    key={a.id}
                    byTime
                    assignment={a}
                    view={view}
                    horizon={cellHorizon}
                    selected={a.id === selectedId}
                    multiSelected={multiSelected?.has(a.id) ?? false}
                    isMoving={leaving?.has(a.id) ?? false}
                    draggable={shared.canDrag}
                    isDragging={dragging?.id === a.id}
                    isSwapSource={shared.swapSourceId === a.id}
                    issueSeverity={
                      isOpen(a) && issue?.openOnly ? undefined : issue?.severity
                    }
                    issueLabel={issue?.labels[0]}
                    issueMessages={issue?.messages}
                    fatigueHighlight={fatigue?.get(a.id)}
                    circadianBridge={
                      bridge && bridge.flipLabel
                        ? { label: bridge.flipLabel, severity: bridge.severity }
                        : undefined
                    }
                    ring={
                      focus.changed?.has(a.id)
                        ? "changed"
                        : focus.flagged?.has(a.id)
                          ? "flag"
                          : undefined
                    }
                    stamping={shared.stamping}
                    onDropBenchEmployee={
                      row.open && !a.locked && isOpen(a)
                        ? shared.onDropBenchEmployee
                        : undefined
                    }
                    {...cards}
                  />
                );
              })}
              {near.map((a) => (
                <Magnet
                  key={a.id}
                  byTime
                  assignment={a}
                  view={view}
                  horizon={cellHorizon}
                  selected={false}
                  outside={
                    shared.outsideText.get(a.schedule_id) ??
                    "Part of another schedule"
                  }
                />
              ))}
            </>
          );
        const canDropBench =
          row.open &&
          day.inRange &&
          Boolean(shared.onDropBenchEmployee) &&
          own.some((s) => !s.locked);
        return (
          <td
            key={date}
            className={classes(
              dayClasses(days, index, date === markedDate),
              isContextDay && "is-context-day",
              isFocusedDay && "is-focused-week-day",
              (proposedOff ||
                ghost?.kind === "pto-approved" ||
                ghost?.kind === "unavailable") &&
                "hatch-off",
              proposedOff && "is-proposed-off",
              ghost?.kind === "pto-requested" && !proposedOff && "hatch-asked",
              ghost?.kind === "available" && "is-available",
              ghost && !startsRun && "is-run",
              focus.weeks?.has(cellKey) && person && "is-flagged-week",
              mark && "has-mark",
              mark && hasCards && "has-both",
              canDropHere && "is-drop-target",
            )}
            onDragOver={
              canDropHere
                ? (event) => actions.dragOverCell(event, row.key)
                : canDropBench
                  ? (event) => {
                      if (
                        event.dataTransfer.types.includes(
                          "application/x-shifthappens-bench-employee",
                        )
                      ) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "copy";
                        event.currentTarget.setAttribute(
                          "data-bench-cell-over",
                          "true",
                        );
                      }
                    }
                  : undefined
            }
            onDragLeave={
              canDropHere
                ? (event) => actions.leaveCell(event, row.key)
                : canDropBench
                  ? (event) => {
                      event.currentTarget.removeAttribute(
                        "data-bench-cell-over",
                      );
                    }
                  : undefined
            }
            onDrop={
              canDropHere
                ? (event) => actions.dropOnCell(event, row.key)
                : canDropBench
                  ? (event) => {
                      event.currentTarget.removeAttribute(
                        "data-bench-cell-over",
                      );
                      const empId = event.dataTransfer.getData(
                        "application/x-shifthappens-bench-employee",
                      );
                      const firstUnlocked = own.find((s) => !s.locked);
                      if (empId && firstUnlocked) {
                        event.preventDefault();
                        shared.onDropBenchEmployee?.(firstUnlocked, empId);
                      }
                    }
                  : undefined
            }
          >
            {(hasCards || mark) && (
              <div className="sb-cell">
                {hasCards && cards_}
                {mark && (
                  <CellMark
                    mark={mark}
                    boardKey={`mark-${cellKey}`}
                    short={narrow}
                  />
                )}
              </div>
            )}
            {canChooseDay && !mark ? (
              <button
                type="button"
                className="sb-empty"
                data-board-key={`day-${cellKey}`}
                tabIndex={-1}
                aria-haspopup="menu"
                aria-label={`Assign or add a shift for ${row.label} on ${
                  dayNames[index]
                }${ghost ? `. ${ghost.title}` : ""}`}
                title={ghost?.title}
                onClick={(event) => actions.chooseEmptyDay(event, row, date)}
              >
                {tag ? (
                  <span className="sb-tag">{tag}</span>
                ) : (
                  <span className="sb-plus" aria-hidden="true">
                    +
                  </span>
                )}
              </button>
            ) : (
              (tag || ghost || proposedOff) && (
                <span className="sb-off" title={ghost?.title}>
                  {tag ? (
                    <span className="sb-tag">{tag}</span>
                  ) : (
                    <span className="visually-hidden">
                      {proposedOff
                        ? "Time off"
                        : ghost && ghostText[ghost.kind]}
                    </span>
                  )}
                </span>
              )
            )}
          </td>
        );
      })}
      {staff &&
        withTotals &&
        (person && ownDays && metrics ? (
          <>
            <td
              className={classes("sb-total is-first", line.alert && "is-short")}
              title={
                line.alert
                  ? `${line.text}, ${line.alert}`
                  : line.text || undefined
              }
            >
              {hoursText((projected ?? metrics).visiblePaidMinutes)}
              {line.alert && (
                <span className="visually-hidden">, {line.alert}</span>
              )}
            </td>
            <td className={classes("sb-total", !totals?.nights && "is-none")}>
              {totals?.nights ?? 0}
            </td>
            <td className={classes("sb-total", !totals?.weekends && "is-none")}>
              {totals?.weekends ?? 0}
            </td>
          </>
        ) : (
          <>
            <td className="sb-total is-first" />
            <td className="sb-total" />
            <td className="sb-total" />
          </>
        ))}
    </tr>
  );
});

/**
 * "10/12". Two parts, so a column too narrow for one line puts the needed
 * number under the filled one.
 */
function FilledOf({ filled, total }: { filled: number; total: number }) {
  return (
    <span className="sb-count">
      <span>{filled}</span>
      <span>/{total}</span>
    </span>
  );
}

/** Filled out of needed, never a bare count. By time of day adds three rows;
 * the whole day stays below them. */
function FilledRows({
  days,
  weeks,
  totals,
  coverage,
  byTime,
  markedDate,
  markedPeriod,
  onOpenGap,
  onOpenShift,
}: {
  days: readonly BoardDay[];
  weeks: PeriodWeeks;
  /** Blank cells under the row totals. */
  totals: number;
  coverage: ReadonlyMap<string, DayCoverage>;
  byTime: boolean;
  markedDate: string | undefined;
  markedPeriod: TimeOfDay | undefined;
  onOpenGap: ((date: string, period: TimeOfDay) => void) | undefined;
  onOpenShift: ((shift: Assignment) => void) | undefined;
}) {
  const blanks = Array.from({ length: totals }, (_, i) => (
    <td
      key={`total-${i}`}
      className={i === 0 ? "sb-total is-first" : "sb-total"}
    />
  ));
  const bands =
    byTime &&
    TIMES_OF_DAY.map((period) => (
      <tr
        key={period}
        className={classes("sb-band", period === markedPeriod && "is-chosen")}
      >
        <th scope="row" className="sb-name">
          <span className="sb-band-name">
            <span className={`tod-swatch ${timeOfDayClass[period]}`} />
            {timeOfDayTitle[period]}
          </span>
        </th>
        {days.map((day, index) => {
          const part = coverage.get(day.date)?.periods[period];
          const pressed = day.date === markedDate && period === markedPeriod;
          const isShort = part !== undefined && part.filled < part.total;
          const text = part?.total ? (
            <FilledOf filled={part.filled} total={part.total} />
          ) : null;
          const name = `${displayFriendlyDate(day.date)}, ${timeOfDayTitle[period].toLowerCase()}: ${part?.filled ?? 0} of ${part?.total ?? 0} filled`;
          return (
            <td
              key={day.date}
              className={dayClasses(days, index, day.date === markedDate)}
            >
              {isShort && day.inRange && onOpenGap ? (
                <button
                  type="button"
                  className="band-btn is-short"
                  data-board-key={`band-${period}-${day.date}`}
                  tabIndex={-1}
                  aria-pressed={pressed}
                  aria-label={name}
                  onClick={() => onOpenGap(day.date, period)}
                >
                  {text}
                </button>
              ) : (
                text && (
                  <span
                    className={classes(
                      "sb-band-count",
                      isShort && "is-short",
                      pressed && "is-chosen",
                    )}
                    title={name}
                  >
                    {text}
                  </span>
                )
              )}
            </td>
          );
        })}
        {blanks}
      </tr>
    ));
  const wholeDay = (
    <tr className="sb-filled">
      <th scope="row" className="sb-name">
        Shifts filled
      </th>
      {days.map((day, index) => {
        const total = coverage.get(day.date);
        const isShort = total !== undefined && total.filled < total.total;
        const text = total?.total ? (
          <FilledOf filled={total.filled} total={total.total} />
        ) : null;
        const period = TIMES_OF_DAY.find((part) => {
          const slots = total?.periods[part];
          return slots !== undefined && slots.filled < slots.total;
        });
        const jump = total?.firstError ?? total?.firstWarning;
        const open =
          !day.inRange || !total
            ? undefined
            : isShort && period && onOpenGap
              ? () => onOpenGap(day.date, period)
              : isShort && total.firstOpen && onOpenShift
                ? () => onOpenShift(total.firstOpen!)
                : jump && onOpenShift
                  ? () => onOpenShift(jump)
                  : undefined;
        const name = `${displayFriendlyDate(day.date)}: ${total?.filled ?? 0} of ${total?.total ?? 0} shifts filled${
          total?.errors
            ? `, ${total.errors} to fix`
            : total?.warnings
              ? `, ${total.warnings} to check`
              : ""
        }`;
        return (
          <td
            key={day.date}
            className={dayClasses(days, index, day.date === markedDate)}
          >
            {open ? (
              <button
                type="button"
                className={`fill-count sb-fill-btn${isShort ? " is-short" : ""}`}
                data-board-key={`coverage-${day.date}`}
                tabIndex={-1}
                aria-label={name}
                title={
                  isShort
                    ? weeks > 2 || total?.shortfallHint
                      ? (total?.shortfallHint ?? name)
                      : undefined
                    : name
                }
                onClick={open}
              >
                {text}
              </button>
            ) : (
              text && (
                <span
                  className={`fill-count${isShort ? " is-short" : ""}`}
                  title={name}
                >
                  {text}
                </span>
              )
            )}
          </td>
        );
      })}
      {blanks}
    </tr>
  );
  return (
    <>
      {bands}
      {wholeDay}
    </>
  );
}

const sideNames: Record<NeighborSide, string> = {
  previous: "previous schedule",
  next: "next schedule",
};

/**
 * Which schedule each run of days belongs to, above the day headings. The dates
 * of a neighboring schedule open it.
 */
function ScheduleLabels({
  days,
  totals,
  schedules,
}: {
  days: readonly BoardDay[];
  totals: number;
  schedules: readonly Schedule[] | undefined;
}) {
  const runs: BoardDay[][] = [];
  days.forEach((day, index) => {
    if (index === 0 || isCut(days, index)) runs.push([]);
    runs.at(-1)!.push(day);
  });
  return (
    <tr className="sb-schedules">
      <td className="sb-name" />
      {runs.map((run, index) => {
        const side = run[0]!.side;
        const shown = side === null ? run.filter((day) => day.inRange) : run;
        const first = shown[0]?.date ?? "";
        const last = shown.at(-1)?.date ?? "";
        const span = first && dateSpanLabel(first, last);
        const near =
          side === null || !schedules
            ? []
            : schedules
                .filter((s) => s.start_date <= last && s.end_date >= first)
                .sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
        const text =
          side === null
            ? "this schedule"
            : `${sideNames[side]}${near.length > 1 ? "s" : ""}`;
        return (
          <th
            key={run[0]!.date}
            colSpan={run.length}
            scope="colgroup"
            className={classes(
              index > 0 && "is-cut",
              side !== null && "is-neighbor",
            )}
            title={span ? `${span}, ${text}` : undefined}
          >
            {span && (
              <span>
                {near.length ? (
                  near.map((s, i) => (
                    <Fragment key={s.id}>
                      {i > 0 && ", "}
                      <Link
                        to={scheduleHref(s.id)}
                        title={`Open ${dateSpanLabel(s.start_date, s.end_date)}`}
                      >
                        {dateSpanLabel(
                          s.start_date > first ? s.start_date : first,
                          s.end_date < last ? s.end_date : last,
                        )}
                      </Link>
                    </Fragment>
                  ))
                ) : (
                  <b>{span}</b>
                )}{" "}
                {text}
              </span>
            )}
          </th>
        );
      })}
      {totals > 0 && <td colSpan={totals} className="sb-total is-first" />}
    </tr>
  );
}

/**
 * The board of the new layout: one table for one, two, four or six weeks, with
 * people or positions as rows. Colors only say day, evening or night. What a
 * tool proposes is drawn from `focus` and saves nothing.
 */
export function WeekGrid({
  wrapRef,
  keyboard,
  label,
  caption,
  corner,
  busy,
  compact,
  days,
  weeks,
  totalColumns = false,
  boardLens = "shifts",
  openCollapsed: controlledOpenCollapsed,
  onToggleOpenCollapsed: controlledToggleOpenCollapsed,
  focusedWeekIdx = -1,
  onFocusWeek,
  horizon,
  view,
  today,
  rows,
  beside,
  outsideText,
  besideSchedules,
  coverage,
  employeesById,
  metrics,
  projected,
  issues,
  fatigue,
  circadian = null,
  ghosts,
  showAvailable,
  focus,
  moves,
  markedDate,
  bands,
  pickedId,
  litEmployees,
  selectedId,
  multiSelectedIds,
  dragging,
  dropStatuses,
  swapSourceId,
  canDrag,
  canAssign,
  canOpen,
  canEditDays,
  stamping,
  onToggleStamps,
  onDropBenchEmployee,
  cards,
  actions,
  onOpenGap,
  onOpenShift,
  onDragStartCapture,
}: {
  wrapRef: RefObject<HTMLDivElement | null>;
  keyboard: HTMLAttributes<HTMLDivElement>;
  label: string;
  caption: string;
  /** The search field in the corner. */
  corner: ReactNode;
  busy: boolean;
  compact: boolean;
  days: readonly BoardDay[];
  weeks: PeriodWeeks;
  /** Shows the row totals in one and two weeks too. */
  totalColumns?: boolean;
  boardLens?: BoardLens;
  openCollapsed?: boolean | undefined;
  onToggleOpenCollapsed?: (() => void) | undefined;
  /** Active focused week chunk index when Focus+Context lens is enabled (-1 when off). */
  focusedWeekIdx?: number;
  onFocusWeek?: ((date: string) => void) | undefined;
  horizon: BoardHorizon;
  view: BoardView;
  today: string;
  rows: readonly BoardRow[];
  /** Shifts of the neighboring schedules by row, then date. */
  beside: ReadonlyMap<string, ByDate>;
  outsideText: ReadonlyMap<string, string>;
  /** The neighboring schedules in view, where the board may leave for them. */
  besideSchedules?: readonly Schedule[];
  /** For every day in view, the neighbors' included. */
  coverage: ReadonlyMap<string, DayCoverage>;
  employeesById: ReadonlyMap<string, Employee>;
  metrics: ReadonlyMap<string, StaffWindowMetrics> | null;
  projected: ReadonlyMap<string, StaffWindowMetrics> | null;
  issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  fatigue: ReadonlyMap<string, FatigueHighlight> | null;
  circadian?: ReadonlyMap<string, StaffCircadianProfile> | null | undefined;
  ghosts: ReadonlyMap<string, CellGhost>;
  showAvailable: boolean;
  focus: BoardFocus | null;
  /** Shifts drawn in a new place, with the row they would go to. */
  moves: readonly (Move & { readonly to: string })[];
  markedDate: string | undefined;
  bands: boolean;
  pickedId: string | null;
  /** Null leaves everyone lit. */
  litEmployees: ReadonlySet<string> | null;
  selectedId: string;
  multiSelectedIds: ReadonlySet<string>;
  dragging: Assignment | null;
  dropStatuses:
    | ReadonlyMap<string, "eligible" | "requires_confirmation" | "blocked">
    | null
    | undefined;
  swapSourceId: string | undefined;
  canDrag: boolean;
  canAssign: boolean;
  canOpen: boolean;
  canEditDays: boolean;
  stamping: boolean;
  /** Starts and ends the stamps mode. Undefined where it cannot be used. */
  onToggleStamps: (() => void) | undefined;
  onDropBenchEmployee?:
    ((shift: Assignment, employeeId: string) => void) | undefined;
  cards: CardHandlers;
  actions: BoardActions;
  onOpenGap: ((date: string, period: TimeOfDay) => void) | undefined;
  onOpenShift: ((shift: Assignment) => void) | undefined;
  onDragStartCapture: (event: DragEvent<HTMLElement>) => void;
}) {
  const staff = view === "employees";
  const [localOpenCollapsed, setLocalOpenCollapsed] = useState(false);
  const openCollapsed = controlledOpenCollapsed ?? localOpenCollapsed;
  const toggleOpenCollapsed = useCallback(() => {
    if (controlledToggleOpenCollapsed) controlledToggleOpenCollapsed();
    else setLocalOpenCollapsed((v) => !v);
  }, [controlledToggleOpenCollapsed]);
  const tableRef = useRef<HTMLTableElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const hoveredColRef = useRef<number | null>(null);
  const [headHeight, setHeadHeight] = useState<number | null>(null);
  const [openRowHeight, setOpenRowHeight] = useState(0);
  const lighterIds = useLighterLoadIds();
  const withTotals = totalColumns || weeks > 2;
  const totals = staff && withTotals ? 3 : 0;
  // Shared horizontal bullet scale so all staff meters are comparable across 1W/2W/4W/6W.
  const bulletScale = useMemo(() => {
    let maxVal = 2400 * weeks;
    if (metrics) {
      for (const m of metrics.values()) {
        maxVal = Math.max(maxVal, m.visiblePaidMinutes, m.targetMinutes ?? 0);
      }
    }
    if (projected) {
      for (const m of projected.values()) {
        maxVal = Math.max(maxVal, m.visiblePaidMinutes, m.targetMinutes ?? 0);
      }
    }
    return maxVal;
  }, [metrics, projected, weeks]);
  useLayoutEffect(() => {
    const thead = theadRef.current;
    const table = tableRef.current;
    if (!thead || !table) return;
    const openRow = table.querySelector<HTMLTableRowElement>(
      "tbody > tr.is-open-row",
    );
    const sync = () => {
      const h = Math.round(thead.getBoundingClientRect().height);
      if (h > 0) setHeadHeight(h);
      const oh = openRow
        ? Math.round(openRow.getBoundingClientRect().height)
        : 0;
      setOpenRowHeight(oh);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(thead);
    if (openRow) ro.observe(openRow);
    return () => ro.disconnect();
  }, [weeks, compact, days.length, openCollapsed, rows]);

  function setHoverCol(nextCol: number | null) {
    if (hoveredColRef.current === nextCol) return;
    const table = tableRef.current;
    if (table && hoveredColRef.current !== null) {
      for (const el of table.querySelectorAll("[data-hover-col]")) {
        el.removeAttribute("data-hover-col");
      }
    }
    hoveredColRef.current = nextCol;
    if (table && nextCol !== null && nextCol >= 1 && nextCol <= days.length) {
      for (const tr of table.rows) {
        if (
          tr.classList.contains("sb-schedules") ||
          tr.classList.contains("sb-section")
        )
          continue;
        const cell = tr.cells[nextCol];
        if (cell) cell.setAttribute("data-hover-col", "true");
      }
    }
  }
  const dayNames = useMemo(
    () => days.map((day) => displayFriendlyDate(day.date)),
    [days],
  );
  const {
    onSelect,
    onMultiToggle,
    onContextMenu,
    onDragStart,
    onDragEnd,
    onDropOnCard,
    onKeyDown,
    clickLocks,
  } = cards;
  // By holder and not in `shared`, so a proposal redraws only the rows it
  // changes.
  const leaving = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const { assignment } of moves) {
      // An open card stays as it is until the change is saved.
      const holder = isOpen(assignment)
        ? null
        : assignment.assigned_employee_id;
      if (!holder) continue;
      const ids = map.get(holder);
      if (ids) ids.add(assignment.id);
      else map.set(holder, new Set([assignment.id]));
    }
    return map;
  }, [moves]);
  const incoming = useMemo(() => {
    const map = new Map<string, Map<string, Move[]>>();
    for (const move of moves) {
      const byDate = map.get(move.to) ?? new Map<string, Move[]>();
      map.set(move.to, byDate);
      const date = move.assignment.schedule_date;
      byDate.set(date, [
        ...(byDate.get(date) ?? []),
        move.to === "open"
          ? {
              caution: move.caution,
              assignment: {
                ...move.assignment,
                open_shift: true,
                assigned_employee_id: null,
              },
            }
          : move,
      ]);
    }
    return map;
  }, [moves]);
  // Pointing at a move of two people makes a new `focus` with other moves.
  const source = focus?.source;
  const reasons = focus?.reasons;
  const timeOff = focus?.timeOff;
  const marks = focus?.marks;
  const flagged = focus?.flagged;
  const changed = focus?.changed;
  const flaggedWeeks = focus?.weeks;
  const shared = useMemo<Shared>(
    () => ({
      days,
      dayNames,
      weeks,
      withTotals,
      boardLens,
      focusedWeekIdx,
      bulletScale,
      horizon,
      view,
      markedDate,
      focus: {
        source,
        reasons,
        timeOff,
        marks,
        flagged,
        changed,
        weeks: flaggedWeeks,
      },
      outsideText,
      issues,
      fatigue,
      circadian,
      lighterIds,
      openCollapsed,
      onToggleOpenCollapsed: toggleOpenCollapsed,
      ghosts,
      showAvailable,
      dragging,
      swapSourceId,
      canDrag,
      canAssign,
      canOpen,
      canEditDays,
      stamping,
      onToggleStamps,
      onDropBenchEmployee,
      cards: {
        onSelect,
        onMultiToggle,
        onContextMenu,
        onDragStart,
        onDragEnd,
        onDropOnCard,
        onKeyDown,
        clickLocks,
      },
      actions,
    }),
    [
      days,
      dayNames,
      weeks,
      withTotals,
      boardLens,
      focusedWeekIdx,
      bulletScale,
      horizon,
      view,
      markedDate,
      source,
      reasons,
      timeOff,
      marks,
      flagged,
      changed,
      flaggedWeeks,
      outsideText,
      issues,
      fatigue,
      circadian,
      lighterIds,
      openCollapsed,
      toggleOpenCollapsed,
      ghosts,
      showAvailable,
      dragging,
      swapSourceId,
      canDrag,
      canAssign,
      canOpen,
      canEditDays,
      stamping,
      onToggleStamps,
      onDropBenchEmployee,
      onSelect,
      onMultiToggle,
      onContextMenu,
      onDragStart,
      onDragEnd,
      onDropOnCard,
      onKeyDown,
      clickLocks,
      actions,
    ],
  );

  const sections = staff ? focus?.sections : undefined;
  const asksWho = staff && focus?.source === "gap";
  const stamps = staff && focus?.source === "stamps";
  const groups = useMemo(() => {
    type Group = {
      id: string;
      title: string | null;
      tone: BoardTone | undefined;
      rows: readonly BoardRow[];
    };
    // While the board asks who can take a shift, the bar above it names the
    // open ones, so the people come first.
    if (!sections?.length) {
      const shown = stamps ? rows.filter((row) => !row.open) : rows;
      return [
        { id: "all", title: null, tone: undefined, rows: shown },
      ] as Group[];
    }
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const open = asksWho ? undefined : byKey.get("open");
    byKey.delete("open");
    const list: Group[] = open
      ? [{ id: "open", title: null, tone: undefined, rows: [open] }]
      : [];
    for (const section of sections) {
      const members: BoardRow[] = [];
      for (const id of section.employeeIds) {
        const row = byKey.get(id);
        // A person can only stand in one place.
        if (!row) continue;
        byKey.delete(id);
        members.push(row);
      }
      if (members.length) list.push({ ...section, rows: members });
    }
    if (byKey.size)
      list.push({
        id: "rest",
        title: list.length > (open ? 1 : 0) ? "Everyone else" : null,
        tone: list.length > (open ? 1 : 0) ? "off" : undefined,
        rows: [...byKey.values()],
      });
    return list;
  }, [rows, sections, asksWho, stamps]);

  // On a narrow board the longest view starts at this schedule, or at the day
  // a tool asks about, and not in the weeks before it.
  const firstOwn = days.find((day) => day.inRange)?.date;
  const seen = markedDate ?? (days[0]?.inRange ? undefined : firstOwn);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !seen || wrap.scrollWidth <= wrap.clientWidth) return;
    const cell = wrap.querySelector<HTMLElement>(`[data-date="${seen}"]`);
    const name = wrap.querySelector<HTMLElement>(".sb-corner");
    if (!cell || !name) return;
    const left = cell.offsetLeft - name.offsetWidth;
    if (
      left < wrap.scrollLeft ||
      cell.offsetLeft + cell.offsetWidth > wrap.scrollLeft + wrap.clientWidth ||
      seen === firstOwn
    )
      wrap.scrollLeft = left;
  }, [wrapRef, seen, firstOwn, weeks]);

  // This schedule's only, like the count in the top row.
  const ownDays = days.filter((day) => day.side === null);
  const openInWindow = ownDays.length
    ? ownDays.reduce((sum, d) => sum + (coverage.get(d.date)?.open ?? 0), 0)
    : null;
  const columns = 1 + days.length + totals;
  const besideOthers = days.some((day) => day.side !== null);
  return (
    <div
      className={`sb-wrap${rows.length < 11 ? " is-few" : ""}`}
      ref={wrapRef}
      {...keyboard}
      tabIndex={-1}
      aria-label={label}
      aria-busy={busy || undefined}
      role="region"
      style={
        {
          ...(headHeight !== null ? { "--sb-head-h": `${headHeight}px` } : {}),
          "--sb-open-h": `${openRowHeight}px`,
        } as React.CSSProperties
      }
      onDragStartCapture={onDragStartCapture}
    >
      <table
        ref={tableRef}
        className={`sb-table is-w${weeks}${compact ? " is-compact" : ""}${besideOthers ? " has-schedules" : ""}${bands ? " has-bands" : ""}${sections?.length ? " has-sections" : ""}${asksWho ? " is-asking" : stamps ? " is-stamping" : ""}${rows.length < 11 ? " is-few" : ""}${focusedWeekIdx >= 0 ? " is-focus-context" : ""}`}
        data-lens={boardLens}
        aria-label={caption}
        onMouseOver={(event) => {
          const cell =
            event.target instanceof Element
              ? event.target.closest<HTMLTableCellElement>("td, th")
              : null;
          const tr = cell?.closest("tr");
          if (
            !cell ||
            !tr ||
            tr.classList.contains("sb-schedules") ||
            tr.classList.contains("sb-section")
          ) {
            setHoverCol(null);
            return;
          }
          const idx = cell.cellIndex;
          setHoverCol(idx >= 1 && idx <= days.length ? idx : null);
        }}
        onMouseLeave={() => setHoverCol(null)}
      >
        <caption className="visually-hidden">{caption}</caption>
        <colgroup>
          <col className="sb-col-name" />
          {days.map((day, index) => {
            const weekIdx = Math.floor(index / 7);
            const isContextDay =
              focusedWeekIdx >= 0 && weekIdx !== focusedWeekIdx;
            const isFocusedDay =
              focusedWeekIdx >= 0 && weekIdx === focusedWeekIdx;
            return (
              <col
                key={day.date}
                className={classes(
                  asksWho && day.date === markedDate && "sb-col-asked",
                  isContextDay && "sb-col-context",
                  isFocusedDay && "sb-col-focus",
                )}
              />
            );
          })}
          {totals > 0 && <col span={totals} className="sb-col-total" />}
        </colgroup>
        <thead ref={theadRef}>
          {besideOthers && (
            <ScheduleLabels
              days={days}
              totals={totals}
              schedules={besideSchedules}
            />
          )}
          <tr className="sb-days">
            <th className="sb-name sb-corner">{corner}</th>
            {days.map((day, index) => {
              const holiday = coverage.get(day.date)?.holiday;
              const weekIdx = Math.floor(index / 7);
              const isContextDay =
                focusedWeekIdx >= 0 && weekIdx !== focusedWeekIdx;
              const isFocusedDay =
                focusedWeekIdx >= 0 && weekIdx === focusedWeekIdx;
              const useShortLetter =
                (weeks > 2 && !isFocusedDay) || isContextDay;
              return (
                <th
                  key={day.date}
                  scope="col"
                  data-date={day.date}
                  className={classes(
                    dayClasses(days, index, day.date === markedDate),
                    day.date === today && "is-today",
                    holiday && "is-holiday",
                    isContextDay && "is-context-day",
                    isFocusedDay && "is-focused-week-day",
                  )}
                  title={[
                    dayNames[index],
                    day.date === today && "today",
                    holiday,
                    isContextDay &&
                      "Click to expand this week in Focus + Context",
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  onClick={
                    isContextDay && onFocusWeek
                      ? () => onFocusWeek(day.date)
                      : undefined
                  }
                >
                  <span className="sb-day" aria-hidden="true">
                    <span>
                      {useShortLetter
                        ? letters[day.weekday]
                        : shortWeekdays[day.weekday]}
                    </span>{" "}
                    <b>{Number(day.date.slice(8, 10))}</b>
                    {holiday && (!useShortLetter || isFocusedDay) && (
                      <small>{holiday}</small>
                    )}
                  </span>
                  <span className="visually-hidden">
                    {dayNames[index]}
                    {day.date === today && ", today"}
                    {holiday && `, ${holiday}`}
                  </span>
                </th>
              );
            })}
            {totals > 0 && (
              <>
                <th scope="col" className="sb-total is-first">
                  Hours
                </th>
                <th scope="col" className="sb-total">
                  Nights
                </th>
                <th
                  scope="col"
                  className="sb-total"
                  title="Weekend shifts"
                  aria-label="Weekend shifts"
                >
                  W&rsquo;ends
                </th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <Fragment key={group.id}>
              {group.title && (
                <tr className={`sb-section is-${group.tone}`}>
                  <th colSpan={columns} scope="rowgroup">
                    <span>
                      <b>{group.title}</b> {group.rows.length}
                    </span>
                  </th>
                </tr>
              )}
              {group.rows.map((row) => {
                const person = staff && !row.open;
                const isPicked = person && row.key === pickedId;
                // In the assign panel's preview, whoever gets a shift.
                const isGiven =
                  person && focus?.source === "assign" && incoming.has(row.key);
                const isLit = person && (litEmployees?.has(row.key) ?? false);
                return (
                  <WeekRow
                    key={row.key}
                    row={row}
                    beside={beside.get(row.key)}
                    incoming={incoming.get(row.key)}
                    leaving={leaving.get(row.key)}
                    employee={person ? employeesById.get(row.key) : undefined}
                    metrics={person ? metrics?.get(row.key) : undefined}
                    projected={person ? projected?.get(row.key) : undefined}
                    selectedId={
                      selectedId &&
                      row.weekItems.some((a) => a.id === selectedId)
                        ? selectedId
                        : ""
                    }
                    multiSelected={
                      multiSelectedIds.size > 0 &&
                      row.weekItems.some((a) => multiSelectedIds.has(a.id))
                        ? multiSelectedIds
                        : undefined
                    }
                    dimmed={
                      person && (litEmployees ? !isLit : group.tone === "off")
                    }
                    picked={isPicked}
                    lit={(isLit || isGiven) && !isPicked}
                    tone={person ? group.tone : undefined}
                    dropStatus={
                      dragging && staff && dropStatuses
                        ? (dropStatuses.get(row.key) ?? "blocked")
                        : undefined
                    }
                    openInWindow={row.open ? openInWindow : null}
                    shared={shared}
                  />
                );
              })}
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <FilledRows
            days={days}
            weeks={weeks}
            totals={totals}
            coverage={coverage}
            byTime={bands}
            markedDate={markedDate}
            markedPeriod={focus?.period}
            onOpenGap={onOpenGap}
            onOpenShift={onOpenShift}
          />
        </tfoot>
      </table>
    </div>
  );
}

/** What the board's colors and patterns mean. */
export function TimeLegend({ staff }: { staff: boolean }) {
  return (
    <ul className="sb-legend" aria-label="What the colors mean">
      <li>
        <i className="tod-swatch tod-day" aria-hidden="true" /> Day
      </li>
      <li>
        <i className="tod-swatch tod-evening" aria-hidden="true" /> Evening
      </li>
      <li>
        <i className="tod-swatch tod-night" aria-hidden="true" /> Night
      </li>
      <li>
        <i className="tod-swatch is-open" aria-hidden="true" /> Open
      </li>
      {staff && (
        <>
          <li>
            <i className="tod-swatch hatch-off" aria-hidden="true" /> Time off
          </li>
          <li>
            <i className="tod-swatch hatch-asked" aria-hidden="true" /> Asked
            off
          </li>
        </>
      )}
    </ul>
  );
}
