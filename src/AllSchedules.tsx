import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { MenuChevron, Popover } from "./Popover";
import {
  DraftNavigationGuard,
  LoadError,
  RecordFeedback,
} from "./RecordControls";
import { LoadingLine } from "./components/LoadingLine";
import { PeriodSwitch } from "./components/PeriodSwitch";
import { UnkeptDrafts } from "./draft/UnkeptDrafts";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { useAnnouncement } from "./lib/announce";
import { dayTitle } from "./lib/handoffWeeks";
import { listHolidays } from "./lib/holidays";
import { getSettings, readCommandResult } from "./lib/ipc";
import { PERIOD_WEEKS, type PeriodWeeks } from "./lib/periods";
import { readPreference, writePreference } from "./lib/preferences";
import { errorText, type Feedback } from "./lib/recordFeedback";
import { isActive } from "./lib/records";
import { policyFromSettings } from "./lib/schedulingPolicy";
import {
  deleteSchedule,
  getCurrentSchedule,
  getScheduleDashboard,
  listSchedules,
  planChoiceDetails,
  scheduleHref,
  type Schedule,
} from "./lib/schedules";
import {
  PlanLifecycleDialog,
  type Lifecycle,
} from "./schedule/PlanLifecycleDialog";
import { ReviewDialog } from "./schedule/ReviewDialog";
import { useCurrentSelection } from "./schedule/useCurrentSelection";
import { useWorkspaceOperation } from "./schedule/useWorkspaceOperation";
import { ScheduleList } from "./year/ScheduleList";
import { YearAxis } from "./year/YearAxis";
import { listFilters, type ListFilter } from "./year/listFilters";
import type { ScheduleActions } from "./year/scheduleActions";
import { useShiftCounts } from "./year/useShiftCounts";
import {
  axisFrom,
  dayNumber,
  habitWeeks,
  moveMonth,
  openPeriods,
  sameDateDrafts,
  usualMonth,
  WINDOW_STEP,
  type Reminder,
  type ShiftCount,
} from "./year/yearPlan";

const CompareDrafts = lazy(() =>
  import("./schedule/CompareDrafts").then((m) => ({
    default: m.CompareDrafts,
  })),
);
const CopyWeek = lazy(() =>
  import("./schedule/CopyWeek").then((m) => ({ default: m.CopyWeek })),
);
const RosterChanges = lazy(() =>
  import("./schedule/RosterChanges").then((m) => ({
    default: m.RosterChanges,
  })),
);
const ImportSchedule = lazy(() =>
  import("./schedule/ImportSchedule").then((m) => ({
    default: m.ImportSchedule,
  })),
);
const FairnessHistory = lazy(() =>
  import("./schedule/FairnessHistory").then((m) => ({
    default: m.FairnessHistory,
  })),
);

const NO_SCHEDULES: readonly Schedule[] = [];
const WEEKS_KEY = "shifthappens.new-schedule-weeks";

type Tool = "compare" | "copy" | "import" | "history" | "coverage";

/** The year ahead, and every saved schedule. Opening one shows it in the
 * Schedule workspace. */
export function AllSchedules() {
  const [params] = useSearchParams();
  const legacyId = params.get("id");
  if (legacyId) return <Navigate replace to={scheduleHref(legacyId)} />;
  return <SchedulesPage />;
}

function PlanPicker({
  tool,
  onChanged,
  onClose,
}: {
  tool: "copy" | "compare";
  onChanged: () => void;
  onClose: () => void;
}) {
  const plans = useCommandQuery(tool, () =>
    listSchedules(tool === "compare" ? "draft" : "all"),
  );
  useOtherScreenChanges(() => {
    if (tool === "compare") plans.reload();
  });
  useAnnouncement(
    !plans.error && (!plans.data || plans.stale) ? "Loading schedules…" : null,
  );
  if (plans.error || !plans.data || plans.stale)
    return (
      <ReviewDialog
        title={tool === "copy" ? "Copy a week" : "Compare drafts"}
        busy={false}
        onClose={onClose}
      >
        {plans.error ? (
          <LoadError message={plans.error} onRetry={plans.reload} />
        ) : (
          <LoadingLine text="Loading schedules…" />
        )}
      </ReviewDialog>
    );
  return tool === "copy" ? (
    <CopyWeek plans={plans.data} onClose={onClose} />
  ) : (
    <CompareDrafts onChanged={onChanged} plans={plans.data} onClose={onClose} />
  );
}

function SchedulesPage() {
  const [params, setParams] = useSearchParams();
  // An address with `show` is the list; without it, the year.
  const filter =
    listFilters.find((item) => item.value === params.get("show"))?.value ??
    null;
  const today = useLocalToday();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();

  const settings = useCommandQuery("publication", getSettings);
  const savedLead = settings.data?.find(
    (s) => s.key === "publication_lead_days",
  )?.value;
  const lead = savedLead?.kind === "integer" ? savedLead.value : null;
  // No setting read yet means unknown, not off.
  const reminder: Reminder = !settings.data
    ? { kind: settings.error ? "failed" : "loading" }
    : lead === null
      ? { kind: "off" }
      : { kind: "on", lead };

  const saved = useAsyncQuery("schedules", async () => {
    const [schedules, current, dashboard] = await Promise.all([
      listSchedules("all").then(readCommandResult),
      getCurrentSchedule().then(readCommandResult),
      getScheduleDashboard(false)
        .then(readCommandResult)
        .catch(() => null),
    ]);
    // The newest schedules come with their open shifts already counted.
    const openCounts = new Map<string, ShiftCount>();
    for (const item of [dashboard?.shown, ...(dashboard?.recent ?? [])])
      if (item)
        openCounts.set(item.schedule.id, {
          open: item.open_shift_count,
          total: null,
        });
    return {
      schedules,
      active: schedules.filter((s) => !s.archived_at),
      current,
      openCounts,
      details: planChoiceDetails(schedules),
    };
  });
  const loaded = saved.data;
  const { reload } = saved;
  const active = loaded?.active ?? NO_SCHEDULES;
  const currentId =
    loaded?.current.kind === "current" ? loaded.current.schedule.id : null;

  const usualFrom = usualMonth(active, lead, today);
  const axis = axisFrom(params.get("from") ?? "") ?? axisFrom(usualFrom)!;
  const onScreen = useMemo(
    () =>
      active.filter(
        (s) =>
          dayNumber(s.start_date) < axis.end &&
          dayNumber(s.end_date) >= axis.start,
      ),
    [active, axis.start, axis.end],
  );
  const notEnded = useMemo(
    () => active.filter((s) => s.end_date >= today),
    [active, today],
  );
  const shiftCounts = useShiftCounts(filter ? notEnded : onScreen);
  const counts = useMemo(
    () => new Map([...(loaded?.openCounts ?? []), ...(shiftCounts.data ?? [])]),
    [loaded, shiftCounts.data],
  );

  const years = [
    ...new Set(
      [axis.months[0]!, axis.months[axis.months.length - 1]!].map((month) =>
        Number(month.key.slice(0, 4)),
      ),
    ),
  ];
  const holidays = useAsyncQuery(filter ? null : years.join(), async () =>
    (
      await Promise.all(
        years.map((year) => listHolidays(year).then(readCommandResult)),
      )
    )
      .flat()
      .flatMap((holiday) =>
        isActive(holiday) && holiday.resolved_date !== null
          ? [
              {
                day: dayNumber(holiday.resolved_date),
                label: `${holiday.name} ${dayTitle(holiday.resolved_date)}`,
              },
            ]
          : [],
      ),
  );

  // The usual length applies until the manager picks another one.
  const habit = habitWeeks(active);
  const [chosenWeeks, setChosenWeeks] = useState<PeriodWeeks | null>(
    () =>
      PERIOD_WEEKS.find((w) => String(w) === readPreference(WEEKS_KEY)) ?? null,
  );
  const weeks = chosenWeeks ?? habit;
  function chooseWeeks(next: PeriodWeeks) {
    const choice = next === habit ? null : next;
    setChosenWeeks(choice);
    writePreference(WEEKS_KEY, choice === null ? "" : String(choice));
  }
  const weekStart = policyFromSettings(settings.data ?? []).workweekStart;
  const periods = useMemo(
    () => openPeriods(active, today, weeks, weekStart, axis.end),
    [active, today, weeks, weekStart, axis.end],
  );

  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);
  const [changes, setChanges] = useState<{
    schedule: Schedule;
    source: "published" | "final";
  } | null>(null);
  const [comparing, setComparing] = useState<Schedule | null>(null);
  const { busy, run } = useWorkspaceOperation("schedules", "");
  const selection = useCurrentSelection(
    loaded?.current.setting_revision ?? null,
    (result, changed) => {
      setFeedback(result);
      if (changed) reload();
    },
  );

  useOtherScreenChanges(() => {
    reload();
    settings.reload();
    holidays.reload();
    shiftCounts.reload();
  });

  /** The row or button an action started from may be gone after a reload. */
  function reloadFromHeading() {
    reload();
    focusAfterRender(() => heading.current);
  }

  // Renaming or reopening can also take a row off the list. Its button had the
  // focus, so keyboard users then continue from the heading.
  const lastFocused = useRef<Element>(null);
  useEffect(() => {
    if (!lastFocused.current || lastFocused.current.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement === document.body) heading.current?.focus();
  }, [loaded]);

  function update(name: "show" | "from", value: string | null) {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true });
  }
  function viewHref(show: ListFilter | null) {
    const next = new URLSearchParams(params);
    if (show) next.set("show", show);
    else next.delete("show");
    const search = next.toString();
    return search ? `/schedules?${search}` : "/schedules";
  }

  async function previewDelete(schedule: Schedule) {
    await run(async (isOpen) => {
      setFeedback(null);
      try {
        const result = await deleteSchedule(
          schedule.id,
          schedule.revision,
          false,
        );
        if (!isOpen()) return;
        if (result.status === "requires_confirmation")
          setLifecycle({ kind: "delete", schedule, preview: result.data });
        else
          setFeedback(
            "error" in result
              ? {
                  message: result.error.message,
                  stale: result.status === "stale_revision",
                  failed: true,
                }
              : {
                  message: "Reload the schedules before deleting this one.",
                  stale: true,
                  failed: true,
                },
          );
      } catch (error) {
        if (isOpen())
          setFeedback({
            message: errorText(error),
            stale: false,
            failed: true,
          });
      }
    });
  }

  const actions: ScheduleActions = {
    busy: busy || selection.busy,
    setCurrent: (schedule) => selection.set(schedule.id),
    clearCurrent: () => selection.clear(),
    open: (kind, schedule) => {
      setFeedback(null);
      setLifecycle({ kind, schedule });
    },
    remove: (schedule) => void previewDelete(schedule),
    changes: (schedule, source) => setChanges({ schedule, source }),
    compare: setComparing,
  };
  // An active final with no publish date gets one recorded from its dialog.
  const recording =
    changes?.source === "published" &&
    changes.schedule.status === "final" &&
    !changes.schedule.archived_at &&
    !changes.schedule.published_on;

  return (
    <section
      className="page yr-page"
      aria-labelledby="page-title"
      onFocus={(event) => {
        lastFocused.current = event.target;
      }}
    >
      {/* Filters preserve dialogs. A legacy schedule ID redirects off the page. */}
      <DraftNavigationGuard guardSearch={(next) => !!next.get("id")} />
      <header className="view-head">
        <div>
          <Link className="yr-back" to="/">
            <span aria-hidden="true">‹</span> Schedule
          </Link>
          <h1 id="page-title" ref={heading} tabIndex={-1}>
            All schedules
          </h1>
          <p>
            {filter
              ? "Find any schedule by its name, dates or state."
              : loaded && active.length === 0
                ? loaded.schedules.length === 0
                  ? "There are no schedules yet. Start the first one below."
                  : "No schedule is active. Start the next one below."
                : "When each schedule has to reach staff, and which one to start next."}
          </p>
        </div>
        <div className="cluster push">
          <Link className="btn" to={viewHref(filter ? null : "all")}>
            {filter ? "Year ahead" : "Older schedules"}
          </Link>
          <Popover
            label={
              <>
                Tools
                <MenuChevron />
              </>
            }
            ariaLabel="Schedule tools"
            className="btn"
            panelLabel="Schedule tools"
            panelClassName="menu"
          >
            <Link className="menu-item" to="/?open=generate">
              New schedule, other dates…
            </Link>
            <button
              type="button"
              className="menu-item"
              onClick={() => setTool("import")}
            >
              Import schedule…
            </button>
            <hr className="menu-sep" />
            <button
              type="button"
              className="menu-item"
              onClick={() => setTool("compare")}
            >
              Compare drafts…
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => setTool("copy")}
            >
              Copy a week…
            </button>
            <hr className="menu-sep" />
            <button
              type="button"
              className="menu-item"
              onClick={() => setTool("history")}
            >
              Fairness history…
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => setTool("coverage")}
            >
              Coverage history…
            </button>
          </Popover>
        </div>
      </header>

      {loaded?.current.kind === "stale_setting" && (
        <p className="notice notice-warn">
          <span>
            The saved current schedule is missing or archived.{" "}
            <Link to="/">Review it in Schedule</Link>
          </span>
        </p>
      )}
      <UnkeptDrafts schedules={active} />
      <RecordFeedback
        feedback={feedback}
        busy={actions.busy}
        onReload={() => {
          setFeedback(null);
          reload();
        }}
        reloadLabel="Reload schedules"
      />
      {settings.error && (
        <LoadError
          message={`The publish reminder isn’t shown. ${settings.error}`}
          onRetry={settings.reload}
        />
      )}
      {saved.error && (
        <LoadError
          message={`The schedules couldn’t be loaded. ${saved.error}`}
          onRetry={reload}
        />
      )}
      {!loaded && !saved.error && <LoadingLine text="Loading schedules…" />}

      {loaded && filter && (
        <ScheduleList
          schedules={loaded.schedules}
          filter={filter}
          onFilter={(next) => update("show", next)}
          today={today}
          reminder={reminder}
          counts={counts}
          details={loaded.details}
          currentId={currentId}
          actions={actions}
        />
      )}
      {loaded && !filter && (
        <>
          <div className="yr-tools">
            <div className="cluster" role="group" aria-label="Months shown">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  update("from", moveMonth(axis.from, -WINDOW_STEP))
                }
              >
                <span aria-hidden="true">‹</span> Earlier
              </button>
              <strong className="yr-range" aria-live="polite">
                {axis.label}
              </strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  update("from", moveMonth(axis.from, WINDOW_STEP))
                }
              >
                Later <span aria-hidden="true">›</span>
              </button>
              {axis.from !== usualFrom && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={() => {
                    update("from", null);
                    focusAfterRender(() => heading.current, true);
                  }}
                >
                  Back to today
                </button>
              )}
            </div>
            <div className="yr-length">
              <span aria-hidden="true">New schedules last</span>
              <PeriodSwitch
                value={weeks}
                onChange={chooseWeeks}
                label="New schedules last"
              />
            </div>
          </div>
          {holidays.error && (
            <LoadError
              message={`Holidays aren’t shown. ${holidays.error}`}
              onRetry={holidays.reload}
            />
          )}
          <YearAxis
            axis={axis}
            today={today}
            schedules={active}
            periods={periods}
            holidays={holidays.data ?? []}
            reminder={reminder}
            counts={counts}
            details={loaded.details}
            currentId={currentId}
            actions={actions}
          />
        </>
      )}

      {lifecycle && (
        <PlanLifecycleDialog
          lifecycle={lifecycle}
          planDetail={loaded?.details.get(lifecycle.schedule.id)}
          hasDraftNotes={false}
          isCurrent={lifecycle.schedule.id === currentId}
          busy={busy}
          runOperation={run}
          feedback={feedback}
          setFeedback={setFeedback}
          onClose={() => setLifecycle(null)}
          onChanged={() => {
            setLifecycle(null);
            if (lifecycle.kind === "archive") reloadFromHeading();
            else reload();
          }}
          onDeleted={(schedule) => {
            setLifecycle(null);
            setFeedback({
              message: `Deleted ${schedule.name}.`,
              stale: false,
              failed: false,
            });
            reloadFromHeading();
          }}
        />
      )}
      {changes && (
        <Suspense fallback={<LoadingLine text="Loading publication…" />}>
          <RosterChanges
            source={changes.source}
            schedule={changes.schedule}
            detail={loaded?.details.get(changes.schedule.id)}
            onClose={() => {
              // The dialog can change the publish date of a published final.
              if (changes.source === "published" && !recording) reload();
              setChanges(null);
            }}
            {...(recording && {
              onRecorded: () => {
                setChanges(null);
                setFeedback({
                  message: `Recorded publication for ${changes.schedule.name}.`,
                  failed: false,
                  stale: false,
                });
                reloadFromHeading();
              },
            })}
          />
        </Suspense>
      )}
      {comparing && (
        <Suspense fallback={<LoadingLine text="Loading schedule tools…" />}>
          <CompareDrafts
            onChanged={reload}
            plans={[comparing, ...sameDateDrafts(comparing, active)]}
            onClose={() => setComparing(null)}
          />
        </Suspense>
      )}
      {tool && (
        <Suspense fallback={<LoadingLine text="Loading schedule tools…" />}>
          {tool === "import" ? (
            <ImportSchedule onClose={() => setTool(null)} />
          ) : tool === "history" || tool === "coverage" ? (
            <FairnessHistory
              mode={tool}
              onClose={() => {
                // Reload whenever closing History & analytics because publication
                // dates can be edited after switching to the Coverage tab.
                reload();
                setTool(null);
              }}
            />
          ) : (
            <PlanPicker
              onChanged={reload}
              key={tool}
              tool={tool}
              onClose={() => {
                setTool(null);
                // Cancel goes away with it. A dialog gives focus back itself.
                focusAfterRender(() => heading.current, true);
              }}
            />
          )}
        </Suspense>
      )}
    </section>
  );
}
