import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link, useSearchParams } from "react-router";
import { BackIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { PeriodSwitch } from "../components/PeriodSwitch";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { announce, useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import { listEmployees } from "../lib/employees";
import {
  commandOutcome,
  generateSchedule,
  getGenerationReadiness,
  type GenerationResult,
  type RebuildResult,
} from "../lib/generation";
import { getSettings, readCommandResult, type AppError } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { errorText } from "../lib/recordFeedback";
import {
  deleteSchedule,
  getCurrentSchedule,
  getSchedule,
  scheduleHref,
  setCurrentSchedule,
  updateSchedule,
  type Schedule,
} from "../lib/schedules";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { shortNames } from "../lib/shortNames";
import { staffLabels } from "../lib/staffLabels";
import { nameError, plural } from "../lib/text";
import { Confirmation, LoadError, RecordNameField } from "../RecordControls";
import {
  dayNumber,
  habitWeeks,
  openPeriods,
  ownName,
  periodLabel,
  periodLabelWithYear,
  periodOf,
  startHref,
  type Period,
} from "../year/yearPlan";
import { FatalDetails } from "./BuildNotes";
import { DatesMenu } from "./DatesMenu";
import { DraftBoard } from "./DraftBoard";
import {
  boardLength,
  lengthOf,
  nameFor,
  startReason,
  validPeriod,
} from "./draftText";
import { computeDraftMetrics, type DraftSnapshot } from "./draftMetrics";
import { LockPanel } from "./LockPanel";
import {
  forgetUnkept,
  rememberUnkept,
  useIsUnkept,
  useUnkeptDrafts,
} from "./unkeptDrafts";
import { useDraftPlan } from "./useDraftPlan";
import { WhatGoesIn } from "./WhatGoesIn";

const noSchedules: readonly Schedule[] = [];

/** The work in a draft that a new build or "Discard" would throw away. */
function workIn(roster: AssignmentIndex | null): string | null {
  const rows = roster?.rows ?? [];
  const locked = rows.filter((row) => row.locked).length;
  const byHand = rows.filter((r) => r.assignment_source === "manual").length;
  const notes = rows.filter((row) => row.notes).length;
  const parts = [
    ...(locked ? [plural(locked, "locked shift")] : []),
    ...(byHand
      ? [plural(byHand, "change made by hand", "changes made by hand")]
      : []),
    ...(notes ? [plural(notes, "note")] : []),
  ];
  if (parts.length === 0) return null;
  const last = parts.pop()!;
  const all = parts.length ? `${parts.join(", ")} and ${last}` : last;
  return `${all} ${locked + byHand + notes === 1 ? "is" : "are"} lost.`;
}

type Asking = { kind: "discard" } | { kind: "rebuild"; period: Period };

/** State of one draft. The page stays open when another draft is shown, and
 * that one starts with `none`. A new build sets it for the draft it opens.
 * Another draft can show for a moment before that one, so this only drops what
 * was set for the draft that was left. */
function useStateOf<T>(shownId: string | null, none: T) {
  const [kept, setKept] = useState({ id: shownId, value: none });
  const [seen, setSeen] = useState(shownId);
  if (seen !== shownId) {
    setSeen(shownId);
    if (kept.id === seen) setKept({ id: shownId, value: none });
  }
  return [
    kept.id === shownId ? kept.value : none,
    (value: T, id = shownId) => setKept({ id, value }),
  ] as const;
}

/** A list opened at the lower edge of the panel would open out of sight. */
function showOpenedLists(side: HTMLElement) {
  const show = ({ target }: Event) => {
    if (target instanceof HTMLDetailsElement && target.open)
      target.scrollIntoView({ block: "nearest" });
  };
  // This event does not bubble.
  side.addEventListener("toggle", show, true);
  return () => side.removeEventListener("toggle", show, true);
}

/**
 * Builds a new schedule and rebuilds a draft around its locked shifts.
 *
 * `/?open=generate` starts with the first open dates, `start` and `end` name
 * others, and `id` shows a saved draft. A built draft is saved at once. Until
 * it is kept or discarded it is listed as undecided (see unkeptDrafts), so it
 * can be left and found again.
 */
export function DraftPage({
  schedules,
  error,
  onReload,
  onGenerated,
  onRebuilt,
  go,
}: {
  /** Null until they are read. */
  schedules: readonly Schedule[] | null;
  /** Why the schedules could not be read. */
  error: string;
  onReload: () => void;
  onGenerated: (result: GenerationResult) => void;
  /** Gets each rebuild, and null once the last one is undone. */
  onRebuilt: (result: RebuildResult | null) => void;
  /** Leaves an address without asking about edits this page has handled. */
  go: (path: string, replace?: boolean) => Promise<void>;
}) {
  const [params] = useSearchParams();
  const today = useLocalToday();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const nameRef = useRef<HTMLDetailsElement>(null);
  const mounted = useRef(false);
  const working = useRef(false);

  // ---------- Which draft and which dates ----------
  // Discarded and replaced drafts stay in the list until it is read again.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const list = useMemo(
    () => schedules?.filter((s) => !gone.has(s.id)) ?? noSchedules,
    [schedules, gone],
  );
  const waiting = useUnkeptDrafts(list);
  const [start, end] = [params.get("start"), params.get("end")];
  const asked =
    start && end && validPeriod({ start, end }) ? { start, end } : null;
  const shownId =
    params.get("id") ??
    (asked
      ? waiting.find(
          (s) => s.start_date === asked.start && s.end_date === asked.end,
        )
      : waiting[0]
    )?.id ??
    null;
  const plan = useDraftPlan(shownId, onRebuilt);
  const [built, setBuilt] = useState<GenerationResult | null>(null);
  const shownBuilt = built?.schedule.id === shownId ? built : null;
  const shown =
    plan.detail?.schedule ??
    shownBuilt?.schedule ??
    list.find((s) => s.id === shownId) ??
    null;
  const closed = shown && (shown.status !== "draft" || shown.archived_at);
  // One that was final once is kept as a record, so nothing is left to decide.
  const undecided = useIsUnkept(shownId) && !closed && !shown?.finalized_once;
  const mode = shownId === null ? "setup" : undecided ? "fresh" : "ordinary";

  const settings = useCommandQuery("draft", getSettings);
  const { workweekStart } = policyFromSettings(settings.data ?? []);
  const settled = schedules !== null && (settings.data || settings.error);
  const others = useMemo(
    () => list.filter((s) => s.id !== shownId),
    [list, shownId],
  );
  const suggested = useMemo(() => {
    if (!settled) return null;
    const last = Math.max(
      dayNumber(today),
      ...others.map((s) => dayNumber(s.end_date)),
    );
    const open = openPeriods(
      others,
      today,
      habitWeeks(others),
      workweekStart,
      last + 8,
    ).find((period) => !period.gap);
    return open ? { start: open.start, end: open.end } : null;
  }, [settled, others, today, workweekStart]);
  // The dates being built, before there is a draft for them.
  const [target, setTarget] = useState<Period | null>(null);
  const period =
    target ??
    (shown ? periodOf(shown) : shownId === null ? (asked ?? suggested) : null);

  // ---------- What goes in ----------
  const check = useAsyncQuery(
    mode !== "ordinary" && period ? `${period.start}/${period.end}` : null,
    async () =>
      commandOutcome(await getGenerationReadiness(period!.start, period!.end)),
    250,
  );
  // Tells people apart whose names are alike. Without it the lists show the
  // names that come with the check.
  const staff = useCommandQuery(mode === "ordinary" ? null : "active", () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const names = useMemo(
    () => shortNames(staffLabels(staff.data ?? []).employees()),
    [staff.data],
  );
  useOtherScreenChanges(() => {
    check.reload();
    staff.reload();
    settings.reload();
  });
  const ready = check.stale ? null : (check.data?.data ?? null);

  // ---------- Doing something ----------
  const [doing, setDoing] = useState<"build" | "keep" | "discard" | null>(null);
  const [failure, setFailure] = useStateOf<AppError | string | null>(
    shownId,
    null,
  );
  const [leftBehind, setLeftBehind] = useStateOf(shownId, "");
  const [asking, setAsking] = useStateOf<Asking | null>(shownId, null);
  const [customName, setCustomName] = useStateOf<string | null>(shownId, null);
  const [makeCurrent, setMakeCurrent] = useStateOf(shownId, true);
  const [snapshots, setSnapshots] = useStateOf<readonly DraftSnapshot[]>(
    shownId,
    [],
  );
  const [compareId, setCompareId] = useStateOf<string | null>(shownId, null);
  const [compareBy, setCompareBy] = useState<
    "balanced" | "coverage" | "overtime" | "fairness"
  >("balanced");
  const [restoreConfirm, setRestoreConfirm] = useState<DraftSnapshot | null>(
    null,
  );
  const [sideTab, setSideTab] = useState<"locks" | "readiness">("locks");
  const liveMetrics = useMemo(
    () =>
      plan.roster
        ? computeDraftMetrics(
            plan.roster.rows,
            plan.detail?.policy,
            plan.roster.employeesById,
          )
        : null,
    [plan.roster, plan.detail?.policy],
  );
  const activeSnapshot = useMemo(
    () => snapshots.find((s) => s.id === compareId) ?? null,
    [snapshots, compareId],
  );
  const snapshotDiffIds = useMemo(() => {
    if (!activeSnapshot || !plan.roster) return null;
    const diff = new Set<string>();
    for (const row of plan.roster.rows) {
      if (
        activeSnapshot.assignmentsById.get(row.id) !== row.assigned_employee_id
      ) {
        diff.add(row.id);
      }
    }
    return diff;
  }, [activeSnapshot, plan.roster]);
  const restoreStats = useMemo(() => {
    if (!restoreConfirm || !plan.roster) return null;
    let changed = 0;
    let lockedToUnlock = 0;
    for (const row of plan.roster.rows) {
      if (!restoreConfirm.assignmentsById.has(row.id)) continue;
      const wantedEmp = restoreConfirm.assignmentsById.get(row.id) ?? null;
      const currentEmp = row.open_shift ? null : row.assigned_employee_id;
      if (wantedEmp !== currentEmp) {
        changed += 1;
        if (row.locked) lockedToUnlock += 1;
      }
    }
    return { changed, lockedToUnlock };
  }, [restoreConfirm, plan.roster]);
  function scoreScenario(m: {
    openCount: number;
    overtimeMinutes: number;
    nightSpread: number;
  }) {
    const weights =
      compareBy === "overtime"
        ? { open: 10, ot: 4.5, spread: 4 }
        : compareBy === "fairness"
          ? { open: 10, ot: 2, spread: 12 }
          : compareBy === "coverage"
            ? { open: 18, ot: 1.5, spread: 3 }
            : { open: 12, ot: 2.5, spread: 6 };
    const penalty =
      m.openCount * weights.open +
      (m.overtimeMinutes / 60) * weights.ot +
      m.nightSpread * weights.spread;
    return Math.max(0, Math.round(100 - penalty));
  }
  const highlightedChanges = useMemo(() => {
    if (!snapshotDiffIds || snapshotDiffIds.size === 0) return plan.changed;
    const merged = new Set(plan.changed);
    for (const id of snapshotDiffIds) merged.add(id);
    return merged;
  }, [plan.changed, snapshotDiffIds]);

  function saveSnapshot() {
    if (!plan.roster || snapshots.length >= 3) return;
    const labels = ["Plan A", "Plan B", "Plan C"];
    const used = new Set(snapshots.map((s) => s.label));
    const label =
      labels.find((l) => !used.has(l)) ?? `Plan ${snapshots.length + 1}`;
    const metrics = computeDraftMetrics(
      plan.roster.rows,
      plan.detail?.policy,
      plan.roster.employeesById,
    );
    const snap: DraftSnapshot = {
      id: `${Date.now()}-${snapshots.length}`,
      label,
      ...metrics,
      assignmentsById: new Map(
        plan.roster.rows.map((r) => [r.id, r.assigned_employee_id]),
      ),
    };
    setSnapshots([...snapshots, snap]);
    setCompareId(snap.id);
  }
  function removeSnapshot(id: string) {
    setSnapshots(snapshots.filter((s) => s.id !== id));
    if (compareId === id) setCompareId(null);
  }
  // Each save changes the draft's revision, so the draft can't be removed or
  // replaced before the last one.
  const held = doing !== null || plan.writing;
  // A saved draft that can't be read may hold anything.
  const lost =
    !plan.roster && shownId !== null && !shownBuilt
      ? "Anything changed in it is lost."
      : workIn(plan.roster);

  async function work(
    kind: "build" | "keep" | "discard",
    task: () => Promise<void>,
  ) {
    if (working.current) return;
    working.current = true;
    setDoing(kind);
    setFailure(null);
    setLeftBehind("");
    try {
      await task();
    } catch (cause) {
      setFailure(errorText(cause));
    } finally {
      working.current = false;
      setDoing(null);
    }
  }
  /** Deletes a draft nobody kept. The manager has agreed to that by now. */
  async function remove(id: string) {
    const { revision } = readCommandResult(await getSchedule(id));
    readCommandResult(await deleteSchedule(id, revision, true));
    setGone((now) => new Set(now).add(id));
  }

  /** Builds a draft for these dates, in place of an undecided one. */
  function build(dates: Period) {
    void work("build", async () => {
      const old = mode === "fresh" ? shownId : null;
      setTarget(dates);
      titleRef.current?.focus();
      try {
        const outcome = commandOutcome(
          await generateSchedule({
            name: nameFor(dates),
            start_date: dates.start,
            end_date: dates.end,
            make_current: false,
            expected_current_setting_revision: null,
          }),
        );
        if (outcome.error) {
          setFailure(outcome.error);
          check.reload();
          return;
        }
        const result = outcome.data;
        // Also when the page was left meanwhile, so the draft is not lost.
        rememberUnkept(result.schedule.id);
        const removed =
          old !== null &&
          (await remove(old).then(
            () => true,
            (cause: unknown) => {
              setLeftBehind(
                `The earlier draft could not be removed. It is still in All schedules. ${errorText(cause)}`,
                result.schedule.id,
              );
              return false;
            },
          ));
        onGenerated(result);
        setBuilt(result);
        if (old !== null) {
          setCustomName(customName, result.schedule.id);
          setMakeCurrent(makeCurrent, result.schedule.id);
        }
        const { assigned_count, assignment_count } = result;
        announce(
          `Draft built. ${assigned_count} of ${assignment_count} shifts filled.`,
        );
        if (mounted.current)
          await go(`/?open=generate&id=${result.schedule.id}`, true);
        if (removed) forgetUnkept(old);
      } finally {
        setTarget(null);
      }
    });
  }
  function changeDates(dates: Period) {
    if (working.current || plan.writing) return;
    setFailure(null);
    if (mode === "setup") void go(startHref(dates), true);
    else if (lost) setAsking({ kind: "rebuild", period: dates });
    else build(dates);
  }
  function discard() {
    void work("discard", async () => {
      if (!shown) return;
      await remove(shown.id);
      setBuilt(null);
      setCustomName(null);
      onReload();
      announce("Draft discarded.");
      if (mounted.current) await go(startHref(periodOf(shown)), true);
      forgetUnkept(shown.id);
      setAsking(null);
    });
  }
  const savedName = shown?.name ?? "";
  const name = customName ?? savedName;
  function keep() {
    if (!shown) return;
    const wrong = nameError(name, "Schedule name");
    if (wrong) {
      // The message takes room from the panel, so it has to be there first.
      flushSync(() => setFailure(wrong));
      if (nameRef.current) nameRef.current.open = true;
      return nameRef.current?.querySelector("input")?.focus();
    }
    void work("keep", async () => {
      const { id } = shown;
      try {
        if (name.trim() !== savedName) {
          const { revision, notes } = readCommandResult(await getSchedule(id));
          readCommandResult(
            await updateSchedule(id, revision, name.trim(), notes),
          );
        }
        if (makeCurrent) {
          const current = readCommandResult(await getCurrentSchedule());
          if (current.kind !== "current" || current.schedule.id !== id)
            readCommandResult(
              await setCurrentSchedule(id, current.setting_revision),
            );
        }
      } catch (cause) {
        // The name may be saved already, which changes the draft's revision.
        plan.reload();
        throw cause;
      }
      if (mounted.current) await go(scheduleHref(id));
      forgetUnkept(id);
    });
  }

  // ---------- Around it ----------
  const building = doing === "build";
  useWindowDraft(building, "the draft being built");
  useWindowDraft(plan.saving, "the shifts you just locked");
  useWindowDraft(
    undecided && name.trim() !== savedName,
    "the name of the new schedule",
  );
  useEffect(() => {
    mounted.current = true;
    titleRef.current?.focus();
    return () => {
      mounted.current = false;
    };
  }, []);
  // The buttons at the top change with the state, and may take focus along.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.checkVisibility())
      titleRef.current?.focus();
  }, [mode, shownId, asking]);

  // ---------- The board ----------
  const [chosenWeeks, setChosenWeeks] = useState<PeriodWeeks | null>(null);
  const fits = period && boardLength(period, workweekStart);
  // A long draft is paged through, like the board on the Schedule page.
  const pages = mode === "ordinary" || fits === null;
  const weeks = (pages ? chosenWeeks : null) ?? fits ?? 4;

  const title = mode === "ordinary" ? "Lock and rebuild" : "New schedule";
  const ownWords = shown && ownName(shown);
  const wanted = ready?.planned_slot_count;
  // Shifts added by hand are not part of the setup.
  const planned = plan.detail?.roster.rows.filter(
    (row) => row.coverage_item_id !== null,
  ).length;
  const outOfStep =
    mode === "fresh" &&
    !building &&
    !check.loading &&
    planned !== undefined &&
    wanted !== undefined &&
    wanted !== planned;
  // A setup problem the check found would only fail again.
  const cannotBuild = !ready || check.loading;

  let main: ReactNode;
  if (building)
    main = (
      <LoadingLine text="Building and saving the draft… Keep this window open." />
    );
  else if (mode === "setup")
    main = <EmptyBoard period={period} hasOthers={others.length > 0} />;
  else if (closed)
    main = (
      <div className="notice notice-warn">
        <p>
          This schedule is {shown.archived_at ? "archived" : "final"}, so it
          cannot be rebuilt.
        </p>
      </div>
    );
  else if (plan.detail && plan.roster)
    main = (
      <DraftBoard
        key={plan.detail.schedule.id}
        schedule={plan.detail.schedule}
        others={others}
        roster={plan.roster}
        policy={plan.detail.policy}
        weeks={weeks}
        onWeeks={pages ? setChosenWeeks : undefined}
        changed={highlightedChanges}
        today={today}
        busy={doing !== null || plan.rebuilding}
        onToggle={plan.toggle}
      />
    );
  else if (plan.error)
    main = (
      <>
        <LoadError
          message={`This schedule could not be loaded. ${plan.error}`}
          onRetry={plan.reload}
        />
        {/* An undecided draft would only open again, and Discard is above.
            Neither is true once it was deleted in All schedules. */}
        {(mode === "ordinary" || (schedules !== null && !shown)) && (
          <Link className="btn self-start" to="/?open=generate">
            Start a new schedule
          </Link>
        )}
      </>
    );
  else main = <LoadingLine text="Loading the draft…" />;

  if (!period && mode === "setup")
    main = error ? (
      <LoadError
        message={`The schedules could not be loaded. ${error}`}
        onRetry={onReload}
      />
    ) : (
      <LoadingLine text="Finding the first open dates…" />
    );

  return (
    <section
      className="page page-workspace draft-page"
      aria-labelledby="page-title"
      aria-busy={building || plan.rebuilding}
    >
      <header className="draft-top">
        <Link
          className="btn"
          to={
            mode === "ordinary" && shownId
              ? scheduleHref(shownId)
              : "/schedules"
          }
        >
          <BackIcon />
          {mode === "ordinary" ? "Schedule" : "Schedules"}
        </Link>
        <h1 id="page-title" ref={titleRef} tabIndex={-1}>
          {title}
        </h1>
        {mode === "ordinary" ? (
          period && (
            <p className="draft-which">
              <b className="display">{periodLabelWithYear(period)}</b>
              {ownWords && ` ${ownWords}`}
            </p>
          )
        ) : (
          <>
            {period && (
              <DatesMenu
                period={period}
                suggested={suggested}
                replaces={mode === "fresh"}
                disabled={held}
                onPick={changeDates}
              />
            )}
            {period && !(mode === "fresh" && pages) && (
              <PeriodSwitch
                label="Length of the schedule"
                value={lengthOf(period)}
                disabled={held}
                onChange={(length) => {
                  const last = moveDate(period.start, length * 7 - 1);
                  if (last) changeDates({ start: period.start, end: last });
                }}
              />
            )}
            {period && schedules && (
              <span className="muted draft-reason">
                {startReason(period, others, today)}
              </span>
            )}
          </>
        )}
        <div className="draft-end">
          {mode === "setup" ? (
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={building || cannotBuild}
              onClick={() => {
                if (period && !cannotBuild) build(period);
              }}
            >
              {building ? "Building…" : "Build the draft"}
            </button>
          ) : mode === "fresh" ? (
            <>
              <button
                type="button"
                className="btn"
                aria-disabled={held || !shown}
                onClick={() => {
                  if (held || !shown) return;
                  if (lost) setAsking({ kind: "discard" });
                  else discard();
                }}
              >
                {doing === "discard" ? "Discarding…" : "Discard"}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                aria-disabled={doing !== null || plan.busy || !shown}
                onClick={() => {
                  if (doing === null && !plan.busy) keep();
                }}
              >
                {doing === "keep" ? "Keeping…" : "Keep this draft"}
              </button>
            </>
          ) : (
            shownId && (
              <Link className="btn btn-primary" to={scheduleHref(shownId)}>
                Done
              </Link>
            )
          )}
        </div>
      </header>
      {typeof failure === "string" && <Failure message={failure} />}
      {failure && typeof failure === "object" && (
        <FatalDetails error={failure} />
      )}
      {leftBehind && <Failure message={leftBehind} />}
      {outOfStep && (
        <div className="notice notice-warn">
          <p>
            The setup now asks for {plural(wanted, "shift")}. This draft has{" "}
            {planned}.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            aria-disabled={held}
            onClick={() => changeDates(period!)}
          >
            Build it again
          </button>
        </div>
      )}
      {closed ? (
        main
      ) : (
        <div
          className={`draft-body is-w${weeks}${
            mode === "setup"
              ? " is-setup"
              : mode === "fresh"
                ? " is-fresh"
                : mode === "ordinary"
                  ? " is-rebuild"
                  : ""
          }`}
        >
          <aside className="draft-side" ref={showOpenedLists}>
            {shown && !building && mode === "fresh" && (
              <div
                className="segmented draft-side-tabs"
                role="group"
                aria-label="Draft workbench panel"
              >
                <button
                  type="button"
                  aria-pressed={sideTab === "locks"}
                  onClick={() => setSideTab("locks")}
                >
                  Lock &amp; rebuild
                </button>
                <button
                  type="button"
                  aria-pressed={sideTab === "readiness"}
                  onClick={() => setSideTab("readiness")}
                >
                  Readiness
                </button>
              </div>
            )}
            {(mode === "setup" ||
              mode === "ordinary" ||
              building ||
              sideTab === "readiness") && (
              <div className="draft-in">
                {mode === "ordinary" ? (
                  <p>
                    The shifts stay as they are. Only who works them changes,
                    and everything is saved as you go.
                  </p>
                ) : (
                  <WhatGoesIn
                    ready={ready}
                    names={names}
                    error={check.stale ? null : (check.data?.error ?? null)}
                    message={check.error}
                    loading={!ready && check.loading}
                    checking={check.loading}
                    onRetry={check.reload}
                  />
                )}
              </div>
            )}
            {shown &&
              !building &&
              (mode !== "fresh" || sideTab === "locks") && (
                <div className="draft-do">
                  <LockPanel
                    plan={plan}
                    built={shownBuilt}
                    first={
                      mode === "fresh" &&
                      !plan.rebuilt &&
                      plan.detail?.history.undo_count === 0
                    }
                    today={today}
                    issuesHref={`${scheduleHref(shown.id)}&open=issues`}
                    onOpenIssues={() => {
                      if (shownId) forgetUnkept(shownId);
                    }}
                  />
                  {mode === "fresh" && (
                    <div className="draft-keep-box">
                      <div className="fluent-row">
                        <div>
                          <strong id="draft-current">
                            Make this my current schedule
                          </strong>
                          <span className="fine-print">
                            Opens it by default on the Schedule page.
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={makeCurrent}
                          aria-labelledby="draft-current"
                          className="fluent-switch"
                          onClick={() => setMakeCurrent(!makeCurrent)}
                        />
                      </div>
                      <details ref={nameRef} className="draft-more draft-keep">
                        <summary>Rename schedule ({name})</summary>
                        <RecordNameField
                          label="Schedule name"
                          value={name}
                          onChange={(next) => {
                            setFailure(null);
                            setCustomName(next);
                          }}
                        />
                      </details>
                    </div>
                  )}
                </div>
              )}
          </aside>
          <div className="draft-main">
            {shown && !building && !closed && liveMetrics && (
              <div
                className="draft-studio-bar"
                role="region"
                aria-label="Draft scenarios and live metrics"
              >
                <div className="draft-studio-group">
                  <button
                    type="button"
                    className={`pill${compareId === null ? " is-selected" : ""}`}
                    aria-pressed={compareId === null}
                    onClick={() => setCompareId(null)}
                  >
                    Live ({scoreScenario(liveMetrics)}/100)
                  </button>
                  {snapshots.map((snap) => {
                    const active = snap.id === compareId;
                    return (
                      <span key={snap.id} className="draft-snap-chip">
                        <button
                          type="button"
                          className={`pill${active ? " is-selected" : ""}`}
                          aria-pressed={active}
                          onClick={() => setCompareId(active ? null : snap.id)}
                        >
                          {snap.label} ({scoreScenario(snap)}/100)
                        </button>
                        <button
                          type="button"
                          className="draft-snap-del"
                          aria-label={`Remove ${snap.label}`}
                          onClick={() => removeSnapshot(snap.id)}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={snapshots.length >= 3 || plan.busy}
                    onClick={saveSnapshot}
                    title="Save a snapshot before rebuilding so you can compare and restore outcomes"
                  >
                    + Save snapshot ({snapshots.length}/3)
                  </button>
                </div>

                <div className="draft-studio-metrics">
                  <span className="draft-metric-chip">
                    Open:{" "}
                    <b>
                      {activeSnapshot
                        ? `${activeSnapshot.openCount} → ${liveMetrics.openCount}`
                        : liveMetrics.openCount}
                    </b>
                  </span>
                  <span className="draft-metric-chip">
                    OT:{" "}
                    <b>
                      {activeSnapshot
                        ? `${formatHours(activeSnapshot.overtimeMinutes)} → ${formatHours(liveMetrics.overtimeMinutes)}`
                        : formatHours(liveMetrics.overtimeMinutes)}
                    </b>
                  </span>
                  <span className="draft-metric-chip">
                    Night spread:{" "}
                    <b>
                      {activeSnapshot
                        ? `${activeSnapshot.nightSpread} → ${liveMetrics.nightSpread}`
                        : liveMetrics.nightSpread}
                    </b>
                  </span>
                  {activeSnapshot && snapshotDiffIds && (
                    <span className="tag">
                      {plural(
                        snapshotDiffIds.size,
                        "shift differs",
                        "shifts differ",
                      )}
                    </span>
                  )}
                  {activeSnapshot &&
                    snapshotDiffIds &&
                    snapshotDiffIds.size > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={plan.busy}
                        onClick={() => setRestoreConfirm(activeSnapshot)}
                      >
                        Restore {activeSnapshot.label}…
                      </button>
                    )}
                </div>

                <label className="draft-compare-by">
                  <span>Compare scenarios by</span>
                  <select
                    aria-label="Compare scenarios by"
                    value={compareBy}
                    onChange={(e) =>
                      setCompareBy(
                        e.target.value as
                          "balanced" | "coverage" | "overtime" | "fairness",
                      )
                    }
                  >
                    <option value="balanced">Balanced</option>
                    <option value="coverage">Fill gaps</option>
                    <option value="overtime">Low overtime</option>
                    <option value="fairness">Fair nights</option>
                  </select>
                </label>
              </div>
            )}
            {main}
          </div>
        </div>
      )}
      {restoreConfirm && restoreStats && (
        <Confirmation
          title={`Restore ${restoreConfirm.label}?`}
          confirmLabel={`Restore ${restoreConfirm.label}`}
          busy={plan.busy}
          onCancel={() => setRestoreConfirm(null)}
          onConfirm={() => {
            const snap = restoreConfirm;
            setRestoreConfirm(null);
            plan.restoreSnapshot(snap.label, snap.assignmentsById);
          }}
        >
          <p>
            This updates{" "}
            <strong>{plural(restoreStats.changed, "shift")}</strong> to match{" "}
            {restoreConfirm.label}
            {restoreStats.lockedToUnlock > 0
              ? ` and unlocks ${plural(restoreStats.lockedToUnlock, "locked shift")} that changed since that snapshot`
              : ""}
            .
          </p>
          <p className="fine-print">
            Rule warnings on restored shifts are acknowledged automatically;
            shifts blocked by current staff rules are skipped.
          </p>
        </Confirmation>
      )}
      {asking && shown && (
        <Confirmation
          title={
            asking.kind === "discard"
              ? "Discard this draft?"
              : "Build a new draft in its place?"
          }
          danger
          busy={doing === "discard"}
          confirmLabel={
            asking.kind === "discard" ? "Discard draft" : "Build a new draft"
          }
          busyLabel="Discarding…"
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            if (asking.kind === "discard") return discard();
            setAsking(null);
            build(asking.period);
          }}
        >
          <p>
            {asking.kind === "discard"
              ? `The draft for ${periodLabel(periodOf(shown))} is deleted.`
              : `The new draft for ${periodLabel(asking.period)} replaces this one.`}{" "}
            {lost} This cannot be undone.
          </p>
          {typeof failure === "string" && <Failure message={failure} />}
        </Confirmation>
      )}
    </section>
  );
}

function Failure({ message }: { message: string }) {
  useAnnouncement(message, "assertive");
  return <p className="notice notice-error">{message}</p>;
}

/** Where the draft appears once it is built. */
function EmptyBoard({
  period,
  hasOthers,
}: {
  period: Period | null;
  hasOthers: boolean;
}) {
  return (
    <div className="draft-empty">
      <p>
        <strong>Nothing is built yet.</strong>
      </p>
      <p>
        {period && `The draft for ${periodLabel(period)} appears here. `}
        It is saved while you decide
        {hasOthers && ", and your other schedules stay as they are"}.
      </p>
    </div>
  );
}
