import { useId, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import {
  EmployeeRestrictionSection,
  type RestrictionTarget,
  type RestrictionValues,
} from "../components/RestrictionsPanel";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useTablistKeys } from "../hooks/useTablistKeys";
import {
  archiveRestriction,
  createRestriction,
  listRestrictions,
  restrictionData,
  updateRestriction,
  type Employee,
  type EmployeeRestriction,
  type RecordFilter,
  type RestrictionData,
} from "../lib/employees";
import {
  archivePositionRestriction,
  createPositionRestriction,
  listPositionRestrictions,
  listPositions,
  updatePositionRestriction,
  type Position,
  type PositionRestriction,
} from "../lib/positionsCoverage";
import {
  archiveTemplateRestriction,
  createTemplateRestriction,
  listShiftTemplates,
  listTemplateRestrictions,
  updateTemplateRestriction,
  type ShiftTemplate,
  type TemplateRestriction,
} from "../lib/shiftTemplates";
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { endsNextDay, restrictionDescription, weekdayLabels } from "./format";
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

const templateTarget: RestrictionTarget<ShiftTemplate, TemplateRestriction> = {
  noun: "shift template",
  sectionId: "emp-shift-template-restrictions",
  listTargets: () => listShiftTemplates("all"),
  list: listTemplateRestrictions,
  create: (employeeId, v: RestrictionValues) =>
    createTemplateRestriction(employeeId, {
      shift_template_id: v.targetId,
      restriction_type: "cannot_work",
      active_status: v.active_status,
      notes: v.notes,
    }),
  update: (row, v: RestrictionValues) =>
    updateTemplateRestriction(row, {
      shift_template_id: v.targetId,
      restriction_type: "cannot_work",
      active_status: v.active_status,
      notes: v.notes,
    }),
  archive: archiveTemplateRestriction,
  targetOf: (row) => row.shift_template_id,
  swatch: (t) => t.color_hex,
};

const positionTarget: RestrictionTarget<Position, PositionRestriction> = {
  noun: "position",
  sectionId: "emp-position-restrictions",
  listTargets: () => listPositions("all"),
  list: listPositionRestrictions,
  create: (employeeId, v: RestrictionValues) =>
    createPositionRestriction(employeeId, {
      shift_position_id: v.targetId,
      restriction_type: "cannot_work",
      active_status: v.active_status,
      notes: v.notes,
    }),
  update: (row, v: RestrictionValues) =>
    updatePositionRestriction(row, {
      shift_position_id: v.targetId,
      restriction_type: "cannot_work",
      active_status: v.active_status,
      notes: v.notes,
    }),
  archive: archivePositionRestriction,
  targetOf: (row) => row.shift_position_id,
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
export function EmployeeRestrictions({ employee }: { employee: Employee }) {
  const [subTab, setSubTab] = useState<SubTab>("times");
  const [filter, setFilter] = useState<RecordFilter>("current");

  // Load counts across all 3 restriction kinds for live sub-tab badges.
  const rows = useCommandQuery(
    `${employee.id}:${employee.revision}:${filter}`,
    () => listRestrictions(employee.id, filter),
  );
  const tplCounts = useCommandQuery(
    `tpl-cnt:${employee.id}:${employee.revision}`,
    () => listTemplateRestrictions(employee.id, "current"),
  );
  const posCounts = useCommandQuery(
    `pos-cnt:${employee.id}:${employee.revision}`,
    () => listPositionRestrictions(employee.id, "current"),
  );

  const [draft, setDraft] = useState<{
    restriction: EmployeeRestriction | null;
    data: RestrictionData;
  } | null>(null);
  const [archive, setArchive] = useState<EmployeeRestriction | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = (onlyIfLost = false) =>
    focusAfterRender(() => heading.current, onlyIfLost);
  const onSubTabKey = useTablistKeys(SUB_TABS, subTab, setSubTab);

  const archived = employee.archived_at !== null;
  const [seenArchived, setSeenArchived] = useState(archived);
  if (seenArchived !== archived) {
    setSeenArchived(archived);
    setDraft(null);
    setArchive(null);
    setFeedback(null);
  }

  function edit(restriction: EmployeeRestriction | null) {
    setFeedback(null);
    setDraft({
      restriction,
      data: restriction ? restrictionData(restriction) : newRestriction,
    });
  }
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
          rows.reload();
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
        rows.reload();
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
          role="tab"
          className="pill"
          aria-selected={subTab === "times"}
          aria-pressed={subTab === "times"}
          onClick={() => setSubTab("times")}
        >
          Times &amp; shift types
          {rows.data ? ` (${rows.data.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          className="pill"
          aria-selected={subTab === "templates"}
          aria-pressed={subTab === "templates"}
          onClick={() => setSubTab("templates")}
        >
          Shift templates
          {tplCounts.data ? ` (${tplCounts.data.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          className="pill"
          aria-selected={subTab === "positions"}
          aria-pressed={subTab === "positions"}
          onClick={() => setSubTab("positions")}
        >
          Positions
          {posCounts.data ? ` (${posCounts.data.length})` : ""}
        </button>
      </div>

      {subTab === "times" && (
        <>
          <div className="toolbar">
            <RecordFilterSelect
              label="Status"
              value={filter}
              onChange={setFilter}
            />
            <div className="toolbar-end">
              <button
                className="btn"
                type="button"
                disabled={busy || archived}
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
              rows.reload();
            }}
            reloadLabel="Reload restrictions and discard edits"
          />
          {rows.error ? (
            <LoadError message={rows.error} onRetry={rows.reload} />
          ) : rows.data === null ? (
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
                        disabled={busy}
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
                        onClick={() => setArchive(r)}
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
          target={templateTarget}
          employee={employee}
        />
      )}

      {subTab === "positions" && (
        <EmployeeRestrictionSection
          target={positionTarget}
          employee={employee}
        />
      )}
    </section>
  );
}
