import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Link } from "react-router";
import { LoadingLine } from "../components/LoadingLine";
import { RecordStatusTag } from "../components/RecordStatusTag";
import {
  positionRestrictions,
  templateRestrictions,
} from "../components/restrictionTargets";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useLocalToday } from "../hooks/useLocalToday";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { onAppEvent } from "../lib/appEvents";
import { loadSchedulingEntries, upcomingEntries } from "../lib/availabilityPto";
import { weekSpanLabel } from "../lib/board";
import { formatHours } from "../lib/duration";
import {
  archiveRestriction,
  createRestriction,
  employeeData,
  getEmployee,
  listRestrictions,
  restrictionData,
  updateEmployee,
  updateRestriction,
  type Employee,
  type EmployeeData,
} from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import { isActive } from "../lib/records";
import {
  listEmployeeAssignments,
  scheduleHref,
  type Schedule,
} from "../lib/schedules";
import { getSetSchedule } from "../lib/setSchedules";
import type { Position } from "../lib/positionsCoverage";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { Popover } from "../Popover";
import { LoadError, RecordFeedback, SaveStatusPill } from "../RecordControls";
import { EmployeeRestrictions } from "./EmployeeRestrictions";
import { EmployeeShifts } from "./EmployeeShifts";
import {
  changeButtonId,
  factEditors,
  factTitles,
  isPanelFact,
  type Fact,
  type RecordFact,
} from "./facts";
import { FactForm, FactRow } from "./FactRow";
import { ImportNames } from "./ImportNames";
import { employeeError, minimumForSchedule } from "./personRules";
import { scheduleStats } from "./scheduleStats";
import { ScheduleStrip } from "./ScheduleStrip";
import {
  availabilitySentence,
  blockedSentences,
  holidaySentence,
  hoursSentence,
  nameSentence,
  prefersSentence,
  setScheduleSentences,
  statsSentence,
  timeOffSentence,
  weekendSentence,
  worksSentence,
} from "./sentences";
import { SetScheduleSection } from "./SetScheduleSection";
import { UsualWeek } from "./UsualWeek";
import {
  bandRule,
  hoursRule,
  matrixCell,
  sameRule,
  SHORT_DAY,
  WHOLE_DAY,
  type Band,
  type Rule,
} from "./restrictionWeek";
import { weekdayLabels } from "../lib/calendar";

type ListQuery<T> = ReturnType<typeof useCommandQuery<readonly T[]>>;

export interface PersonSheetHandle {
  /** Saves the open fact. False when it could not be saved. */
  save: () => Promise<boolean>;
  /** Closes the open fact and drops what was typed. */
  reset: () => void;
}

/** One person: their part of the schedule, then every fact in plain words. */
export function PersonSheet({
  ref,
  employee,
  label,
  headingRef,
  schedule,
  minutes,
  templates,
  positions,
  workweekStart = "sunday",
  opened,
  showShifts,
  edits,
  busy,
  notice,
  menu,
  onDirtyChange,
  onLeave,
  onEmployee,
  onBack,
}: {
  ref: Ref<PersonSheetHandle>;
  employee: Employee;
  /** Their name, told apart from anyone with the same one. */
  label: string;
  headingRef: Ref<HTMLHeadingElement>;
  /** The schedule people are planned in; undefined while it is not known. */
  schedule: Schedule | null | undefined;
  /** Their paid minutes in the schedule. Null while they are not known. */
  minutes: number | null;
  /** All of them, for the names in the facts. */
  templates: ListQuery<ShiftTemplate>;
  positions: ListQuery<Position>;
  workweekStart?: Weekday;
  /** The fact a link asked for. */
  opened: Fact | null;
  showShifts: boolean;
  /** Guards the restriction and set schedule editors. */
  edits: DraftSwitch;
  /** A change to the whole record is running. */
  busy: boolean;
  /** The outcome of such a change. */
  notice: ReactNode;
  /** What the ⋯ menu offers. */
  menu: ReactNode;
  onDirtyChange: (dirty: boolean) => void;
  /** Asks about unsaved edits before the action, when there are any. */
  onLeave: (action: () => void) => void;
  onEmployee: (employee: Employee) => void;
  onBack: () => void;
}) {
  const sheetId = useId();
  const shiftsId = useId();
  const archived = employee.archived_at !== null;
  const [open, setOpen] = useState<Fact | null>(archived ? null : opened);
  const [patch, setPatch] = useState<Partial<EmployeeData>>({});
  /** The fact the last message is about. */
  const [saved, setSaved] = useState<RecordFact | null>(null);
  const [allShifts, setAllShifts] = useState(showShifts);
  const mutation = useRecordMutation();
  const weekMutation = useRecordMutation();
  const quickMutation = useRecordMutation();
  const focusAfterRender = useFocusAfterRender();
  const editor = useRef<HTMLDivElement>(null);
  const shiftsPanel = useRef<HTMLElement>(null);
  const today = useLocalToday();

  const record = useMemo(() => employeeData(employee), [employee]);
  const data = useMemo(() => ({ ...record, ...patch }), [record, patch]);
  const dirty = JSON.stringify(data) !== JSON.stringify(record);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const id = employee.id;
  const assigned = useCommandQuery(
    schedule ? JSON.stringify([schedule.id, schedule.revision, id]) : null,
    () => listEmployeeAssignments(schedule!, id),
  );
  const rules = useCommandQuery(id, () => listRestrictions(id, "current"));
  const shiftBlocks = useCommandQuery(id, () =>
    templateRestrictions.list(id, "current"),
  );
  const positionBlocks = useCommandQuery(id, () =>
    positionRestrictions.list(id, "current"),
  );
  const setSchedule = useCommandQuery(id, () => getSetSchedule(id));
  const upcoming = useCommandQuery(id + today, () =>
    upcomingEntries(id, today),
  );
  const timeOff = useAsyncQuery(
    schedule ? [id, schedule.start_date, schedule.end_date].join() : null,
    () =>
      loadSchedulingEntries({
        employee_id: id,
        filter: "active",
        start_date: schedule!.start_date,
        end_date: schedule!.end_date,
        omit_notes: true,
      }),
  );
  const reloads = [
    assigned.reload,
    rules.reload,
    shiftBlocks.reload,
    positionBlocks.reload,
    setSchedule.reload,
    upcoming.reload,
    timeOff.reload,
  ];
  const reloadFacts = useRef(() => {});
  useEffect(() => {
    reloadFacts.current = () => reloads.forEach((reload) => reload());
  });
  // The panels below save restrictions and set schedules on their own.
  useEffect(() => onAppEvent("data-changed", () => reloadFacts.current()), []);

  function show(fact: Fact) {
    onLeave(() => {
      setPatch({});
      mutation.setFeedback(null);
      setOpen(fact);
      focusAfterRender(() => {
        const box = editor.current;
        return isPanelFact(fact)
          ? box
          : (box?.querySelector<HTMLElement>(
              "[aria-pressed='true'], input, textarea",
            ) ?? box);
      });
    });
  }
  function close() {
    const fact = open;
    setPatch({});
    setOpen(null);
    if (fact)
      focusAfterRender(() =>
        document.getElementById(changeButtonId(sheetId, fact)),
      );
  }
  async function save(): Promise<boolean> {
    if (!open || isPanelFact(open)) return !dirty;
    if (!dirty) {
      close();
      return true;
    }
    setSaved(open);
    const problem = employeeError(data);
    if (problem) {
      mutation.setFeedback({ message: problem, stale: false, failed: true });
      return false;
    }
    const result = await mutation.run(() => updateEmployee(employee, data), {
      success: `${factTitles[open]} saved.`,
      onSuccess: (next) => {
        onEmployee(next);
        close();
      },
    });
    return result?.status === "success" || result?.status === "no_change";
  }
  useImperativeHandle(ref, () => ({
    save,
    reset: () => {
      setPatch({});
      setOpen(null);
      mutation.setFeedback(null);
    },
  }));
  /** Someone else saved first. Takes their version and keeps this edit. */
  function keepEdit() {
    void mutation.run(() => getEmployee(id), {
      success:
        "This is the latest version, with your change still open. Save again to keep it.",
      onSuccess: onEmployee,
    });
  }

  const shifts = assigned.stale ? null : assigned.data;
  const stats = useMemo(
    () => (shifts ? scheduleStats(shifts) : null),
    [shifts],
  );
  const span = schedule
    ? weekSpanLabel(schedule.start_date, schedule.end_date)
    : "";
  const minimum = schedule ? minimumForSchedule(employee, schedule) : null;
  const standing = (() => {
    if (!schedule || minutes === null) return null;
    if (minimum === null || !isActive(employee))
      return { short: false, text: `${formatHours(minutes)} in this schedule` };
    if ("shifts" in minimum) {
      if (!stats) return null;
      const missing = minimum.shifts - stats.shifts;
      return missing > 0
        ? {
            short: true,
            text: `${missing} ${missing === 1 ? "shift" : "shifts"} short in this schedule`,
          }
        : { short: false, text: "Minimum met in this schedule" };
    }
    const missing = minimum.minutes - minutes;
    return missing > 0
      ? { short: true, text: `${formatHours(missing)} short in this schedule` }
      : { short: false, text: "Minimum met in this schedule" };
  })();

  const blocked =
    rules.data && shiftBlocks.data && positionBlocks.data
      ? blockedSentences(
          rules.data.filter(isActive),
          shiftBlocks.data.filter(isActive).map((block) => ({
            id: block.shift_template_id,
            list: templates.data,
          })),
          positionBlocks.data.filter(isActive).map((block) => ({
            id: block.shift_position_id,
            list: positions.data,
          })),
        )
      : null;
  // Names read before stay in use when reading them again fails.
  const templatesError = templates.data ? "" : templates.error;
  const positionsError = positions.data ? "" : positions.error;
  function reloadNames() {
    templates.reload();
    positions.reload();
  }
  const blockedError =
    rules.error ||
    shiftBlocks.error ||
    positionBlocks.error ||
    (shiftBlocks.data?.some(isActive) && templatesError) ||
    (positionBlocks.data?.some(isActive) && positionsError);
  const setError = setSchedule.error || templatesError;
  const setLines =
    setSchedule.data && templates.data
      ? setScheduleSentences(setSchedule.data, templates.data)
      : null;
  const more = (upcoming.data?.[0]?.total ?? 0) - (upcoming.data?.length ?? 0);
  const timeOffHref = `/availability-pto?employee=${encodeURIComponent(id)}`;
  const nextShift =
    shifts?.find((shift) => shift.schedule_date >= today) ?? shifts?.[0];

  function toggleWholeRule(
    rule: Rule,
    removedLabel: string,
    blockedLabel: string,
  ) {
    if (archived || weekMutation.busy || !rules.data) return;
    const activeRules = rules.data.filter(isActive);
    const existing = activeRules.find((r) => sameRule(r, rule));
    const inactive = rules.data.find(
      (r) => !isActive(r) && !r.archived_at && sameRule(r, rule),
    );
    if (existing) {
      void weekMutation.run(
        () =>
          existing.notes
            ? updateRestriction(existing, {
                ...restrictionData(existing),
                active_status: "inactive",
              })
            : archiveRestriction(existing),
        {
          success: removedLabel,
          onSuccess: () => rules.reload(),
        },
      );
      return;
    }
    void weekMutation.run(
      () =>
        inactive
          ? updateRestriction(inactive, {
              ...restrictionData(inactive),
              active_status: "active",
            })
          : createRestriction(employee.id, {
              ...rule,
              active_status: "active",
              notes: null,
            }),
      {
        success: blockedLabel,
        onSuccess: () => rules.reload(),
      },
    );
  }

  function toggleUsualWeekDay(weekday: Weekday) {
    toggleWholeRule(
      hoursRule(weekday, WHOLE_DAY),
      `Allowed all of ${weekdayLabels[weekday]}.`,
      `Blocked all of ${weekdayLabels[weekday]}.`,
    );
  }

  function toggleUsualWeekBand(band: Band) {
    toggleWholeRule(
      bandRule(band),
      `Allowed all ${band.label} shifts.`,
      `Blocked all ${band.label} shifts.`,
    );
  }

  const quickCaps = [
    ["can_work_day_shift", "Day", "day shifts"],
    ["can_work_evening_shift", "Eve", "evening shifts"],
    ["can_work_night_shift", "Night", "night shifts"],
    ["can_work_weekends", "Wknd", "weekends"],
    ["can_work_holidays", "Hol", "holidays"],
    ["can_work_ortho_or", "OR", "ORTHO & OR"],
  ] as const;

  function quickToggleCap(field: (typeof quickCaps)[number][0], noun: string) {
    if (archived || busy || dirty || quickMutation.busy) return;
    const nextVal = !record[field];
    const nextData: EmployeeData = { ...record, [field]: nextVal };
    setSaved("works");
    void quickMutation.run(() => updateEmployee(employee, nextData), {
      success: `${nextVal ? "Enabled" : "Disabled"} ${noun}.`,
      onSuccess: onEmployee,
    });
  }

  function toggleUsualWeekCell(weekday: Weekday, band: Band) {
    if (archived || weekMutation.busy || !rules.data) return;
    const activeRules = rules.data.filter(isActive);
    const cell = matrixCell(
      activeRules,
      templates.data?.filter(isActive) ?? [],
      weekday,
      band,
    );
    const rule = hoursRule(weekday, band);
    const inactive = rules.data.find(
      (r) => !isActive(r) && !r.archived_at && sameRule(r, rule),
    );
    const slot = `${SHORT_DAY[weekday]} ${band.name}`;
    // Guard against silently deleting a whole-band or whole-day rule when
    // toggling a single weekday cell.
    if (cell.own && cell.wide) {
      weekMutation.setFeedback({
        message: `${slot} is blocked by a broader rule (${cell.blockedBy || "all-day or whole-band block"}). Edit it under “Never works” below.`,
        stale: false,
        failed: false,
      });
      return;
    }
    if (cell.own) {
      const target = cell.own;
      void weekMutation.run(
        () =>
          target.notes
            ? updateRestriction(target, {
                ...restrictionData(target),
                active_status: "inactive",
              })
            : archiveRestriction(target),
        {
          success: `Allowed ${slot}.`,
          onSuccess: () => rules.reload(),
        },
      );
      return;
    }
    void weekMutation.run(
      () =>
        inactive
          ? updateRestriction(inactive, {
              ...restrictionData(inactive),
              active_status: "active",
            })
          : createRestriction(employee.id, {
              ...rule,
              active_status: "active",
              notes: null,
            }),
      {
        success: `Blocked ${slot}.`,
        onSuccess: () => rules.reload(),
      },
    );
  }

  const changeButton = (fact: Fact) =>
    archived ? null : (
      <button
        id={changeButtonId(sheetId, fact)}
        type="button"
        className="btn-link"
        aria-label={`Change ${factTitles[fact].toLowerCase()}`}
        disabled={busy}
        onClick={() => show(fact)}
      >
        Change
      </button>
    );

  /** A fact of the record itself: its sentence, or its editor. */
  function recordFact(fact: RecordFact, sentence: ReactNode) {
    const Editor = factEditors[fact];
    if (open !== fact)
      return (
        <FactRow
          title={factTitles[fact]}
          action={
            <>
              {saved === fact && (
                <SaveStatusPill dirty={false} feedback={mutation.feedback} />
              )}
              {changeButton(fact)}
            </>
          }
        >
          {sentence}
        </FactRow>
      );
    return (
      <FactRow title={factTitles[fact]}>
        <div ref={editor} tabIndex={-1}>
          <FactForm
            title={`${factTitles[fact]} of ${label}`}
            dirty={dirty}
            busy={mutation.busy}
            onSave={() => void save()}
            onCancel={() => {
              mutation.setFeedback(null);
              close();
            }}
          >
            <RecordFeedback
              feedback={mutation.feedback}
              busy={mutation.busy}
              onReload={keepEdit}
              reloadLabel="Load the latest version and keep my change"
            />
            <Editor
              data={data}
              disabled={mutation.busy}
              change={(next) => {
                setPatch((current) => ({ ...current, ...next }));
                if (mutation.feedback && !mutation.feedback.stale)
                  mutation.setFeedback(null);
              }}
            />
            {fact === "name" && (
              <fieldset className="person-import-names">
                <ImportNames employeeId={id} />
              </fieldset>
            )}
          </FactForm>
        </div>
      </FactRow>
    );
  }

  /** A fact kept in records of its own, with an editor that saves itself. */
  function panelFact(fact: "never" | "set", sentence: ReactNode) {
    const title = factTitles[fact];
    if (open !== fact)
      return (
        <FactRow title={title} action={changeButton(fact)}>
          {sentence}
        </FactRow>
      );
    return (
      <div className="person-fact is-panel">
        {/* The set schedule has the same words as its own heading. */}
        <dt className={fact === "set" ? "visually-hidden" : undefined}>
          {title}
        </dt>
        <dd>
          <div
            ref={editor}
            className="person-panel"
            role="group"
            aria-label={`${title} for ${label}`}
            tabIndex={-1}
          >
            {fact === "never" ? (
              <EmployeeRestrictions
                employee={employee}
                edits={edits}
                workweekStart={workweekStart}
                hideMatrix
              />
            ) : (
              <SetScheduleSection
                employee={employee}
                edits={edits}
                workweekStart={workweekStart}
              />
            )}
            <div className="person-form-actions">
              <button
                type="button"
                className="btn"
                onClick={() => edits.change(close)}
              >
                Close
              </button>
            </div>
          </div>
        </dd>
      </div>
    );
  }

  return (
    <article className="person" aria-labelledby={`${sheetId}-name`}>
      <header className="person-head">
        <button
          type="button"
          className="btn btn-quiet person-back"
          onClick={() => onLeave(onBack)}
        >
          ← All people
        </button>
        <h2 id={`${sheetId}-name`} ref={headingRef} tabIndex={-1}>
          {label}
        </h2>
        <RecordStatusTag record={employee} />
        <span className="push" />
        {schedule && (
          <Link
            className="btn"
            to={
              scheduleHref(schedule.id) +
              (nextShift
                ? `&assignment=${encodeURIComponent(nextShift.id)}`
                : "")
            }
          >
            See on the board
          </Link>
        )}
        <Popover
          label="⋯"
          ariaLabel={`More for ${label}`}
          title="More"
          disabled={busy}
          panelLabel={`More for ${label}`}
          panelClassName="person-menu"
        >
          {menu}
        </Popover>
      </header>
      {notice}
      {archived && (
        <p className="notice">
          Archived people can’t be changed or scheduled. Past schedules keep
          their copy.
        </p>
      )}
      <UsualWeek
        data={data}
        shifts={shifts}
        rules={rules.data?.filter(isActive) ?? null}
        templates={templates.data?.filter(isActive) ?? []}
        workweekStart={workweekStart}
        busy={busy || weekMutation.busy}
        feedback={weekMutation.feedback}
        onClearFeedback={() => weekMutation.setFeedback(null)}
        onOpenNeverWorks={archived ? undefined : () => show("never")}
        onToggleCell={archived ? undefined : toggleUsualWeekCell}
        onToggleDay={archived ? undefined : toggleUsualWeekDay}
        onToggleBand={archived ? undefined : toggleUsualWeekBand}
        caption={
          schedule
            ? `shifts on each day, ${span}`
            : schedule === null
              ? "no schedule yet, so only what they can work"
              : "what they can work"
        }
      />
      <h3 className="person-section-head">Hours &amp; eligibility</h3>
      <dl className="person-facts">
        {recordFact(
          "hours",
          <>
            {hoursSentence(record)}
            {standing && (
              <>
                {". "}
                <span className={standing.short ? "is-short" : undefined}>
                  {standing.text}
                </span>
              </>
            )}
          </>,
        )}
        {recordFact(
          "works",
          <div className="person-works-inline">
            <span>{worksSentence(record)}</span>
            {!archived && (
              <div
                className="pill-row person-cap-pills"
                role="group"
                aria-label={`Quick eligibility toggles for ${label}`}
              >
                {quickCaps.map(([field, short, noun]) => (
                  <button
                    key={field}
                    type="button"
                    className="pill"
                    aria-pressed={record[field]}
                    disabled={busy || dirty || quickMutation.busy}
                    title={`Toggle ${noun}`}
                    onClick={() => quickToggleCap(field, noun)}
                  >
                    {short}
                  </button>
                ))}
                {saved === "works" && (
                  <SaveStatusPill
                    dirty={false}
                    feedback={quickMutation.feedback}
                  />
                )}
              </div>
            )}
          </div>,
        )}
        {recordFact("prefers", prefersSentence(record))}
        {recordFact("weekends", weekendSentence(record, today))}
        {recordFact("holidays", holidaySentence(record))}
      </dl>
      <h3 className="person-section-head">Rules, patterns &amp; time off</h3>
      <dl className="person-facts">
        {panelFact(
          "never",
          blockedError ? (
            <LoadError
              message={blockedError}
              onRetry={() => {
                reloadFacts.current();
                reloadNames();
              }}
            />
          ) : blocked ? (
            <Lines lines={blocked} none="Nothing is blocked" />
          ) : (
            <LoadingLine text="Loading restrictions…" />
          ),
        )}
        {panelFact(
          "set",
          setError ? (
            <LoadError
              message={setError}
              onRetry={() => {
                setSchedule.reload();
                reloadNames();
              }}
            />
          ) : setLines ? (
            <Lines lines={setLines} none="No set schedule" />
          ) : (
            <LoadingLine text="Loading set schedule…" />
          ),
        )}
        {recordFact("availability", availabilitySentence(record))}
        <FactRow
          title="Time off"
          action={
            <Link
              to={timeOffHref}
              className="btn-link"
              aria-label={`${archived ? "See" : "Change"} time off for ${label}`}
            >
              {archived ? "See" : "Change"}
            </Link>
          }
        >
          {upcoming.error ? (
            <LoadError message={upcoming.error} onRetry={upcoming.reload} />
          ) : upcoming.data ? (
            <>
              <Lines
                lines={upcoming.data.map(timeOffSentence)}
                none="Nothing coming up"
              />
              {more > 0 && (
                <Link to={timeOffHref}>{more} more on the Time off page</Link>
              )}
            </>
          ) : (
            <LoadingLine text="Loading time off…" />
          )}
        </FactRow>
      </dl>
      {schedule && (
        <>
          <h3 className="person-section-head">
            Current schedule &amp; profile
          </h3>
          {assigned.error && (
            <LoadError message={assigned.error} onRetry={assigned.reload} />
          )}
          {timeOff.error && (
            <LoadError message={timeOff.error} onRetry={timeOff.reload} />
          )}
          <ScheduleStrip
            schedule={schedule}
            shifts={shifts}
            timeOff={timeOff.data}
            workweekStart={workweekStart}
          />
        </>
      )}
      {!schedule && <h3 className="person-section-head">Profile</h3>}
      <dl className="person-facts">
        {schedule && (
          <FactRow
            title="This schedule"
            action={
              stats && stats.shifts > 0 ? (
                <button
                  type="button"
                  className="btn-link"
                  aria-expanded={allShifts}
                  aria-controls={shiftsId}
                  onClick={() => {
                    setAllShifts(!allShifts);
                    if (!allShifts)
                      focusAfterRender(() => {
                        shiftsPanel.current?.scrollIntoView({
                          block: "nearest",
                        });
                        return null;
                      });
                  }}
                >
                  {allShifts ? "Hide shifts" : "List shifts"}
                </button>
              ) : null
            }
          >
            {stats ? statsSentence(stats) : assigned.error ? "Not known" : "…"}
          </FactRow>
        )}
        {allShifts && schedule && shifts && shifts.length > 0 && (
          <div className="person-fact is-panel">
            <dt className="visually-hidden">Shifts</dt>
            <dd id={shiftsId} ref={shiftsPanel} className="employee-schedule">
              <EmployeeShifts
                schedule={schedule}
                shifts={shifts}
                minutes={minutes ?? 0}
                loading={false}
              />
            </dd>
          </div>
        )}
        {recordFact(
          "notes",
          record.notes ? (
            <span className="person-notes">{record.notes}</span>
          ) : (
            "No notes"
          ),
        )}
        {recordFact("name", nameSentence(record))}
        {recordFact(
          "status",
          archived
            ? "Archived"
            : isActive(employee)
              ? "Active, included in new schedules"
              : "Inactive, left out of new schedules",
        )}
      </dl>
    </article>
  );
}

function Lines({ lines, none }: { lines: readonly string[]; none: string }) {
  return lines.length ? (
    <>
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </>
  ) : (
    none
  );
}
