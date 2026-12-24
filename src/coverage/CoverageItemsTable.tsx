import { type RecordFilter, isActive, matchesFilter } from "../lib/records";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import { useMemo, useRef, useState } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  RecordStatusConfirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
  SaveStatusPill,
} from "../RecordControls";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useAnnouncement } from "../lib/announce";
import { colorStyle } from "../lib/magnetColor";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import {
  actualPreview,
  archiveCoverageItem,
  coverageItemData,
  createCoverageItem,
  dayLabels,
  listCoverageItems,
  updateCoverageItem,
  type CoverageItem,
  type CoverageItemData,
  type CoverageTemplate,
  type Position,
} from "../lib/positionsCoverage";
import { CoverageItemForm } from "./CoverageItemForm";
import { timingFor } from "./timings";

export function CoverageItemsTable({
  edits,
  onSavingChange,
  onItemsSaved,
  template,
  positions,
  templates,
  shifts,
  sourceRefresh,
  refreshSources,
  reloadToken,
}: {
  edits: DraftSwitch;
  onSavingChange: (saving: boolean) => void;
  /** Weekly needs holds the same items, so it has to read them again. */
  onItemsSaved: () => void;
  template: CoverageTemplate;
  positions: readonly Position[];
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  sourceRefresh: number;
  refreshSources: () => void;
  /** Changes when the parent reloads; resets edits like a remount would, but
   * keeps the current rows visible until the fresh ones arrive. */
  reloadToken: number;
}) {
  const [filter, setFilter] = useState<RecordFilter>("current");
  // While another template's rows load, the previous ones stay visible but
  // inert instead of blinking out.
  const items = useCommandQuery(
    JSON.stringify([template.id, filter, sourceRefresh, reloadToken]),
    () => listCoverageItems(template.id, filter),
  );
  const [draft, setDraft] = useState<{
    row: CoverageItem | null;
    data: CoverageItemData;
  } | null>(null);
  // A fresh form for every opened draft.
  const [epoch, setEpoch] = useState(0);
  const { busy, feedback, setFeedback, run } =
    useRecordMutation(onSavingChange);
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: CoverageItem }
    | { kind: "inactive"; row: CoverageItem; data: CoverageItemData }
    | null
  >(null);
  // Focus returns to the heading once a form or dialog closes, instead of
  // falling to the page when the focused control disappears.
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = () => focusAfterRender(() => heading.current);
  const [seen, setSeen] = useState({ templateId: template.id, reloadToken });
  if (seen.templateId !== template.id || seen.reloadToken !== reloadToken) {
    // Keep the status on reload, but show current items on a new template.
    if (seen.templateId !== template.id) setFilter("current");
    setSeen({ templateId: template.id, reloadToken });
    setDraft(null);
    setFeedback(null);
    setConfirmation(null);
  }
  function openDraft(row: CoverageItem | null, data: CoverageItemData) {
    edits.change(() => {
      setDraft({ row, data });
      setEpoch((v) => v + 1);
      setFeedback(null);
    });
  }
  function saved(row: CoverageItem) {
    if (
      !row.archived_at &&
      row.coverage_template_id === template.id &&
      !matchesFilter(row, filter)
    ) {
      setFilter("current");
    }
    setDraft(null);
    items.reload();
    onItemsSaved();
  }
  function savedMessage(row: CoverageItem) {
    if (row.coverage_template_id !== template.id) {
      const destination = templates.find(
        (t) => t.id === row.coverage_template_id,
      );
      if (destination)
        return `Coverage item saved to ${destination.name} (${dayLabels[destination.day_type]}).`;
    }
    return "Coverage item saved.";
  }
  async function save(data: CoverageItemData) {
    const row = draft?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setConfirmation({ kind: "inactive", row, data });
      return;
    }
    await run(
      () => (row ? updateCoverageItem(row, data) : createCoverageItem(data)),
      { success: savedMessage, onSuccess: saved },
    );
    focusHeading();
  }
  async function confirm() {
    if (!confirmation) return;
    const action = confirmation;
    await run(
      () =>
        action.kind === "archive"
          ? archiveCoverageItem(action.row)
          : updateCoverageItem(action.row, action.data),
      {
        success:
          action.kind === "archive"
            ? "Coverage item archived."
            : (row) =>
                row.coverage_template_id === template.id
                  ? "Coverage item made inactive."
                  : savedMessage(row),
        onSuccess: saved,
      },
    );
    setConfirmation(null);
    focusHeading();
  }
  function add() {
    const position = positions.find(isActive),
      shift = shifts.find(isActive);
    if (!position || !shift) return;
    const timing = timingFor(shift);
    openDraft(null, {
      coverage_template_id: template.id,
      shift_position_id: position.id,
      shift_template_id: shift.id,
      display_label: null,
      sort_order: 10,
      required_count: 1,
      actual_start_day_offset: timing.start,
      actual_end_day_offset: timing.end,
      active_status: "active",
      notes: null,
    });
  }
  const canAdd =
    isActive(template) && positions.some(isActive) && shifts.some(isActive);
  const positionsById = useMemo(
    () => new Map(positions.map((p) => [p.id, p])),
    [positions],
  );
  const shiftsById = useMemo(
    () => new Map(shifts.map((s) => [s.id, s])),
    [shifts],
  );
  const rows = items.data;
  const refreshing = items.loading && rows !== null;
  useAnnouncement(!items.error && !rows ? "Loading coverage items…" : null);
  // After a change here the same rows reload. Their controls wait for it, but
  // the table is not inert, which would drop focus from a stepper.
  const waiting = busy || (items.loading && !items.stale);
  const activeHeadcount = useMemo(
    () =>
      (rows ?? []).reduce(
        (sum, r) => sum + (isActive(r) ? r.required_count : 0),
        0,
      ),
    [rows],
  );
  async function stepRequired(row: CoverageItem, delta: -1 | 1) {
    const next = row.required_count + delta;
    if (next < 1 || next > 100 || waiting || edits.dirty) return;
    await run(
      () =>
        updateCoverageItem(row, {
          ...coverageItemData(row),
          required_count: next,
        }),
      {
        success: `Updated required count to ${next}.`,
        onSuccess: saved,
      },
    );
  }
  const headingId = `coverage-items-${template.id}`;
  return (
    <section className="section-gap" aria-labelledby={headingId}>
      <header className="section-header">
        <div className="cluster">
          <h3 ref={heading} tabIndex={-1} id={headingId} className="pc-title">
            Coverage items
          </h3>
          {/* Inactive and archived lists hold no active slots to count. */}
          {rows &&
            rows.length > 0 &&
            filter !== "inactive" &&
            filter !== "archived" && (
              <span className="tag tag-info">
                {activeHeadcount} {activeHeadcount === 1 ? "slot" : "slots"} /
                day
              </span>
            )}
        </div>
        <div className="cluster">
          <RecordFilterSelect
            label="Item status"
            value={filter}
            disabled={busy}
            onChange={setFilter}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !canAdd}
            title={
              !canAdd ? "Needs an active plan, position, and shift" : undefined
            }
            onClick={add}
          >
            Add coverage item
          </button>
        </div>
      </header>
      {/* Always takes its line, so a result never moves the row under the
          pointer between two presses of a stepper. */}
      <p className="pc-result pc-items-result">
        <SaveStatusPill dirty={false} feedback={feedback} />
      </p>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly
        onReload={() => {
          setDraft(null);
          setFeedback(null);
          items.reload();
          refreshSources();
        }}
        reloadLabel="Reload and discard edits"
      />
      {items.error ? (
        <LoadError message={items.error} onRetry={items.reload} />
      ) : rows === null ? (
        <p className="status-line">Loading coverage items…</p>
      ) : rows.length === 0 ? (
        <div
          className={`empty${refreshing ? " is-refreshing" : ""}`}
          inert={refreshing}
        >
          <p>No coverage items match this filter.</p>
        </div>
      ) : (
        <div
          className={`table-wrap${refreshing ? " is-refreshing" : ""}`}
          inert={items.stale}
          aria-busy={refreshing}
          tabIndex={0}
          role="region"
          aria-label="Coverage items"
        >
          <table
            className="data-table pc-items-table"
            aria-label={`${template.name}, ${dayLabels[template.day_type]}`}
          >
            <thead>
              <tr>
                <th scope="col">Position</th>
                <th scope="col">Shift</th>
                <th scope="col" className="num">
                  Required
                </th>
                <th scope="col">When</th>
                <th scope="col" className="num">
                  Sort
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const position = positionsById.get(row.shift_position_id),
                  shift = shiftsById.get(row.shift_template_id);
                return (
                  <tr key={row.id}>
                    <td>
                      {position ? (
                        <span className="display pc-position">
                          {position.display_label ?? position.name}
                        </span>
                      ) : (
                        "Position unavailable"
                      )}
                      {row.display_label && (
                        <span className="field-help">{row.display_label}</span>
                      )}
                    </td>
                    <td>
                      {shift ? (
                        <span className="pc-shift">
                          <span
                            className="swatch"
                            style={colorStyle("--swatch", shift.color_hex)}
                            aria-hidden="true"
                          />
                          <span>{shift.display_label ?? shift.name}</span>
                        </span>
                      ) : (
                        "Shift unavailable"
                      )}
                    </td>
                    <td className="num">
                      {!row.archived_at && isActive(row) ? (
                        <span className="pc-stepper">
                          <button
                            type="button"
                            className="btn btn-sm pc-step-btn"
                            // Stays focusable while it waits and at the limit,
                            // so focus is not lost between presses.
                            aria-disabled={
                              waiting || edits.dirty || row.required_count <= 1
                            }
                            aria-label={`Decrease required count for ${position?.name ?? "position"} · ${shift?.name ?? "shift"}`}
                            onClick={() => void stepRequired(row, -1)}
                          >
                            −
                          </button>
                          <span className="display pc-required">
                            {row.required_count}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm pc-step-btn"
                            aria-disabled={
                              waiting ||
                              edits.dirty ||
                              row.required_count >= 100
                            }
                            aria-label={`Increase required count for ${position?.name ?? "position"} · ${shift?.name ?? "shift"}`}
                            onClick={() => void stepRequired(row, 1)}
                          >
                            +
                          </button>
                        </span>
                      ) : (
                        <span className="display pc-required">
                          {row.required_count}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="display">
                        {actualPreview(template.day_type, row, shift)}
                      </span>
                    </td>
                    <td className="num">
                      <span className="display">{row.sort_order}</span>
                    </td>
                    <td>
                      {isActive(row) ? (
                        "Active"
                      ) : (
                        <RecordStatusTag record={row} />
                      )}
                    </td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={waiting}
                        onClick={() => openDraft(row, coverageItemData(row))}
                      >
                        {row.archived_at ? "View" : "Edit"}
                      </button>
                      {!row.archived_at && (
                        <button
                          type="button"
                          className="btn btn-sm btn-quiet"
                          disabled={waiting || edits.dirty}
                          onClick={() =>
                            setConfirmation({ kind: "archive", row })
                          }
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
      {draft && (
        <CoverageItemForm
          edits={edits}
          key={epoch}
          template={template}
          positions={positions}
          templates={templates}
          shifts={shifts}
          row={draft.row}
          initial={draft.data}
          busy={busy}
          onSave={(data) => {
            void save(data);
          }}
          onCancel={() =>
            edits.change(() => {
              setDraft(null);
              focusHeading();
            })
          }
        />
      )}
      {confirmation && (
        <RecordStatusConfirmation
          kind={confirmation.kind}
          subject="coverage item"
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            It stops counting toward coverage, and a default plan must keep at
            least one active item.{" "}
            {confirmation.kind === "archive"
              ? "Archiving can’t be undone. Past schedules keep their copy."
              : "You can make it active again later."}
          </p>
        </RecordStatusConfirmation>
      )}
    </section>
  );
}
