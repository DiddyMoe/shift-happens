import { useAsyncQuery } from "../hooks/useCommandQuery";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useSearchParams,
  type Location,
} from "react-router";
import { LoadError, NavigationGuard, RecordFeedback } from "../RecordControls";
import { LoadingLine } from "../components/LoadingLine";
import { UnkeptDrafts } from "../draft/UnkeptDrafts";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { pendingDrafts } from "../hooks/useWindowDraft";
import type { GenerationResult, RebuildResult } from "../lib/generation";
import { readCommandResult } from "../lib/ipc";
import { useAnnouncement } from "../lib/announce";
import type { Feedback } from "../lib/recordFeedback";
import { getScheduleDashboard, type Schedule } from "../lib/schedules";
import { PlanWorkspace } from "./PlanWorkspace";
import { SetupChecklist } from "./SetupChecklist";
import { StaleCurrentNotice } from "./StaleCurrentNotice";
import { useCurrentSelection } from "./useCurrentSelection";

const DraftPage = lazy(() =>
  import("../draft/DraftPage").then((module) => ({
    default: module.DraftPage,
  })),
);

/**
 * The Schedule screen. It opens the plan named by `?id`, or else the current
 * plan, or else the most recent one; that fallback never changes the saved
 * current selection. `?open=issues` opens that panel once. `?open=generate`
 * shows the page that builds a new schedule instead, for as long as the
 * address says so. With no plans it shows what to set up first.
 */
export function ScheduleWorkspace() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const requestedId = params.get("id");
  const drafting = params.get("open") === "generate";
  const [setupRefresh, setSetupRefresh] = useState(0);
  // After deletion even a temporary fallback to the last result could
  // reopen the removed plan. Ordinary refreshes keep the current editor.
  const [lastDeleted, setLastDeleted] = useState("");
  const { data, stale, loading, error, reload } = useAsyncQuery(
    lastDeleted,
    async () => {
      const dashboard = readCommandResult(await getScheduleDashboard(true));
      const schedules = [
        ...dashboard.recent.map((item) => item.schedule),
        ...dashboard.older,
      ];
      return {
        dashboard,
        schedules,
        archivedCount: dashboard.archived_count ?? 0,
      };
    },
  );
  const loaded = stale ? null : data;
  const [notice, setNotice] = useState<Feedback | null>(null);
  const [generated, setGenerated] = useState<Schedule | null>(null);
  const [lastGenerationResult, setLastGenerationResult] =
    useState<GenerationResult | null>(null);
  const [lastRebuild, setLastRebuild] = useState<RebuildResult | null>(null);
  // A message from before the draft page would come back after it, even one
  // that was dismissed.
  if (drafting && notice) setNotice(null);
  // Where focus goes once the next plan (or the empty state) is on screen.
  const pendingFocus = useRef<"switch" | "removed" | "lost" | null>(null);
  const live = useRef<HTMLParagraphElement>(null);
  // Plan edits and current-schedule changes don't affect setup readiness.
  useOtherScreenChanges(() => {
    reload();
    setSetupRefresh((value) => value + 1);
  });
  const dashboard = loaded?.dashboard;
  const current = dashboard?.current ?? null;
  const resolvedId = requestedId ?? dashboard?.shown?.schedule.id ?? null;
  // Deletion and the draft page ask by themselves before they leave.
  const confirmedExit = useRef(false);
  function losesEdits(next: Location) {
    if (confirmedExit.current) return false;
    if (!pendingDrafts()) return false;
    const to = new URLSearchParams(next.search);
    if (next.pathname !== "/" || drafting || to.get("open") === "generate")
      return true;
    return (to.get("id") ?? dashboard?.shown?.schedule.id) !== resolvedId;
  }
  async function leaveAfterConfirmation(path: string, replace = false) {
    confirmedExit.current = true;
    try {
      await navigate(path, { replace });
    } finally {
      confirmedExit.current = false;
    }
  }
  // One-time address requests are removed once the plan they apply to (or
  // the empty state) is on screen, which has read them by then.
  const settled = requestedId !== null || loaded !== null || error !== "";
  useEffect(() => {
    if (drafting || !settled) return;
    if (!params.has("open") && !params.has("assignment")) return;
    const next = new URLSearchParams(params);
    next.delete("open");
    next.delete("assignment");
    next.delete("absent");
    next.delete("start");
    next.delete("end");
    setParams(next, { replace: true });
  }, [drafting, settled, params, setParams]);
  // Drafts are built, rebuilt and discarded on their own page.
  useEffect(() => {
    if (!drafting) return;
    return () => {
      pendingFocus.current = "switch";
      reload();
    };
  }, [drafting, reload]);
  // After switching plans, focus moves to the new plan's name. After a plan
  // is deleted, it moves to the heading of whatever replaces it.
  const opensPanel = params.has("open") || params.has("assignment");
  const openedId = useRef<string | null>(null);
  useEffect(() => {
    if (drafting) return;
    const before = openedId.current;
    openedId.current = resolvedId;
    // A link to another plan went away with the old one, and focus with it.
    // A panel that the address opens takes focus itself.
    if (
      pendingFocus.current === null &&
      before &&
      resolvedId &&
      before !== resolvedId &&
      !opensPanel &&
      document.activeElement === document.body
    )
      pendingFocus.current = "lost";
    const pending = pendingFocus.current;
    if (pending === null) return;
    if (!loaded && (pending === "removed" || !resolvedId)) return;
    const heading = document.getElementById("page-title");
    // A draft that was just added has no title until the list is read again.
    if (!heading && loading) return;
    pendingFocus.current = null;
    // The user may have moved on while the list was read.
    if (pending === "lost" && document.activeElement !== document.body) return;
    heading?.focus();
    if (pending !== "removed" && live.current)
      live.current.textContent = `Opened ${heading?.textContent ?? "schedule"}`;
  }, [drafting, resolvedId, loaded, loading, opensPanel]);
  const selection = useCurrentSelection(
    current?.setting_revision ?? null,
    (result, changed) => {
      setNotice(result);
      if (changed) reload();
    },
  );
  function created(result: GenerationResult) {
    setGenerated(result.schedule);
    setLastGenerationResult(result);
    reload();
  }
  function deleted(schedule: Schedule) {
    setNotice({
      message: `Deleted ${schedule.name}.`,
      stale: false,
      failed: false,
    });
    // The list still names the deleted plan, so the workspace waits for a
    // fresh one before choosing what to show.
    pendingFocus.current = "removed";
    setLastDeleted(schedule.id);
    void leaveAfterConfirmation("/", true);
  }
  // Assignment edits return a new revision without reloading the dashboard.
  // Keep duplicate plan labels current even after switching to another plan.
  const [editedRevisions, setEditedRevisions] = useState(
    () => new Map<string, number>(),
  );
  const schedules = useMemo(
    () =>
      loaded?.schedules.map((plan) => {
        const revision = editedRevisions.get(plan.id);
        return revision && revision > plan.revision
          ? { ...plan, revision }
          : plan;
      }) ?? [],
    [loaded, editedRevisions],
  );
  const shown =
    dashboard?.shown?.schedule.id === resolvedId ? dashboard.shown : null;
  const initial =
    schedules.find((s) => s.id === resolvedId) ??
    shown?.schedule ??
    (generated?.id === resolvedId ? generated : null);
  // The first one about a shift is shown. Those of the build count again for a
  // shift that the rebuild filled, once that is undone.
  const generationWarnings = useMemo(
    () =>
      [lastRebuild, lastGenerationResult].flatMap((run) =>
        run?.schedule.id === resolvedId ? run.warnings : [],
      ),
    [lastRebuild, lastGenerationResult, resolvedId],
  );
  const isCurrent =
    current?.kind === "current" && current.schedule.id === resolvedId;
  useAnnouncement(
    !drafting && !resolvedId && loading && !loaded && !error
      ? "Loading schedules…"
      : null,
  );
  const guard = (
    <NavigationGuard
      losesEdits={({ nextLocation }) => losesEdits(nextLocation)}
      onStay={() => {
        pendingFocus.current = null;
      }}
    />
  );
  if (drafting)
    return (
      <>
        <Suspense fallback={<LoadingLine text="Opening the draft page…" />}>
          <DraftPage
            schedules={loaded ? schedules : null}
            error={error}
            onReload={reload}
            onGenerated={created}
            onRebuilt={setLastRebuild}
            go={leaveAfterConfirmation}
          />
        </Suspense>
        {guard}
      </>
    );
  return (
    <section
      className="page page-workspace"
      aria-labelledby="page-title"
      aria-busy={loading && !loaded}
    >
      {current?.kind === "stale_setting" && (
        <StaleCurrentNotice busy={selection.busy} onClear={selection.clear} />
      )}
      <RecordFeedback
        feedback={notice}
        busy={selection.busy}
        onReload={() => {
          setNotice(null);
          reload();
        }}
        reloadLabel="Reload"
      />
      {error && <LoadError message={error} onRetry={reload} />}
      <UnkeptDrafts schedules={schedules} />
      {loaded && resolvedId && (
        <SetupChecklist variant="banner" refresh={setupRefresh} />
      )}
      {resolvedId ? (
        <PlanWorkspace
          key={resolvedId}
          scheduleId={resolvedId}
          initial={initial}
          initialOpenShifts={
            shown?.open_shift_count ??
            dashboard?.recent.find((r) => r.schedule.id === resolvedId)
              ?.open_shift_count ??
            null
          }
          kind={
            isCurrent
              ? "current"
              : requestedId === null && current?.kind !== "current"
                ? "most_recent"
                : null
          }
          current={current}
          schedules={schedules}
          generationWarnings={generationWarnings}
          onEdited={({ id, revision }) =>
            setEditedRevisions((prior) => new Map(prior).set(id, revision))
          }
          onPlansChanged={reload}
          onDeleted={deleted}
          onGenerate={() => void navigate("/?open=generate")}
          onSwitch={() => {
            pendingFocus.current = "switch";
          }}
        />
      ) : (
        <>
          <header className="page-header">
            <div className="page-heading">
              <h1 id="page-title" tabIndex={-1} className="ws-title">
                Schedule
              </h1>
              {loaded && (
                <p className="page-lede">
                  {loaded.archivedCount > 0
                    ? "No schedule is active. Go through the setup list below, then build the next one."
                    : "No schedules yet. Go through the setup list below, then build your first one."}
                </p>
              )}
            </div>
            {loaded && (
              <div className="page-actions">
                <Link className="btn btn-primary" to="/?open=generate">
                  New schedule
                </Link>
              </div>
            )}
          </header>
          {loading && !loaded && !error && (
            <p className="status-line">Loading schedules…</p>
          )}
          {loaded && (
            <>
              <SetupChecklist variant="full" refresh={setupRefresh} />
              {loaded.archivedCount > 0 && (
                <p className="ws-archived-note">
                  <Link to="/schedules?show=archived">
                    {loaded.archivedCount}{" "}
                    {loaded.archivedCount === 1
                      ? "archived schedule"
                      : "archived schedules"}{" "}
                    in All schedules
                  </Link>
                </p>
              )}
            </>
          )}
        </>
      )}
      {guard}
      <p ref={live} className="visually-hidden" aria-live="polite" />
    </section>
  );
}
