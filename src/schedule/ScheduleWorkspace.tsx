import { useAsyncQuery } from "../hooks/useCommandQuery";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useSearchParams } from "react-router";
import {
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { pendingDrafts } from "../hooks/useWindowDraft";
import type { GenerationResult } from "../lib/generation";
import { readCommandResult } from "../lib/ipc";
import { useAnnouncement } from "../lib/announce";
import type { Feedback } from "../lib/recordFeedback";
import {
  getScheduleDashboard,
  scheduleHref,
  type Schedule,
} from "../lib/schedules";
import { PlanWorkspace } from "./PlanWorkspace";
import { SetupChecklist } from "./SetupChecklist";
import { StaleCurrentNotice } from "./StaleCurrentNotice";
import { useCurrentSelection } from "./useCurrentSelection";

const GenerateDialog = lazy(() =>
  import("./GenerateDialog").then((module) => ({
    default: module.GenerateDialog,
  })),
);

/**
 * The Schedule screen. It opens the plan named by `?id`, or else the current
 * plan, or else the most recent one; that fallback never changes the saved
 * current selection. `?open=generate` and `?open=issues` open those dialogs
 * once. With no plans it shows what to set up before generating.
 */
export function ScheduleWorkspace() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const requestedId = params.get("id");
  const openRequest = params.get("open");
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
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<Schedule | null>(null);
  const [lastGenerationResult, setLastGenerationResult] =
    useState<GenerationResult | null>(null);
  const [seenOpenRequest, setSeenOpenRequest] = useState<string | null>(null);
  if (openRequest !== seenOpenRequest) {
    setSeenOpenRequest(openRequest);
    if (openRequest === "generate") setGenerating(true);
  }
  // What follows the Generate dialog once it closes; undefined while open.
  const afterGenerate = useRef<"draft" | "issues" | null | undefined>(
    undefined,
  );
  // Where focus goes once the next plan (or the empty state) is on screen.
  const pendingFocus = useRef<"switch" | "removed" | null>(null);
  const live = useRef<HTMLParagraphElement>(null);
  // Plan edits and current-schedule changes don't affect setup readiness.
  useOtherScreenChanges(() => {
    reload();
    setSetupRefresh((value) => value + 1);
  });
  const dashboard = loaded?.dashboard;
  const current = dashboard?.current ?? null;
  const resolvedId = requestedId ?? dashboard?.shown?.schedule.id ?? null;
  const [notesFor, setNotesFor] = useState<string | null>(null);
  const hasUnsavedNotes = notesFor !== null && notesFor === resolvedId;
  // Generation and deletion already confirm the loss of notes in their dialogs.
  const confirmedExit = useRef(false);
  const blocker = useBlocker(({ nextLocation }) => {
    if (confirmedExit.current) return false;
    if (!pendingDrafts()) return false;
    if (nextLocation.pathname !== "/") return true;
    const nextId =
      new URLSearchParams(nextLocation.search).get("id") ??
      dashboard?.shown?.schedule.id;
    return nextId !== resolvedId;
  });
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
    if (!settled || (!params.has("open") && !params.has("assignment"))) return;
    const next = new URLSearchParams(params);
    next.delete("open");
    next.delete("assignment");
    next.delete("absent");
    setParams(next, { replace: true });
  }, [settled, params, setParams]);
  // After switching plans, focus moves to the new plan's name. After a plan
  // is deleted, it moves to the heading of whatever replaces it.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (pending === null || (pending === "removed" ? !loaded : !resolvedId))
      return;
    pendingFocus.current = null;
    const heading = document.getElementById("page-title");
    heading?.focus();
    if (pending === "switch" && live.current)
      live.current.textContent = `Opened ${heading?.textContent ?? "schedule"}`;
  }, [resolvedId, loaded]);
  useEffect(() => {
    if (generating || afterGenerate.current === undefined) return;
    const next = afterGenerate.current;
    afterGenerate.current = undefined;
    if (next === "draft") document.getElementById("page-title")?.focus();
    else if (next === null) document.getElementById("ws-generate")?.focus();
  }, [generating]);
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
    void leaveAfterConfirmation(scheduleHref(result.schedule.id));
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
  function closeGenerate(next: "draft" | "issues" | null) {
    afterGenerate.current = next;
    setGenerating(false);
    if (next === "issues" && generated)
      setParams({ id: generated.id, open: "issues" }, { replace: true });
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
  const isCurrent =
    current?.kind === "current" && current.schedule.id === resolvedId;
  useAnnouncement(
    !resolvedId && loading && !loaded && !error ? "Loading schedules…" : null,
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
          generationWarnings={
            lastGenerationResult?.schedule.id === resolvedId
              ? lastGenerationResult.warnings
              : undefined
          }
          onDraftNotesChange={setNotesFor}
          onEdited={({ id, revision }) =>
            setEditedRevisions((prior) => new Map(prior).set(id, revision))
          }
          onPlansChanged={reload}
          onDeleted={deleted}
          onGenerate={() => setGenerating(true)}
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
                  No schedules yet. Review your setup checklist below, then
                  generate your first draft.
                </p>
              )}
            </div>
            {loaded && (
              <div className="page-actions">
                <button
                  id="ws-generate"
                  type="button"
                  className="btn btn-primary"
                  aria-haspopup="dialog"
                  onClick={() => setGenerating(true)}
                >
                  Generate…
                </button>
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
      {blocker.state === "blocked" && (
        <DirtySwitchDialog
          subject={pendingDrafts()}
          onCancel={blocker.reset}
          onDiscard={() => {
            setGenerating(false);
            blocker.proceed();
          }}
        />
      )}
      {generating && (
        <Suspense
          fallback={
            <p className="status-line" role="status">
              Loading schedule generator…
            </p>
          }
        >
          <GenerateDialog
            hasUnsavedNotes={hasUnsavedNotes}
            onCreated={created}
            onClose={closeGenerate}
          />
        </Suspense>
      )}
      <p ref={live} className="visually-hidden" aria-live="polite" />
    </section>
  );
}
