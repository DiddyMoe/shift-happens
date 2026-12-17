import { type RecordFilter, isActive } from "../lib/records";
import { useRecordSwitch } from "../hooks/useRecordSwitch";
import { templateRestrictions } from "../components/restrictionTargets";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { Activity, useId, useMemo, useState } from "react";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import { useNamedRecords } from "../hooks/useNamedRecords";
import { useSearchParams } from "react-router";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import {
  RecordStatusConfirmation,
  DirtySwitchDialog,
  DirtyPageGuard,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import {
  RecordStatusTag,
  UnsavedIndicator,
} from "../components/RecordStatusTag";
import { RestrictionsPanel } from "../components/RestrictionsPanel";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import type { MutationOptions } from "../hooks/useRecordMutation";
import { formatHours } from "../lib/duration";
import { magnetStyle } from "../lib/magnetColor";
import {
  archiveShiftTemplate,
  createShiftTemplate,
  getShiftTemplate,
  listShiftTemplates,
  templateData,
  updateShiftTemplate,
  type ShiftTemplate,
  type ShiftTemplateData,
} from "../lib/shiftTemplates";
import { ClockSegments } from "./ClockSegments";
import { ShiftTemplateForm } from "./ShiftTemplateForm";

const newTemplate: ShiftTemplateData = {
  name: "",
  display_label: null,
  start_time: "0900",
  end_time: "1700",
  time_of_day: "day",
  requires_recovery_after_shift: false,
  is_night_shift: false,
  color_hex: null,
  active_status: "active",
  notes: null,
};

export function ShiftTemplates() {
  const [params] = useSearchParams();
  const employeeParam = params.get("employee");
  const [activeTab, setActiveTab] = useState<"templates" | "restrictions">(
    () => (employeeParam ? "restrictions" : "templates"),
  );
  const [seenEmployee, setSeenEmployee] = useState(employeeParam);
  if (employeeParam !== seenEmployee) {
    setSeenEmployee(employeeParam);
    if (employeeParam) setActiveTab("restrictions");
  }
  const restrictions = useDraftSwitch();
  function switchTab(tab: typeof activeTab) {
    if (tab !== activeTab) restrictions.change(() => setActiveTab(tab));
  }
  const onTabKeyDown = useTablistKeys(
    ["templates", "restrictions"] as const,
    activeTab,
    switchTab,
  );
  const tabsId = useId();
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [search, setSearch] = useState("");
  // Bumped after each change here, so the list and restrictions reload.
  const [version, setVersion] = useState(0);
  useOtherScreenChanges(() => setVersion((v) => v + 1));
  const totalCurrent = useCommandQuery(`total:${version}`, () =>
    listShiftTemplates("current", ""),
  );
  // The tab count already loads every unarchived template. Only filters
  // involving archived records need another read, independent of search.
  const needsArchive = filter === "all" || filter === "archived";
  const withArchive = useCommandQuery(
    needsArchive ? JSON.stringify([filter, version]) : null,
    () => listShiftTemplates(filter),
  );
  const list = needsArchive ? withArchive : totalCurrent;
  const templates = needsArchive && list.stale ? null : list.data;
  const rows = useNamedRecords(templates, filter, search);
  const coverageMetrics = useMemo(() => {
    // Active templates running in each minute of the day. Whole minutes keep
    // a short gap, such as 1500–1515, from reading as full coverage.
    const covered = new Uint16Array(1440);
    for (const row of (totalCurrent.data ?? []).filter(isActive)) {
      const s = parseLocalTime(row.start_time);
      const e = parseLocalTime(row.end_time);
      if (!s.ok || !e.ok) continue;
      const end = localTimeMinutes(e.value);
      // Overnight shifts wrap past midnight.
      for (let m = localTimeMinutes(s.value); m !== end; m = (m + 1) % 1440)
        covered[m] = (covered[m] ?? 0) + 1;
    }
    let gapMinutes = 0;
    let overlapMinutes = 0;
    for (const count of covered) {
      if (count === 0) gapMinutes++;
      else if (count > 1) overlapMinutes++;
    }
    return { gapMinutes, overlapMinutes };
  }, [totalCurrent.data]);
  const [selection, setSelection] = useState<{
    row: ShiftTemplate | null;
    data: ShiftTemplateData;
  } | null>(null);
  const [formDirty, setFormDirty] = useState(false);
  // A fresh form for every opened or saved record.
  const [editorEpoch, setEditorEpoch] = useState(0);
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
  const {
    busy,
    feedback,
    run,
    listHeading,
    detailHeading,
    formRef,
    switchDialog,
    requestSwitch,
    saveOptions,
    archiveOptions,
  } = useRecordSwitch<ShiftTemplate>({
    current: selection?.row,
    dirty: formDirty,
    open: (row) => {
      setSelection({ row, data: row ? templateData(row) : newTemplate });
      setFormDirty(false);
      setEditorEpoch((v) => v + 1);
    },
    close: () => {
      setSelection(null);
      setFormDirty(false);
    },
    refresh: () => setVersion((v) => v + 1),
  });

  function save(data: ShiftTemplateData) {
    const row = selection?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setConfirmation({
        kind: "inactive",
        row,
        data,
        options: saveOptions("Template made inactive."),
      });
      return;
    }
    void run(
      () => (row ? updateShiftTemplate(row, data) : createShiftTemplate(data)),
      saveOptions("Template saved."),
    );
  }
  async function confirm() {
    if (!confirmation) return;
    const { row } = confirmation;
    if (confirmation.kind === "archive")
      await run(
        () => archiveShiftTemplate(row),
        archiveOptions("Template archived."),
      );
    else
      await run(
        () => updateShiftTemplate(row, confirmation.data),
        confirmation.options,
      );
    setConfirmation(null);
  }
  function reloadSelected() {
    const row = selection?.row;
    if (row)
      void run(
        () => getShiftTemplate(row.id),
        saveOptions("Loaded the latest saved version."),
      );
  }

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard
        dirty={formDirty || restrictions.dirty}
        guardSearch={restrictions.dirty}
        subject={
          restrictions.dirty
            ? formDirty
              ? "this shift template and restriction"
              : "this restriction"
            : "this shift template"
        }
      />
      {restrictions.pending && (
        <DirtySwitchDialog
          subject="this restriction"
          onCancel={restrictions.cancel}
          onDiscard={restrictions.discard}
        />
      )}
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">Shift templates</h1>
          <p className="page-lede">
            Shift times, paid hours, and the color each shift has on the board.
          </p>
        </div>
        <div className="page-actions">
          {activeTab === "templates" && (
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy}
              onClick={() => requestSwitch({ kind: "new" })}
            >
              Add template
            </button>
          )}
        </div>
      </header>
      <div
        className="tabs"
        role="tablist"
        aria-label="Shift template sections"
        onKeyDown={onTabKeyDown}
      >
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "templates", `${tabsId}-templates`)}
          onClick={() => switchTab("templates")}
        >
          Shift templates
          {totalCurrent.data ? ` (${totalCurrent.data.length})` : ""}
        </button>
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "restrictions", `${tabsId}-restrictions`)}
          onClick={() => switchTab("restrictions")}
        >
          Staff template restrictions
        </button>
      </div>
      <div className="tab-panel" {...panelProps(`${tabsId}-${activeTab}`)}>
        <Activity mode={activeTab === "templates" ? "visible" : "hidden"}>
          <div className="toolbar">
            <label className="toolbar-grow">
              Search name or label
              <input
                type="search"
                maxLength={240}
                disabled={busy}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <RecordFilterSelect
              label="Status"
              value={filter}
              disabled={busy}
              onChange={setFilter}
            />
            {(filter !== "current" || search.trim() !== "") && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => {
                  setFilter("current");
                  setSearch("");
                }}
              >
                Reset filters
              </button>
            )}
          </div>
          <div className="split">
            <div className="split-list">
              {list.error ? (
                <div className="tpl-list-state">
                  <LoadError message={list.error} onRetry={list.reload} />
                </div>
              ) : rows === null ? (
                <div className="tpl-list-state">
                  <p className="status-line" role="status">
                    Loading templates…
                  </p>
                </div>
              ) : (
                <>
                  <p
                    ref={listHeading}
                    tabIndex={-1}
                    className="split-list-header"
                  >
                    <span>
                      {rows.length === 0
                        ? "No templates match these filters"
                        : rows.length === 1
                          ? "1 template"
                          : `${rows.length} templates`}
                    </span>
                  </p>
                  {rows.length > 0 && (
                    <ul
                      className={`record-list tpl-list${list.loading ? " is-refreshing" : ""}`}
                      inert={list.loading}
                      aria-label="Shift templates"
                      aria-busy={list.loading}
                    >
                      {rows.map((row) => {
                        const selected = selection?.row?.id === row.id;
                        const overnight = row.end_time < row.start_time;
                        return (
                          <li key={row.id}>
                            <button
                              className={`record-item${selected ? " is-selected" : ""}`}
                              type="button"
                              disabled={busy}
                              aria-current={selected ? "true" : undefined}
                              onClick={() =>
                                requestSwitch({ kind: "row", row })
                              }
                            >
                              <span className="record-title">
                                <span
                                  className="tpl-chip"
                                  style={magnetStyle(row.color_hex)}
                                  aria-hidden="true"
                                >
                                  <span className="tpl-chip-rail" />
                                </span>
                                <span className="tpl-item-name">
                                  {row.display_label ?? row.name}
                                </span>
                                {selected && formDirty && <UnsavedIndicator />}
                                <RecordStatusTag record={row} />
                              </span>
                              {row.display_label && (
                                <span className="record-meta">{row.name}</span>
                              )}
                              <span className="record-meta tpl-item-meta">
                                <span className="display">
                                  {row.start_time}–{row.end_time}
                                </span>
                                , {row.time_of_day},{" "}
                                <span className="display">
                                  {formatHours(row.paid_minutes)}
                                </span>{" "}
                                paid
                              </span>
                              {(overnight ||
                                row.requires_recovery_after_shift ||
                                row.is_night_shift) && (
                                <span className="cluster tpl-item-flags">
                                  {overnight && (
                                    <span className="tag">Overnight</span>
                                  )}
                                  {row.is_night_shift && (
                                    <span className="tag">Night</span>
                                  )}
                                  {row.requires_recovery_after_shift && (
                                    <span className="tag">Recovery after</span>
                                  )}
                                </span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
            </div>
            <div className="split-detail">
              <RecordFeedback
                feedback={feedback}
                busy={busy}
                errorsOnly={selection !== null}
                onReload={reloadSelected}
              />
              {selection ? (
                <ShiftTemplateForm
                  key={editorEpoch}
                  headingRef={detailHeading}
                  initial={selection.data}
                  row={selection.row}
                  busy={busy}
                  feedback={feedback}
                  onDirtyChange={setFormDirty}
                  formRef={formRef}
                  onSave={save}
                  onClose={() => requestSwitch({ kind: "close" })}
                  onArchive={() => {
                    if (selection.row)
                      setConfirmation({ kind: "archive", row: selection.row });
                  }}
                />
              ) : (
                <DepartmentShiftClock
                  templates={rows ?? []}
                  gapMinutes={coverageMetrics.gapMinutes}
                  overlapMinutes={coverageMetrics.overlapMinutes}
                  busy={busy}
                  onSelect={(row) => requestSwitch({ kind: "row", row })}
                />
              )}
            </div>
          </div>
        </Activity>
        {activeTab === "restrictions" && (
          <RestrictionsPanel
            edits={restrictions}
            target={templateRestrictions}
            sourceRefresh={version}
          />
        )}
      </div>
      {confirmation && (
        <RecordStatusConfirmation
          kind={confirmation.kind}
          subject="template"
          dirty={formDirty}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            {confirmation.row.name} won&rsquo;t be offered for new coverage or
            restrictions. Move or archive its active coverage items first.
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
          subject={selection?.row?.name ?? "this new shift template"}
          busy={busy}
          {...switchDialog}
        />
      )}
    </section>
  );
}

function DepartmentShiftClock({
  templates,
  gapMinutes,
  overlapMinutes,
  busy,
  onSelect,
}: {
  templates: readonly ShiftTemplate[];
  gapMinutes: number;
  overlapMinutes: number;
  busy: boolean;
  onSelect: (row: ShiftTemplate) => void;
}) {
  const active = templates.filter(isActive);
  if (active.length === 0) {
    return (
      <div className="split-empty">
        <h2>Select a shift template</h2>
        <p>Choose a template from the list to edit, or add a new one.</p>
      </div>
    );
  }
  return (
    <div className="tpl-dept-clock">
      <div className="tpl-dept-clock-head">
        <div>
          <h2>24-hour shift clock</h2>
          <p className="field-help">
            See how active shift templates cover the day, overlap at handoff,
            and wrap past midnight. Click any bar to edit.
          </p>
        </div>
        <div className="cluster" style={{ gap: 6 }}>
          {gapMinutes === 0 ? (
            <span className="tag tag-ok">✓ Full 24h coverage</span>
          ) : (
            <span className="tag tag-warn">
              {formatHours(gapMinutes)} uncovered gap
            </span>
          )}
          {overlapMinutes > 0 && (
            <span className="tag tag-muted">
              {formatHours(overlapMinutes)} handoff overlap
            </span>
          )}
          <span className="tag display">{active.length} active</span>
        </div>
      </div>
      <div className="tpl-dept-clock-card">
        <div className="tpl-dept-axis">
          <span className="tpl-dept-axis-spacer" />
          <div className="tpl-clock-axis">
            <span>00:00</span>
            <span>04:00</span>
            <span>08:00</span>
            <span>12:00</span>
            <span>16:00</span>
            <span>20:00</span>
            <span>24:00</span>
          </div>
        </div>
        <div className="tpl-dept-rows">
          {active.map((row) => {
            // Saved times are HHMM, so text order is clock order.
            const wraps = row.end_time <= row.start_time;
            return (
              <button
                key={row.id}
                type="button"
                className="tpl-dept-row"
                disabled={busy}
                onClick={() => onSelect(row)}
              >
                <span className="tpl-dept-label">
                  <strong>{row.display_label ?? row.name}</strong>
                  <span className="display">
                    {row.start_time}–{row.end_time}
                    {wraps ? " +1d" : ""} · {formatHours(row.paid_minutes)}
                  </span>
                </span>
                <span
                  className="tpl-clock-track tpl-dept-track"
                  style={magnetStyle(row.color_hex)}
                  aria-hidden="true"
                >
                  <ClockSegments start={row.start_time} end={row.end_time} />
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
