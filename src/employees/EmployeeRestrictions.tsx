import { type RecordFilter } from "../lib/records";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import { useId, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { EmployeeRestrictionSection } from "../components/RestrictionsPanel";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import {
  archiveRestriction,
  createRestriction,
  listRestrictions,
  restrictionData,
  updateRestriction,
  type Employee,
  type EmployeeRestriction,
  type RestrictionData,
} from "../lib/employees";
import {
  templateRestrictions,
  positionRestrictions,
} from "../components/restrictionTargets";
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { weekdayLabels } from "../lib/calendar";
import { endsNextDay, restrictionDescription } from "./format";
import { RestrictionForm } from "./RestrictionForm";

const newRestriction: RestrictionData = {
  restriction_kind: "time_of_day_block",
  time_of_day: "day",
  weekday: null,
  start_time: null,
  end_time: null,
  active_status: "active",
  notes: null,
};

const templateTarget = {
  ...templateRestrictions,
  sectionId: "emp-shift-template-restrictions",
};
const positionTarget = {
  ...positionRestrictions,
  sectionId: "emp-position-restrictions",
};

/** The restriction in words, with the clock range in the display face. */
function RestrictionSummary({
  restriction: r,
}: {
  restriction: RestrictionData;
}) {
  if (r.restriction_kind === "time_of_day_block")
    return <>{restrictionDescription(r)}</>;
  return (
    <>
      {r.weekday ? weekdayLabels[r.weekday] : ""}{" "}
      <span className="display">
        {r.start_time}–{r.end_time}
      </span>
      {endsNextDay(r) ? " (ends next day)" : ""}
    </>
  );
}

type SubTab = "times" | "templates" | "positions";
const SUB_TABS: readonly SubTab[] = ["times", "templates", "positions"];

/**
 * Unified Restrictions Hub for a single employee: manages Times & shift types,
 * Shift template blocks, and Position blocks in one place with live counts.
 */
export function EmployeeRestrictions({
  employee,
  edits,
}: {
  employee: Employee;
  edits: DraftSwitch;
}) {
  const [subTab, setSubTab] = useState<SubTab>("times");
  const [filter, setFilter] = useState<RecordFilter>("current");

  // Load counts across all 3 restriction kinds for live sub-tab badges.
  const filteredTimes = useCommandQuery(
    filter === "current"
      ? null
      : `${employee.id}:${employee.revision}:${filter}`,
    () => listRestrictions(employee.id, filter),
  );
  const timeCounts = useCommandQuery(
    `time-cnt:${employee.id}:${employee.revision}`,
    () => listRestrictions(employee.id, "current"),
  );
  const rows = filter === "current" ? timeCounts : filteredTimes;
  const tplCounts = useCommandQuery(
    `tpl-cnt:${employee.id}:${employee.revision}`,
    () => templateTarget.list(employee.id, "current"),
  );
  const posCounts = useCommandQuery(
    `pos-cnt:${employee.id}:${employee.revision}`,
    () => positionTarget.list(employee.id, "current"),
  );

  const [draft, setDraft] = useState<{
    restriction: EmployeeRestriction | null;
    data: RestrictionData;
  } | null>(null);
  const [archive, setArchive] = useState<EmployeeRestriction | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const titleId = useId();
  const tabsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = (onlyIfLost = false) =>
    focusAfterRender(() => heading.current, onlyIfLost);
  function switchTab(next: SubTab) {
    if (subTab !== next && !busy)
      edits.change(() => {
        setDraft(null);
        setSubTab(next);
      });
  }
  const onSubTabKey = useTablistKeys(SUB_TABS, subTab, switchTab);

  const archived = employee.archived_at !== null;
  const [seenArchived, setSeenArchived] = useState(archived);
  if (seenArchived !== archived) {
    setSeenArchived(archived);
    setDraft(null);
    setArchive(null);
    setFeedback(null);
  }

  function edit(restriction: EmployeeRestriction | null) {
    edits.change(() => {
      setFeedback(null);
      setDraft({
        restriction,
        data: restriction ? restrictionData(restriction) : newRestriction,
      });
    });
  }
  function refreshTimes() {
    timeCounts.reload();
    if (filter !== "current") filteredTimes.reload();
  }
  useOtherScreenChanges(() => {
    refreshTimes();
    tplCounts.reload();
    posCounts.reload();
  });
  function save(data: RestrictionData) {
    const restriction = draft?.restriction ?? null;
    void run(
      () =>
        restriction
          ? updateRestriction(restriction, data)
          : createRestriction(employee.id, data),
      {
        success: "Restriction saved.",
        onSuccess: () => {
          setDraft(null);
          refreshTimes();
          focusHeading(true);
        },
      },
    );
  }
  function confirmArchive(restriction: EmployeeRestriction) {
    void run(() => archiveRestriction(restriction), {
      success: "Restriction archived.",
      onSuccess: () => {
        setArchive(null);
        setDraft(null);
        refreshTimes();
        focusHeading();
      },
      onFailure: () => setArchive(null),
    });
  }

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="visually-hidden">
        Restrictions for {employee.display_name}
      </h2>
      <div
        className="pill-row"
        role="tablist"
        aria-label="Restriction categories"
        onKeyDown={onSubTabKey}
        style={{ marginBottom: 14 }}
      >
        <button
          type="button"
          className="pill"
          {...tabProps(subTab === "times", `${tabsId}-times`)}
          onClick={() => switchTab("times")}
        >
          Times &amp; shift types
          {timeCounts.data && !timeCounts.error
            ? ` (${timeCounts.data.length})`
            : ""}
        </button>
        <button
          type="button"
          className="pill"
          {...tabProps(subTab === "templates", `${tabsId}-templates`)}
          onClick={() => switchTab("templates")}
        >
          Shift templates
          {tplCounts.data && !tplCounts.error
            ? ` (${tplCounts.data.length})`
            : ""}
        </button>
        <button
          type="button"
          className="pill"
          {...tabProps(subTab === "positions", `${tabsId}-positions`)}
          onClick={() => switchTab("positions")}
        >
          Positions
          {posCounts.data && !posCounts.error
            ? ` (${posCounts.data.length})`
            : ""}
        </button>
      </div>

      <div className="tab-panel" {...panelProps(`${tabsId}-${subTab}`)}>
        {subTab === "times" && (
          <>
            <div className="toolbar">
              <RecordFilterSelect
                label="Status"
                value={filter}
                disabled={busy}
                onChange={setFilter}
              />
              <div className="toolbar-end">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || archived || draft?.restriction === null}
                  onClick={() => edit(null)}
                >
                  Add time restriction
                </button>
              </div>
            </div>
            <RecordFeedback
              feedback={feedback}
              busy={busy}
              onReload={() => {
                setDraft(null);
                setFeedback(null);
                refreshTimes();
              }}
              reloadLabel="Reload restrictions and discard edits"
            />
            {rows.error ? (
              <LoadError message={rows.error} onRetry={rows.reload} />
            ) : rows.data === null || rows.stale ? (
              <p role="status" className="status-line">
                Loading restrictions…
              </p>
            ) : rows.data.length === 0 ? (
              <p className="muted">
                No time or shift-type restrictions match this filter.
              </p>
            ) : (
              <ul className="ruled-list" aria-labelledby={titleId}>
                {rows.data.map((r) => (
                  <li key={r.id} className="emp-restriction">
                    <div className="emp-restriction-body">
                      <p className="emp-restriction-title">
                        <span>
                          <RestrictionSummary restriction={r} />
                        </span>
                        <RecordStatusTag record={r} />
                      </p>
                      {r.notes && <p className="prewrap emp-note">{r.notes}</p>}
                    </div>
                    {!archived && r.archived_at === null && (
                      <div className="cluster">
                        <button
                          className="btn btn-sm"
                          type="button"
                          disabled={busy || draft?.restriction?.id === r.id}
                          onClick={() => edit(r)}
                        >
                          Edit
                          <span className="visually-hidden">
                            {" "}
                            {restrictionDescription(r)}
                          </span>
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            edits.change(() => {
                              setDraft(null);
                              setArchive(r);
                            })
                          }
                        >
                          Archive
                          <span className="visually-hidden">
                            {" "}
                            {restrictionDescription(r)}
                          </span>
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {draft && (
              <RestrictionForm
                key={`${draft.restriction?.id ?? "new"}:${draft.restriction?.revision ?? 0}`}
                edits={edits}
                initial={draft.data}
                busy={busy}
                onSave={save}
                onCancel={() => {
                  setDraft(null);
                  setFeedback(null);
                  focusHeading();
                }}
              />
            )}
            {archive && (
              <Confirmation
                title="Archive restriction?"
                confirmLabel="Archive"
                busyLabel="Archiving…"
                danger
                busy={busy}
                onConfirm={() => confirmArchive(archive)}
                onCancel={() => setArchive(null)}
              >
                <p>
                  {restrictionDescription(archive)} will stop applying to{" "}
                  {employee.display_name}. Archiving can&rsquo;t be undone. Past
                  schedules keep their copy.
                </p>
              </Confirmation>
            )}
          </>
        )}

        {subTab === "templates" && (
          <EmployeeRestrictionSection
            edits={edits}
            currentRows={tplCounts}
            target={templateTarget}
            employee={employee}
          />
        )}

        {subTab === "positions" && (
          <EmployeeRestrictionSection
            edits={edits}
            currentRows={posCounts}
            target={positionTarget}
            employee={employee}
          />
        )}
      </div>
    </section>
  );
}
