import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Confirmation, LoadError, RecordFeedback } from "./RecordControls";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useTablistKeys } from "./hooks/useTablistKeys";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { readCommandResult } from "./lib/ipc";
import { displayLocalDate } from "./lib/localDate";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "./lib/recordFeedback";
import {
  archiveSchedule,
  getCurrentSchedule,
  listSchedules,
  type CurrentSchedule,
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
const FairnessHistory = lazy(() =>
  import("./schedule/FairnessHistory").then((m) => ({
    default: m.FairnessHistory,
  })),
);

type IndexFilter = Exclude<ScheduleFilter, "current">;
const filters: readonly { value: IndexFilter; label: string }[] = [
  { value: "non_archived", label: "Active" },
  { value: "draft", label: "Drafts" },
  { value: "final", label: "Final" },
  { value: "archived", label: "Archived" },
  { value: "all", label: "All" },
];

function friendlyDate(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime())
    ? iso
    : parsed.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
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
  if (plans.error)
    return <LoadError message={plans.error} onRetry={plans.reload} />;
  if (!plans.data) return <p role="status">Loading schedules…</p>;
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

  const [tool, setTool] = useState<"compare" | "copy" | "history" | null>(null);
  const [search, setSearch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{
    filter: IndexFilter;
    rows: readonly Schedule[];
    current: CurrentSchedule;
  } | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Schedule | null>(null);
  const [archiving, setArchiving] = useState(false);

  const selection = useCurrentSelection(
    loaded?.current.setting_revision ?? null,
    (result, changed) => {
      setFeedback(result);
      if (changed) setRefresh((v) => v + 1);
    },
  );

  useOtherScreenChanges(() => setRefresh((value) => value + 1));

  useEffect(() => {
    let canceled = false;
    Promise.all([listSchedules(filter), getCurrentSchedule()]).then(
      ([rows, current]) => {
        if (canceled) return;
        try {
          setLoaded({
            filter,
            rows: readCommandResult(rows),
            current: readCommandResult(current),
          });
          setError("");
        } catch (e) {
          setError(errorText(e));
        }
      },
      (e: unknown) => {
        if (!canceled) setError(errorText(e));
      },
    );
    return () => {
      canceled = true;
    };
  }, [filter, refresh]);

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

  async function confirmArchive() {
    if (!archiveTarget || archiving) return;
    setArchiving(true);
    setFeedback(null);
    try {
      const result = await archiveSchedule(
        archiveTarget.id,
        archiveTarget.revision,
      );
      mutationFeedback(
        result,
        () => {
          setArchiveTarget(null);
          setRefresh((v) => v + 1);
        },
        setFeedback,
        `Archived ${archiveTarget.name}.`,
      );
      if (result.status !== "success" && result.status !== "no_change") {
        setArchiveTarget(null);
      }
    } catch (e) {
      setArchiveTarget(null);
      setFeedback({ message: errorText(e), stale: false, failed: true });
    } finally {
      setArchiving(false);
    }
  }

  const current = loaded?.current;
  const query = search.trim().toLowerCase();
  const rows = loaded?.rows.filter((s) => s.name.toLowerCase().includes(query));
  const stale = loaded !== null && loaded.filter !== filter;
  const currentId = current?.kind === "current" ? current.schedule.id : null;

  return (
    <section className="page" aria-labelledby="page-title">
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
        <button className="btn" onClick={() => setTool("history")}>
          Fairness history…
        </button>
      </div>
      {tool && (
        <Suspense fallback={<p role="status">Loading schedule tools…</p>}>
          {tool === "history" ? (
            <FairnessHistory onClose={() => setTool(null)} />
          ) : (
            <PlanPicker tool={tool} onClose={() => setTool(null)} />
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
          setRefresh((v) => v + 1);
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
              role="tab"
              aria-selected={filter === item.value}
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
          {query && loaded && (
            <>
              <span className="fine-print display">
                {rows?.length ?? 0} of {loaded.rows.length}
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

      {error && (
        <LoadError message={error} onRetry={() => setRefresh((v) => v + 1)} />
      )}
      {!loaded && !error && (
        <p className="status-line" role="status">
          Loading schedules…
        </p>
      )}
      {rows && rows.length === 0 && !stale && (
        <div className="empty">
          <h2>No schedules found</h2>
          <p>
            {query
              ? "No schedules match that name."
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
          className={stale ? "table-wrap is-refreshing" : "table-wrap"}
          inert={stale}
          aria-busy={stale}
        >
          <table className="data-table all-table">
            <caption className="visually-hidden">
              Saved schedules,{" "}
              {filters.find((f) => f.value === loaded?.filter)?.label}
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
                      </Link>
                    </td>
                    <td className="display all-dates">
                      {displayLocalDate(schedule.start_date)} to{" "}
                      {displayLocalDate(schedule.end_date)}
                    </td>
                    <td>
                      <span className="cluster all-tags">
                        <PlanTags schedule={schedule} current={isCurr} />
                      </span>
                    </td>
                    <td className="muted">
                      {friendlyDate(schedule.updated_at)}
                    </td>
                    <td className="actions">
                      <Link
                        className="btn btn-sm"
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
          onConfirm={() => void confirmArchive()}
          onCancel={() => setArchiveTarget(null)}
        >
          <p>
            <strong>{archiveTarget.name}</strong> (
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
