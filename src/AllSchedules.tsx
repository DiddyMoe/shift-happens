import { lazy, Suspense, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import {
  Confirmation,
  DraftNavigationGuard,
  LoadError,
  RecordFeedback,
} from "./RecordControls";
import { useRecordMutation } from "./hooks/useRecordMutation";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { useLocalToday } from "./hooks/useLocalToday";
import { displayLocalDate, moveDate } from "./lib/localDate";
import { getSettings, readCommandResult } from "./lib/ipc";
import { textSearchKey } from "./lib/text";
import {
  archiveSchedule,
  getCurrentSchedule,
  listSchedules,
  planChoiceDetails,
  planLabel,
  type Schedule,
  type ScheduleFilter,
} from "./lib/schedules";
import { PlanTags } from "./schedule/PlanTags";
import { useCurrentSelection } from "./schedule/useCurrentSelection";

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

type IndexFilter =
  Exclude<ScheduleFilter, "current" | "all_finals"> | "due" | "awaiting";
const filters: readonly { value: IndexFilter; label: string }[] = [
  { value: "non_archived", label: "Active" },
  { value: "draft", label: "Drafts" },
  { value: "due", label: "Due soon" },
  { value: "awaiting", label: "Awaiting publication" },
  { value: "final", label: "Final" },
  { value: "archived", label: "Archived" },
  { value: "all", label: "All" },
];

const updatedDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function friendlyDate(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : updatedDate.format(parsed);
}

/** Every saved schedule. Opening one shows it in the Schedule workspace. */
export function AllSchedules() {
  const [params] = useSearchParams();
  const legacyId = params.get("id");
  if (legacyId)
    return <Navigate replace to={`/?id=${encodeURIComponent(legacyId)}`} />;
  return <ScheduleIndex />;
}

function PlanPicker({
  tool,
  onClose,
}: {
  tool: "copy" | "compare";
  onClose: () => void;
}) {
  const plans = useCommandQuery(tool, () =>
    listSchedules(tool === "compare" ? "draft" : "all"),
  );
  useOtherScreenChanges(() => {
    if (tool === "compare") plans.reload();
  });
  if (plans.error || !plans.data || plans.stale)
    return (
      <div className="cluster">
        {plans.error ? (
          <LoadError message={plans.error} onRetry={plans.reload} />
        ) : (
          <p role="status">Loading schedules…</p>
        )}
        <button className="btn btn-sm" onClick={onClose}>
          Cancel
        </button>
      </div>
    );
  return tool === "copy" ? (
    <CopyWeek plans={plans.data} onClose={onClose} />
  ) : (
    <CompareDrafts plans={plans.data} onClose={onClose} />
  );
}

function ScheduleIndex() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const urlFilter = params.get("show");
  const filter: IndexFilter =
    filters.find((item) => item.value === urlFilter)?.value ?? "non_archived";

  const today = useLocalToday();
  const settings = useCommandQuery("publication", getSettings);
  const target = settings.currentData?.find(
    (s) => s.key === "publication_lead_days",
  )?.value;
  const lead = target?.kind === "integer" ? target.value : null;
  const [tool, setTool] = useState<
    "compare" | "copy" | "import" | "history" | "coverage" | null
  >(null);
  const [search, setSearch] = useState("");
  // These pairs of tabs share a database query. Apply the narrower filter
  // locally, including when the tab changes during an in-flight read.
  const sourceFilter =
    filter === "due" ? "draft" : filter === "awaiting" ? "final" : filter;
  const {
    data: loaded,
    error,
    reload,
    loading,
    stale,
  } = useAsyncQuery(sourceFilter, async () => {
    const [rows, current] = await Promise.all([
      listSchedules(sourceFilter).then(readCommandResult),
      getCurrentSchedule().then(readCommandResult),
    ]);
    return { rows, current };
  });
  const { busy: archiving, run, feedback, setFeedback } = useRecordMutation();
  const [archiveTarget, setArchiveTarget] = useState<Schedule | null>(null);
  const details = useMemo(
    () => planChoiceDetails(loaded?.rows ?? []),
    [loaded],
  );
  const [publishing, setPublishing] = useState<Schedule | null>(null);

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
  });

  function setFilter(next: IndexFilter) {
    const updated = new URLSearchParams(params);
    if (next === "non_archived") updated.delete("show");
    else updated.set("show", next);
    setParams(updated, { replace: true });
  }
  const onTabKeyDown = useTablistKeys(
    filters.map((f) => f.value),
    filter,
    setFilter,
  );

  function confirmArchive() {
    if (!archiveTarget) return;
    void run(() => archiveSchedule(archiveTarget.id, archiveTarget.revision), {
      success: `Archived ${archiveTarget.name}.`,
      onSuccess: () => {
        setArchiveTarget(null);
        reload();
      },
      onFailure: () => setArchiveTarget(null),
    });
  }

  const current = loaded?.current;
  const query = textSearchKey(search.trim());
  const deadlines = useMemo(() => {
    const dates = new Map<string, string>();
    if (lead !== null)
      for (const s of loaded?.rows ?? []) {
        if (s.status === "draft" && !s.archived_at)
          dates.set(s.id, moveDate(s.start_date, -lead));
      }
    return dates;
  }, [lead, loaded]);
  const through = moveDate(today, 7) || "9999-12-31";
  const tabRows = useMemo(() => {
    if (!loaded || stale) return;
    // Number all matching finals before hiding the ones already published.
    if (filter === "awaiting")
      return loaded.rows.filter((plan) => !plan.published_on);
    if (filter !== "due") return loaded.rows;
    if (lead === null) return;
    return loaded.rows.filter((s) => {
      const due = deadlines.get(s.id);
      return due && due <= through && s.end_date >= today;
    });
  }, [loaded, stale, filter, lead, deadlines, through, today]);
  const names = useMemo(
    () => tabRows?.map((s) => textSearchKey(s.name)),
    [tabRows],
  );
  const rows =
    query && names
      ? tabRows?.filter((_, i) => names[i]!.includes(query))
      : tabRows;
  const currentId = current?.kind === "current" ? current.schedule.id : null;

  return (
    <section className="page" aria-labelledby="page-title">
      {/* Filters preserve dialogs. A legacy schedule ID redirects off the page. */}
      <DraftNavigationGuard guardSearch={(next) => !!next.get("id")} />
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">All schedules</h1>
          <p className="page-lede">
            Open, compare, set as current, or archive your saved schedules.
          </p>
        </div>
        <div className="page-actions">
          <Link className="btn btn-primary" to="/?open=generate">
            Generate schedule…
          </Link>
        </div>
      </header>

      <div className="cluster review-tools">
        <button className="btn" onClick={() => setTool("compare")}>
          Compare drafts…
        </button>
        <button className="btn" onClick={() => setTool("copy")}>
          Copy a week…
        </button>
        <button className="btn" onClick={() => setTool("import")}>
          Import a schedule…
        </button>
        <button className="btn" onClick={() => setTool("history")}>
          Fairness history…
        </button>
        <button className="btn" onClick={() => setTool("coverage")}>
          Coverage history…
        </button>
      </div>
      {publishing && (
        <Suspense fallback={<p role="status">Loading publication…</p>}>
          <RosterChanges
            source="published"
            schedule={publishing}
            detail={details.get(publishing.id)}
            onClose={() => setPublishing(null)}
            onRecorded={() => {
              setPublishing(null);
              setFeedback({
                message: `Recorded publication for ${publishing.name}.`,
                failed: false,
                stale: false,
              });
              reload();
            }}
          />
        </Suspense>
      )}
      {tool && (
        <Suspense fallback={<p role="status">Loading schedule tools…</p>}>
          {tool === "import" ? (
            <ImportSchedule onClose={() => setTool(null)} />
          ) : tool === "history" || tool === "coverage" ? (
            <FairnessHistory
              mode={tool}
              onClose={() => {
                if (tool === "coverage") reload();
                setTool(null);
              }}
            />
          ) : (
            <PlanPicker key={tool} tool={tool} onClose={() => setTool(null)} />
          )}
        </Suspense>
      )}
      {current?.kind === "stale_setting" && (
        <p className="notice notice-warn">
          <span>
            The saved current schedule is missing or archived.{" "}
            <Link to="/">Review it in Schedule</Link>
          </span>
        </p>
      )}

      <RecordFeedback
        feedback={feedback}
        busy={selection.busy || archiving}
        onReload={() => {
          setFeedback(null);
          reload();
        }}
        reloadLabel="Reload schedules"
      />

      <div className="tabs-bar">
        <div
          className="tabs"
          role="tablist"
          aria-label="Filter schedules"
          onKeyDown={onTabKeyDown}
        >
          {filters.map((item) => (
            <button
              key={item.value}
              type="button"
              {...tabProps(filter === item.value)}
              className="tab"
              onClick={() => setFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="tabs-bar-controls">
          <input
            type="search"
            className="all-search-input"
            aria-label="Search schedules"
            placeholder="Filter by schedule name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {query && tabRows && (
            <>
              <span className="fine-print display">
                {rows?.length ?? 0} of {tabRows.length}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setSearch("")}
              >
                Clear
              </button>
            </>
          )}
        </div>
      </div>

      {settings.error && (
        <LoadError message={settings.error} onRetry={settings.reload} />
      )}
      {filter === "awaiting" && (
        <p className="field-help">
          Active final schedules with no publication date. Review any changes,
          then record when staff received the roster. Printing or exporting
          leaves it on this list.
        </p>
      )}
      {filter === "due" && !settings.error && !settings.loading && (
        <p className="field-help">
          {lead === null
            ? "Publication reminders are off."
            : `Drafts due through ${through}, including overdue schedules that haven’t ended. Target · ${lead === 0 ? "Start day" : lead + (lead === 1 ? " day" : " days") + " before start"}.`}{" "}
          <Link to="/settings?tab=rules">Publication settings</Link>
        </p>
      )}
      {error && <LoadError message={error} onRetry={reload} />}
      {(loading || (filter === "due" && settings.loading)) && !rows?.length && (
        <p className="status-line" role="status">
          Loading schedules…
        </p>
      )}
      {rows && rows.length === 0 && !loading && !error && (
        <div className="empty">
          <h2>No schedules found</h2>
          <p>
            {query
              ? "No schedules match that name."
              : filter === "awaiting"
                ? "No active finals are awaiting publication."
                : filter === "due"
                  ? "No upcoming drafts are due in the next seven days or overdue."
                  : filter === "non_archived" || filter === "all"
                    ? "Generate a new draft schedule to get started."
                    : "No schedules match this category."}
          </p>
          <div className="cluster" style={{ marginTop: 12 }}>
            {query && (
              <button
                type="button"
                className="btn"
                onClick={() => setSearch("")}
              >
                Clear search
              </button>
            )}
            <Link className="btn btn-primary" to="/?open=generate">
              Generate schedule…
            </Link>
          </div>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div
          className="table-wrap"
          inert={loading || !!error}
          aria-busy={loading}
        >
          <table className="data-table all-table">
            <caption className="visually-hidden">
              Saved schedules, {filters.find((f) => f.value === filter)?.label}
            </caption>
            <thead>
              <tr>
                <th scope="col">Schedule</th>
                <th scope="col">Dates</th>
                <th scope="col">Status</th>
                <th scope="col">Updated</th>
                <th scope="col" className="actions">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((schedule) => {
                const isCurr = schedule.id === currentId;
                const archived = schedule.archived_at !== null;
                const deadline = deadlines.get(schedule.id);
                const label = [planLabel(schedule), details.get(schedule.id)]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <tr
                    key={schedule.id}
                    className="all-row-clickable"
                    onClick={(event) => {
                      if (
                        (event.target as HTMLElement).closest("a, button") !==
                        null
                      )
                        return;
                      void navigate(`/?id=${encodeURIComponent(schedule.id)}`);
                    }}
                  >
                    <td>
                      <Link to={`/?id=${encodeURIComponent(schedule.id)}`}>
                        {schedule.name}
                        {details.has(schedule.id) && (
                          <span className="fine-print">
                            {" "}
                            · {details.get(schedule.id)}
                          </span>
                        )}
                      </Link>
                      {deadline && (
                        <div className="all-deadline">
                          <span
                            className={
                              deadline <= through && schedule.end_date >= today
                                ? "tag tag-warn"
                                : "fine-print"
                            }
                          >
                            {schedule.end_date < today
                              ? "Target"
                              : deadline < today
                                ? "Overdue"
                                : deadline === today
                                  ? "Due today"
                                  : "Publish by"}{" "}
                            · {deadline}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="display all-dates">
                      {displayLocalDate(schedule.start_date)} to{" "}
                      {displayLocalDate(schedule.end_date)}
                    </td>
                    <td>
                      <span className="cluster all-tags">
                        <PlanTags schedule={schedule} current={isCurr} />
                        {schedule.status === "final" &&
                          (schedule.published_on ? (
                            <span className="fine-print">
                              Published{" "}
                              {displayLocalDate(schedule.published_on)}
                            </span>
                          ) : (
                            !archived && (
                              <button
                                className="btn btn-sm publication-action"
                                type="button"
                                onClick={() => setPublishing(schedule)}
                                aria-haspopup="dialog"
                                aria-label={`Awaiting publication. Review changes and record publication for ${label}`}
                              >
                                {filter === "awaiting"
                                  ? "Record publication…"
                                  : "Awaiting publication →"}
                              </button>
                            )
                          ))}
                      </span>
                    </td>
                    <td className="muted">
                      {friendlyDate(schedule.updated_at)}
                    </td>
                    <td className="actions">
                      <Link
                        className="btn btn-sm"
                        aria-label={`Open ${schedule.status} · ${label}`}
                        to={`/?id=${encodeURIComponent(schedule.id)}`}
                      >
                        Open
                      </Link>
                      {!archived && !isCurr && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={selection.busy || archiving}
                          onClick={() => selection.set(schedule.id)}
                        >
                          Set current
                        </button>
                      )}
                      {!archived && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={selection.busy || archiving}
                          onClick={() => setArchiveTarget(schedule)}
                        >
                          Archive
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {archiveTarget && (
        <Confirmation
          title={`Archive ${archiveTarget.name}?`}
          confirmLabel="Archive schedule"
          busyLabel="Archiving…"
          danger
          busy={archiving}
          onConfirm={confirmArchive}
          onCancel={() => setArchiveTarget(null)}
        >
          <p>
            <strong>{archiveTarget.name}</strong>
            {details.has(archiveTarget.id) &&
              " · " + details.get(archiveTarget.id)}{" "}
            (
            <span className="display">
              {displayLocalDate(archiveTarget.start_date)} to{" "}
              {displayLocalDate(archiveTarget.end_date)}
            </span>
            ) will move to <strong>Archived</strong> as a read-only record.
            Archiving cannot be undone.
          </p>
        </Confirmation>
      )}
    </section>
  );
}
