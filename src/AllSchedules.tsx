import { lazy, Suspense, useId, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { MenuChevron, Popover } from "./Popover";
import {
  Confirmation,
  DraftNavigationGuard,
  LoadError,
  RecordFeedback,
} from "./RecordControls";
import { useRecordMutation } from "./hooks/useRecordMutation";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { panelProps, tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { useLocalToday } from "./hooks/useLocalToday";
import {
  displayLocalDate,
  displayLocalDateWithWeekday,
  moveDate,
} from "./lib/localDate";
import { getSettings, readCommandResult } from "./lib/ipc";
import { textSearchKey } from "./lib/text";
import {
  archiveSchedule,
  getCurrentSchedule,
  getScheduleDashboard,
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
const primaryTabs: readonly {
  value: "non_archived" | "archived" | "all";
  label: string;
}[] = [
  { value: "non_archived", label: "Active" },
  { value: "archived", label: "Archived" },
  { value: "all", label: "All" },
];
const activeSubfilters: readonly {
  value: "draft" | "due" | "awaiting" | "final";
  label: string;
}[] = [
  { value: "draft", label: "Drafts" },
  { value: "due", label: "Due soon" },
  { value: "awaiting", label: "Awaiting publication" },
  { value: "final", label: "Final" },
];
const filters: readonly { value: IndexFilter; label: string }[] = [
  ...primaryTabs,
  ...activeSubfilters,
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
  // The last read stays through reloads; no data means unknown, not off.
  const target = settings.data?.find(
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
    const [rows, current, activeSummary, dashboard] = await Promise.all([
      listSchedules(sourceFilter).then(readCommandResult),
      getCurrentSchedule().then(readCommandResult),
      sourceFilter === "non_archived"
        ? Promise.resolve(null)
        : listSchedules("non_archived").then(readCommandResult),
      getScheduleDashboard(false)
        .then(readCommandResult)
        .catch(() => null),
    ]);
    const openCounts = new Map<string, number>();
    if (dashboard) {
      if (dashboard.shown)
        openCounts.set(
          dashboard.shown.schedule.id,
          dashboard.shown.open_shift_count,
        );
      for (const item of dashboard.recent) {
        openCounts.set(item.schedule.id, item.open_shift_count);
      }
    }
    return {
      rows,
      current,
      activeSummary: activeSummary ?? rows,
      openCounts,
    };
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
  const activePrimaryTab: "non_archived" | "archived" | "all" =
    filter === "archived" || filter === "all" ? filter : "non_archived";
  const onTabKeyDown = useTablistKeys(
    primaryTabs.map((f) => f.value),
    activePrimaryTab,
    setFilter,
  );
  const tabsId = useId();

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
    if (lead === null) return settings.data ? [] : undefined;
    return loaded.rows.filter((s) => {
      const due = deadlines.get(s.id);
      return due && due <= through && s.end_date >= today;
    });
  }, [loaded, stale, filter, lead, settings.data, deadlines, through, today]);
  const names = useMemo(
    () => tabRows?.map((s) => textSearchKey(s.name)),
    [tabRows],
  );
  const rows =
    query && names
      ? tabRows?.filter((_, i) => names[i]!.includes(query))
      : tabRows;
  const currentId = current?.kind === "current" ? current.schedule.id : null;
  const openCounts = loaded?.openCounts;

  const runwayPlans = useMemo(() => {
    const active = loaded?.activeSummary;
    if (!active || active.length === 0) return [];
    return [...active]
      .filter((s) => !s.archived_at)
      .sort((a, b) => a.start_date.localeCompare(b.start_date))
      .slice(-5);
  }, [loaded?.activeSummary]);

  const tabCounts = useMemo(() => {
    const active = loaded?.activeSummary;
    if (!active) return null;
    let drafts = 0;
    let finals = 0;
    let due = 0;
    let awaiting = 0;
    for (const s of active) {
      if (s.archived_at) continue;
      if (s.status === "draft") {
        drafts += 1;
        if (lead !== null) {
          const targetDate = moveDate(s.start_date, -lead);
          if (targetDate && targetDate <= through && s.end_date >= today) {
            due += 1;
          }
        }
      } else if (s.status === "final") {
        finals += 1;
        if (!s.published_on) awaiting += 1;
      }
    }
    return {
      non_archived: drafts + finals,
      draft: drafts,
      due,
      awaiting,
      final: finals,
    };
  }, [loaded?.activeSummary, lead, through, today]);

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
          <button
            type="button"
            className="btn"
            onClick={() => setTool("import")}
          >
            Import schedule…
          </button>
          <Popover
            label={
              <>
                Tools
                <MenuChevron />
              </>
            }
            ariaLabel="Schedule comparison and history tools"
            className="btn"
            panelLabel="Schedule tools"
            panelClassName="menu"
          >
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
          <Link className="btn btn-primary" to="/?open=generate">
            Generate schedule…
          </Link>
        </div>
      </header>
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
          aria-label="Schedule lifecycle"
          onKeyDown={onTabKeyDown}
        >
          {primaryTabs.map((item) => {
            const count =
              item.value === "non_archived" && tabCounts
                ? tabCounts.non_archived
                : null;
            return (
              <button
                key={item.value}
                type="button"
                {...tabProps(
                  activePrimaryTab === item.value,
                  `${tabsId}-${item.value}`,
                )}
                className="tab"
                onClick={() => setFilter(item.value)}
              >
                <span>{item.label}</span>
                {count !== null && count > 0 && (
                  <span className="all-tab-badge">{count}</span>
                )}
              </button>
            );
          })}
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

      <div
        className="tab-panel"
        {...panelProps(`${tabsId}-${activePrimaryTab}`)}
      >
        {activePrimaryTab === "non_archived" && (
          <div
            className="all-subfilters"
            role="group"
            aria-label="Narrow active schedules"
          >
            <span className="all-subfilters-label">Stage</span>
            {activeSubfilters.map((item) => {
              const count = tabCounts ? tabCounts[item.value] : null;
              const active = filter === item.value;
              const badgeClass =
                item.value === "due" && count
                  ? "all-tab-badge is-warn"
                  : item.value === "awaiting" && count
                    ? "all-tab-badge is-info"
                    : "all-tab-badge";
              return (
                <button
                  key={item.value}
                  type="button"
                  className="pill"
                  aria-pressed={active}
                  onClick={() =>
                    setFilter(active ? "non_archived" : item.value)
                  }
                >
                  <span>{item.label}</span>
                  {count !== null && count > 0 && (
                    <span className={badgeClass}>{count}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {activePrimaryTab === "non_archived" && runwayPlans.length > 0 && (
          <section className="all-runway" aria-label="Schedule coverage runway">
            <div className="all-runway-head">
              <strong>Schedule runway</strong>
              <span className="fine-print">
                Chronological view of active drafts and finals
              </span>
            </div>
            <div className="all-runway-strip">
              {runwayPlans.map((plan) => {
                const isCurr = plan.id === currentId;
                const open = openCounts?.get(plan.id);
                const tone =
                  plan.status === "final"
                    ? plan.published_on
                      ? "is-published"
                      : "is-final"
                    : "is-draft";
                return (
                  <Link
                    key={plan.id}
                    to={`/?id=${encodeURIComponent(plan.id)}`}
                    className={`all-runway-card ${tone}${isCurr ? " is-current" : ""}`}
                  >
                    <div className="all-runway-top">
                      {isCurr && (
                        <span
                          className="ws-status-dot"
                          title="Current schedule"
                          aria-hidden="true"
                        />
                      )}
                      <strong className="all-runway-name">{plan.name}</strong>
                    </div>
                    <span className="all-runway-dates">
                      {displayLocalDate(plan.start_date)} –{" "}
                      {displayLocalDate(plan.end_date)}
                    </span>
                    <span className="all-runway-meta">
                      {plan.status === "final"
                        ? plan.published_on
                          ? "✓ Published"
                          : "Final · Awaiting pub."
                        : open !== undefined
                          ? open > 0
                            ? `Draft · ${open} open`
                            : "Draft · 0 open"
                          : "Draft"}
                    </span>
                  </Link>
                );
              })}
              <Link to="/?open=generate" className="all-runway-card is-add">
                <strong>+ Generate next…</strong>
                <span className="all-runway-meta">Start a new draft</span>
              </Link>
            </div>
          </section>
        )}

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
        {filter === "due" && settings.data && !settings.error && (
          <p className="field-help">
            {lead === null
              ? "Publication reminders are off."
              : `Drafts due through ${through}, including overdue schedules that haven’t ended. Target · ${lead === 0 ? "Start day" : lead + (lead === 1 ? " day" : " days") + " before start"}.`}{" "}
            <Link to="/settings?tab=rules">Publication settings</Link>
          </p>
        )}
        {error && <LoadError message={error} onRetry={reload} />}
        {(loading ||
          (filter === "due" && !settings.data && settings.loading)) &&
          !rows?.length && (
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
                    ? lead === null
                      ? "Publication reminders are turned off. Turn them on in Settings to track due drafts."
                      : "No upcoming drafts are due in the next seven days or overdue."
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
              {filter === "due" && lead === null && (
                <Link className="btn" to="/settings?tab=rules">
                  Publication settings
                </Link>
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
                Saved schedules,{" "}
                {filters.find((f) => f.value === filter)?.label}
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
                  const openCount = openCounts?.get(schedule.id);
                  const label = [planLabel(schedule), details.get(schedule.id)]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <tr
                      key={schedule.id}
                      className="all-row-clickable"
                      onClick={(event) => {
                        if (
                          (event.target as HTMLElement).closest(
                            "a, button, [popover]",
                          ) !== null
                        )
                          return;
                        void navigate(
                          `/?id=${encodeURIComponent(schedule.id)}`,
                        );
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
                        {!archived && (
                          <div className="all-stepper" aria-hidden="true">
                            <span
                              className={
                                schedule.status === "draft"
                                  ? "is-active"
                                  : "is-done"
                              }
                            >
                              Draft
                            </span>
                            <span>→</span>
                            <span
                              className={
                                schedule.status === "final" &&
                                !schedule.published_on
                                  ? "is-active"
                                  : schedule.published_on
                                    ? "is-done"
                                    : ""
                              }
                            >
                              Final
                            </span>
                            <span>→</span>
                            <span
                              className={schedule.published_on ? "is-done" : ""}
                            >
                              Published
                            </span>
                          </div>
                        )}
                        {deadline && (
                          <div className="all-deadline">
                            <span
                              className={
                                deadline <= through &&
                                schedule.end_date >= today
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
                              · {displayLocalDateWithWeekday(deadline)}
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
                          {openCount !== undefined && !archived && (
                            <span
                              className={`tag ${openCount > 0 ? "tag-warn" : "tag-ok"}`}
                              title={
                                openCount > 0
                                  ? `${openCount} open shifts remaining`
                                  : "All coverage slots filled"
                              }
                            >
                              {openCount > 0 ? `${openCount} open` : "✓ Filled"}
                            </span>
                          )}
                          {schedule.status === "final" &&
                            schedule.published_on && (
                              <span className="fine-print">
                                Published{" "}
                                {displayLocalDate(schedule.published_on)}
                              </span>
                            )}
                        </span>
                      </td>
                      <td className="muted">
                        {friendlyDate(schedule.updated_at)}
                      </td>
                      <td className="actions">
                        {schedule.status === "final" &&
                        !schedule.published_on &&
                        !archived ? (
                          <button
                            className="btn btn-sm publication-action"
                            type="button"
                            onClick={() => setPublishing(schedule)}
                            aria-haspopup="dialog"
                            aria-label={`Awaiting publication. Review changes and record publication for ${label}`}
                          >
                            Record pub…
                          </button>
                        ) : (
                          <Link
                            className="btn btn-sm btn-quiet"
                            aria-label={`Open ${schedule.status} · ${label}`}
                            to={`/?id=${encodeURIComponent(schedule.id)}`}
                          >
                            Open
                          </Link>
                        )}
                        {!archived && (
                          <Popover
                            label={
                              <>
                                ⋯
                                <span className="visually-hidden">
                                  More actions for {schedule.name}
                                </span>
                              </>
                            }
                            ariaLabel={`More actions for ${schedule.name}`}
                            className="btn btn-sm btn-quiet"
                            panelLabel={`Actions for ${schedule.name}`}
                            panelClassName="menu"
                          >
                            <Link
                              className="menu-item"
                              to={`/?id=${encodeURIComponent(schedule.id)}`}
                            >
                              Open board
                            </Link>
                            {!isCurr && (
                              <button
                                type="button"
                                className="menu-item"
                                disabled={selection.busy || archiving}
                                onClick={() => selection.set(schedule.id)}
                              >
                                Set as current
                              </button>
                            )}
                            <hr className="menu-sep" />
                            <button
                              type="button"
                              className="menu-item is-danger"
                              disabled={selection.busy || archiving}
                              onClick={() => setArchiveTarget(schedule)}
                            >
                              Archive…
                            </button>
                          </Popover>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
