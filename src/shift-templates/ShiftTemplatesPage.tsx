import {
  Activity,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useSearchParams } from "react-router";
import {
  DirtyPageGuard,
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
  RecordStatusConfirmation,
  SaveStatusPill,
} from "../RecordControls";
import { CircadianDial, type DialSlice } from "../components/CircadianDial";
import { RestrictionsPanel } from "../components/RestrictionsPanel";
import { templateRestrictions } from "../components/restrictionTargets";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useNamedRecords } from "../hooks/useNamedRecords";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import type { MutationOptions } from "../hooks/useRecordMutation";
import { useRecordSwitch } from "../hooks/useRecordSwitch";
import { announce, useAnnouncement } from "../lib/announce";
import { emitAppEvent } from "../lib/appEvents";
import { formatHours } from "../lib/duration";
import { minutesClock } from "../lib/localTime";
import { isActive } from "../lib/records";
import { plural } from "../lib/text";
import {
  archiveShiftTemplate,
  getShiftTemplate,
  listShiftTemplates,
  templateData,
  updateShiftTemplate,
  type ShiftTemplate,
  type ShiftTemplateData,
} from "../lib/shiftTemplates";
import { TIMES_OF_DAY, timeOfDayTitle } from "../lib/timeOfDay";
import { AddShift } from "./AddShift";
import { ShiftEditor } from "./ShiftEditor";
import { ShiftLane } from "./ShiftLane";
import {
  axisFor,
  axisPercent,
  overlapMinutes,
  renameForTimes,
  shiftGroup,
  shiftSpan,
  shiftTitle,
  stepTimes,
  timesText,
  uncoveredHours,
  type ShiftTimes,
} from "./shiftDraft";
import { loadWeeklyUsage } from "./shiftUsage";
import { usePaidTime } from "./usePaidTime";

interface OpenShift {
  readonly row: ShiftTemplate;
  readonly data: ShiftTemplateData;
  /** The last whole times that could be used. The bar and the name follow
   * these, so neither jumps while a time is being typed. */
  readonly drawn: ShiftTimes;
  /** A time is still being typed, so it can't be called wrong yet. */
  readonly typing: boolean;
}
const timesOf = ({ start_time, end_time }: ShiftTimes): ShiftTimes => ({
  start_time,
  end_time,
});
const openShift = (row: ShiftTemplate): OpenShift => ({
  row,
  data: templateData(row),
  drawn: timesOf(row),
  typing: false,
});
/** Lets the bar and the name follow the times as they are now. */
function settled(open: OpenShift): OpenShift {
  const { data } = open;
  const done = { ...open, typing: false };
  if (!shiftSpan(data) || timesText(data) === timesText(open.drawn))
    return done;
  const drawn = timesOf(data);
  return {
    ...done,
    data: { ...data, name: renameForTimes(data.name, open.drawn, drawn) },
    drawn,
  };
}
function withTimes(
  open: OpenShift,
  times: Partial<ShiftTimes>,
  whole = true,
): OpenShift {
  const next = { ...open, data: { ...open.data, ...times }, typing: true };
  return whole ? settled(next) : next;
}

const noTimes: ShiftTimes = { start_time: "", end_time: "" };
/** Marks every two hours from 0700 to 0700. */
const hours = Array.from({ length: 13 }, (_, index) => (7 + index * 2) * 60);

function byClock(a: ShiftTemplate, b: ShiftTemplate) {
  const [one, two] = [shiftSpan(a), shiftSpan(b)];
  return (
    (one?.start ?? 0) - (two?.start ?? 0) ||
    (one?.end ?? 0) - (two?.end ?? 0) ||
    a.name.localeCompare(b.name)
  );
}

export function ShiftTemplates() {
  const [params] = useSearchParams();
  const employeeParam = params.get("employee");
  const [view, setView] = useState<"shifts" | "restrictions">(() =>
    employeeParam ? "restrictions" : "shifts",
  );
  const [seenEmployee, setSeenEmployee] = useState(employeeParam);
  if (employeeParam !== seenEmployee) {
    setSeenEmployee(employeeParam);
    if (employeeParam) setView("restrictions");
  }
  const restrictions = useDraftSwitch();
  const [search, setSearch] = useState("");
  const [withArchived, setWithArchived] = useState(false);
  const [showDial, setShowDial] = useState(false);
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<OpenShift | null>(null);
  const [frozenAxis, setFrozenAxis] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: ShiftTemplate }
    | {
        kind: "inactive";
        row: ShiftTemplate;
        data: ShiftTemplateData;
        options: MutationOptions<ShiftTemplate>;
      }
    | null
  >(null);

  // Bumped after each change here. The rows stay while they load again.
  const [version, setVersion] = useState(0);
  const list = useCommandQuery(`shifts:${version}`, () =>
    listShiftTemplates("current"),
  );
  const archived = useCommandQuery(
    withArchived ? `archived:${version}` : null,
    () => listShiftTemplates("archived"),
  );
  const usage = useAsyncQuery(`usage:${version}`, loadWeeklyUsage);
  function refresh() {
    setVersion((v) => v + 1);
  }
  useOtherScreenChanges(refresh);
  const usedBy = usage.error ? null : usage.data;
  const neededBy = (row: ShiftTemplate) =>
    usedBy ? (usedBy.shifts.get(row.id) ?? null) : undefined;
  const loading = view === "shifts" && !list.data && !list.error;
  useAnnouncement(loading ? "Loading shifts…" : null);

  const dirty =
    open !== null &&
    open.row.archived_at === null &&
    JSON.stringify(open.data) !== JSON.stringify(templateData(open.row));
  const anyDirty = dirty || restrictions.dirty;
  useEffect(() => {
    emitAppEvent("setup-dirty", { key: "shifts", dirty: anyDirty });
    return () => emitAppEvent("setup-dirty", { key: "shifts", dirty: false });
  }, [anyDirty]);
  const paid = usePaidTime(
    open && (open.typing || shiftSpan(open.data)) ? open.drawn : noTimes,
  );
  const lanes = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusLane = (id: string, onlyIfLost: boolean) =>
    focusAfterRender(
      () => lanes.current?.querySelector<HTMLElement>(`[data-shift="${id}"]`),
      onlyIfLost,
    );
  const {
    busy,
    feedback,
    run,
    listHeading,
    formRef,
    switchDialog,
    requestSwitch,
    saveOptions,
    archiveOptions,
  } = useRecordSwitch<ShiftTemplate>({
    current: open?.row,
    dirty,
    open: (row) => {
      if (!row) return;
      if (row.id !== open?.row.id) setMore(false);
      setOpen(openShift(row));
      // Save and Put back go away with the changes.
      focusLane(row.id, true);
    },
    close: () => setOpen(null),
    refresh,
  });
  // The options of a save, with focus back on Save when it fails.
  const saving = (message: string): MutationOptions<ShiftTemplate> => ({
    ...saveOptions(message),
    onFailure: () =>
      focusAfterRender(
        () => formRef.current?.querySelector<HTMLElement>("[type=submit]"),
        true,
      ),
  });

  // The open shift may be newer than the list that is still loading, or older
  // than one that just arrived.
  const inList = open && list.data?.find((row) => row.id === open.row.id);
  if (open && inList && inList.revision > open.row.revision && !dirty && !busy)
    setOpen(openShift(inList));
  const openRow = open?.row;
  const rows = useMemo(() => {
    if (!list.data || !openRow || openRow.archived_at !== null)
      return list.data;
    const others = list.data.filter((row) => row.id !== openRow.id);
    const listed = list.data.find((row) => row.id === openRow.id);
    return [
      ...others,
      listed && listed.revision > openRow.revision ? listed : openRow,
    ];
  }, [list.data, openRow]);
  const found = useNamedRecords(rows, "all", search);
  const groups = useMemo(() => {
    const names = new Set(found?.map((row) => row.id));
    const shown = (rows ?? [])
      .filter((row) => names.has(row.id) || row.id === openRow?.id)
      .sort(byClock);
    return TIMES_OF_DAY.map((time) => ({
      time,
      rows: shown.filter((row) => shiftGroup(row) === time),
    })).filter((group) => group.rows.length > 0);
  }, [rows, found, openRow?.id]);
  const oldRows = withArchived ? (archived.data ?? []) : [];
  const foundOld = useNamedRecords(
    withArchived ? archived.data : null,
    "all",
    search,
  );
  const shownOld = oldRows
    .filter((row) => foundOld?.includes(row) || row.id === openRow?.id)
    .sort(byClock);
  const showingArchived = withArchived && archived.data !== null;
  // The whole day at a glance, whatever is searched for.
  const day = useMemo(() => {
    if (!rows) return null;
    const active = rows.filter(isActive);
    return {
      total: rows.length,
      active: active.length,
      gaps: uncoveredHours(active),
      overlap: overlapMinutes(active),
    };
  }, [rows]);
  const dialSlices = useMemo<readonly DialSlice[]>(() => {
    if (!rows) return [];
    return rows
      .filter((r) => isActive(r) || r.id === open?.row.id)
      .flatMap((row) => {
        const isSelected = open?.row.id === row.id;
        const times = isSelected ? open.drawn : row;
        const span = shiftSpan(times);
        if (!span) return [];
        const category = shiftGroup(
          isSelected ? { ...row, ...open.data } : row,
        );
        return [
          {
            id: row.id,
            label: shiftTitle(row),
            startMin: span.start,
            endMin: span.end,
            category,
            paidMinutes:
              isSelected && timesText(open.drawn) !== timesText(row)
                ? (paid?.paid_minutes ?? row.paid_minutes)
                : row.paid_minutes,
            selected: isSelected,
          },
        ];
      });
  }, [rows, open, paid]);
  const drawn = open?.drawn;
  const wanted = axisFor(
    [...(rows ?? []), ...oldRows, ...(drawn ? [drawn] : [])].map(shiftSpan),
  );
  const computedAxis = useMemo(
    () => ({ start: wanted.start, end: wanted.end }),
    [wanted.start, wanted.end],
  );
  const axis = frozenAxis ?? computedAxis;
  const lines = {
    "--first-line": `${axisPercent(7 * 60, axis)}%`,
    "--next-line": `${axisPercent(11 * 60, axis)}%`,
  } as CSSProperties;

  function step(end: keyof ShiftTimes, direction: 1 | -1) {
    if (busy) return;
    setOpen((now) => {
      if (!now) return now;
      const times = stepTimes(now.drawn, end, direction);
      return times === now.drawn ? now : withTimes(now, times);
    });
  }
  function select(row: ShiftTemplate) {
    if (!busy) requestSwitch({ kind: "row", row });
  }
  // Stable handlers let memo(ShiftLane) skip the lanes that didn't change.
  const latest = useRef({ step, select });
  useEffect(() => {
    latest.current = { step, select };
  });
  const onSelect = useCallback(
    (row: ShiftTemplate) => latest.current.select(row),
    [],
  );
  const onStep = useCallback(
    (end: keyof ShiftTimes, direction: 1 | -1) =>
      latest.current.step(end, direction),
    [],
  );
  const onDragTimes = useCallback((times: Partial<ShiftTimes>) => {
    setOpen((now) =>
      now && !now.row.archived_at ? withTimes(now, times) : now,
    );
  }, []);
  const latestAxis = useRef(computedAxis);
  useEffect(() => {
    latestAxis.current = computedAxis;
  });
  const onDragActiveChange = useCallback((active: boolean) => {
    setFrozenAxis(active ? latestAxis.current : null);
  }, []);

  function save() {
    if (!open) return;
    const { row, data } = settled(open);
    if (row.active_status === "active" && data.active_status === "inactive")
      setConfirmation({
        kind: "inactive",
        row,
        data,
        options: saving("Shift made inactive"),
      });
    else void run(() => updateShiftTemplate(row, data), saving("Shift saved"));
  }
  async function confirm() {
    if (!confirmation) return;
    const { row } = confirmation;
    if (confirmation.kind === "archive")
      await run(() => archiveShiftTemplate(row), {
        ...archiveOptions(`${shiftTitle(row)} archived`),
        onFailure: () => focusLane(row.id, true),
      });
    else
      await run(
        () => updateShiftTemplate(row, confirmation.data),
        confirmation.options,
      );
    setConfirmation(null);
  }
  function reloadSelected() {
    if (open)
      void run(
        () => getShiftTemplate(open.row.id),
        saving("Loaded the latest saved version"),
      );
  }

  function lane(row: ShiftTemplate) {
    const selected = open?.row.id === row.id;
    const moved = selected && timesText(open.drawn) !== timesText(row);
    return (
      <ShiftLane
        key={row.id}
        row={row}
        use={neededBy(row)}
        axis={axis}
        selected={selected}
        draft={selected ? { ...open.data, ...open.drawn } : undefined}
        paidMinutes={moved ? (paid?.paid_minutes ?? null) : row.paid_minutes}
        onSelect={onSelect}
        onStep={onStep}
        onDragTimes={onDragTimes}
        onDragActiveChange={onDragActiveChange}
      />
    );
  }

  const restricting = view === "restrictions";
  return (
    <section
      className={`page${restricting ? "" : " shift-page"}`}
      aria-labelledby="page-title"
    >
      <DirtyPageGuard
        dirty={dirty || restrictions.dirty}
        guardSearch={restrictions.dirty}
        subject={
          restrictions.dirty
            ? dirty
              ? "this shift and restriction"
              : "this restriction"
            : "this shift"
        }
      />
      {restrictions.pending && (
        <DirtySwitchDialog
          subject="this restriction"
          onCancel={restrictions.cancel}
          onDiscard={restrictions.discard}
        />
      )}
      <header className="view-head">
        <h1 id="page-title">Shifts</h1>
        {!restricting && (
          <p>Every shift on one day. Click one to change its times.</p>
        )}
        <button
          type="button"
          className="btn push"
          onClick={() =>
            restrictions.change(() =>
              setView(restricting ? "shifts" : "restrictions"),
            )
          }
        >
          {restricting ? "Back to all shifts" : "Who can’t work a shift"}
        </button>
        {!restricting && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!list.data}
            onClick={() => setAdding(true)}
          >
            Add a shift
          </button>
        )}
      </header>
      <Activity mode={restricting ? "hidden" : "visible"}>
        {day && (
          <div className="shift-summary-bar" role="status">
            <span className="shift-summary-text">
              {day.total === 0
                ? "Add your first shift to get started."
                : day.active === 0
                  ? "No shift is active, so no hour of the day is covered."
                  : day.gaps.length === 0
                    ? "Every hour of the day has a shift."
                    : `Coverage gap: ${day.gaps.join(", ")}.`}
            </span>
            {day.total > 0 && (
              <span className="shift-totals">
                {day.gaps.length > 0 && (
                  <span className="tag tag-warn">
                    {plural(day.gaps.length, "gap")}
                  </span>
                )}
                {day.overlap > 0 && (
                  <span
                    className="tag"
                    title="The part of each day when more than one active shift runs"
                  >
                    {formatHours(day.overlap)} handoff overlap
                  </span>
                )}
                <span className="tag">
                  {day.active}/{day.total} active
                </span>
              </span>
            )}
            {list.data && (
              <div className="cluster" style={{ gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-sm${showDial ? " btn-primary" : " btn-quiet"}`}
                  aria-pressed={showDial}
                  onClick={() => setShowDial((v) => !v)}
                >
                  24h dial
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-expanded={withArchived}
                  onClick={() => setWithArchived(!withArchived)}
                >
                  {withArchived ? "Hide archived" : "Show archived"}
                </button>
              </div>
            )}
          </div>
        )}
        <div className="shift-workspace">
          <div className="shift-clock" style={lines} ref={lanes}>
            <div className="shift-axis">
              <input
                type="search"
                aria-label="Find a shift"
                placeholder="Find a shift"
                maxLength={240}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div aria-hidden="true">
                {hours.map((minute) => (
                  <span
                    key={minute}
                    style={{ left: `${axisPercent(minute, axis)}%` }}
                  >
                    {minutesClock(minute).replace(":", "")}
                  </span>
                ))}
              </div>
            </div>
            {list.error && (
              <LoadError message={list.error} onRetry={list.reload} />
            )}
            {loading && <p className="status-line">Loading shifts…</p>}
            {found?.length === 0 &&
              !foundOld?.length &&
              search.trim() !== "" && (
                <p className="status-line" role="status">
                  No shift has that name.
                </p>
              )}
            {groups.map(({ time, rows: shifts }) => (
              <section key={time} aria-labelledby={`shifts-${time}`}>
                <h2 id={`shifts-${time}`}>{timeOfDayTitle[time]}</h2>
                <ul>{shifts.map(lane)}</ul>
              </section>
            ))}
            {usage.error && (
              <LoadError
                message={`Couldn’t read which shifts the weekly needs use. ${usage.error}`}
                onRetry={usage.reload}
              />
            )}
            {showingArchived && (shownOld.length > 0 || !oldRows.length) && (
              <section aria-labelledby="shifts-archived">
                <h2 id="shifts-archived">Archived</h2>
                {shownOld.length > 0 ? (
                  <ul>{shownOld.map(lane)}</ul>
                ) : (
                  <p className="status-line">No archived shifts.</p>
                )}
              </section>
            )}
            {withArchived && archived.error && (
              <LoadError message={archived.error} onRetry={archived.reload} />
            )}
          </div>
          <aside className="shift-inspector" aria-label="Shift inspector">
            {showDial && day && dialSlices.length > 0 && (
              <CircadianDial
                slices={dialSlices}
                title="24-hour shift dial"
                coverageSummary={
                  day.gaps.length === 0
                    ? "Full 24-hour coverage. Click any arc to edit or nudge times."
                    : `Coverage gap: ${day.gaps.join(", ")}. Click any arc to adjust.`
                }
                overlapMinutes={day.overlap}
                onSelect={(id) => {
                  const target = rows?.find((r) => r.id === id);
                  if (target) onSelect(target);
                }}
                onStep={
                  open && open.row.archived_at === null ? onStep : undefined
                }
              />
            )}
            {open ? (
              <ShiftEditor
                key={open.row.id}
                row={open.row}
                data={open.data}
                drawn={open.drawn}
                dirty={dirty}
                use={neededBy(open.row)}
                paid={paid}
                busy={busy}
                feedback={feedback}
                formRef={formRef}
                more={more}
                onMore={setMore}
                onTimes={(times, whole) =>
                  setOpen(withTimes(open, times, whole))
                }
                onSettle={() => setOpen((now) => now && settled(now))}
                onChange={(patch) =>
                  setOpen({ ...open, data: { ...open.data, ...patch } })
                }
                onPutBack={() => {
                  setOpen(openShift(open.row));
                  focusLane(open.row.id, true);
                }}
                onSave={save}
                onArchive={() =>
                  setConfirmation({ kind: "archive", row: open.row })
                }
                onReload={reloadSelected}
                onClose={() => requestSwitch({ kind: "close" })}
              />
            ) : (
              <div className="shift-inspector-empty">
                {feedback && (
                  <RecordFeedback
                    feedback={feedback}
                    busy={busy}
                    errorsOnly
                    onReload={reloadSelected}
                  />
                )}
                <div className="shift-dock-line">
                  <p ref={listHeading} tabIndex={-1} className="shift-says">
                    Select any shift on the timeline to adjust its hours, drag
                    its bar or handles, or edit rules.
                  </p>
                  {feedback && (
                    <SaveStatusPill dirty={false} feedback={feedback} />
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>
      </Activity>
      {restricting && (
        <RestrictionsPanel
          edits={restrictions}
          target={templateRestrictions}
          sourceRefresh={version}
        />
      )}
      {adding && (
        <AddShift
          onClose={() => setAdding(false)}
          onAdded={(row) => {
            setAdding(false);
            refresh();
            announce("Shift added.");
            requestSwitch({ kind: "row", row });
            focusLane(row.id, false);
          }}
        />
      )}
      {confirmation && (
        <RecordStatusConfirmation
          kind={confirmation.kind}
          subject="shift"
          dirty={dirty}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            {shiftTitle(confirmation.row)} won&rsquo;t be offered for new
            schedules or restrictions.
            {neededBy(confirmation.row) &&
              (neededBy(confirmation.row)?.alternativesOnly
                ? " An alternative plan in Weekly needs still uses it, so take it out there first."
                : " Weekly needs still use it, so take it out there first.")}
          </p>
          <p>
            {confirmation.kind === "archive"
              ? "Archiving can’t be undone. Past schedules keep their copy."
              : "You can make it active again later."}
          </p>
        </RecordStatusConfirmation>
      )}
      {switchDialog && (
        <DirtySwitchDialog
          subject={open ? shiftTitle(open.row) : "this shift"}
          busy={busy}
          {...switchDialog}
        />
      )}
    </section>
  );
}
