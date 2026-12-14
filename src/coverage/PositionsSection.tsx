import { NOTES_PLACEHOLDER } from "../lib/appManifest";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  Confirmation,
  DirtySwitchDialog,
  RecordFeedback,
  RecordFilterSelect,
  SaveStatusPill,
} from "../RecordControls";
import { DirtyBar } from "../components/DirtyBar";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useRecordMutation } from "../hooks/useRecordMutation";
import type { RecordFilter } from "../lib/employees";
import type { Feedback } from "../lib/recordFeedback";
import {
  archivePosition,
  createPosition,
  getPosition,
  matchesFilter,
  positionData,
  updatePosition,
  type Position,
  type PositionData,
} from "../lib/positionsCoverage";

const newPosition: PositionData = {
  name: "",
  display_label: null,
  sort_order: 10,
  active_status: "active",
  notes: null,
};

export function PositionsSection({
  positions,
  formDirty,
  setFormDirty,
  refreshSources,
}: {
  positions: readonly Position[];
  formDirty: boolean;
  setFormDirty: (dirty: boolean) => void;
  refreshSources: () => void;
}) {
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<{
    row: Position | null;
    data: PositionData;
  } | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<
    { kind: "row"; row: Position } | { kind: "new" } | { kind: "close" } | null
  >(null);
  const saveActionRef = useRef<(() => boolean) | null>(null);
  const afterSaveRef = useRef<
    { kind: "row"; row: Position } | { kind: "new" } | { kind: "close" } | null
  >(null);
  // A fresh form for every opened or saved record.
  const [epoch, setEpoch] = useState(0);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: Position }
    | { kind: "inactive"; row: Position; data: PositionData }
    | null
  >(null);
  // Saving disables, and archiving or closing removes, the focused control;
  // focus then moves to a heading instead of falling to the page.
  const listHeading = useRef<HTMLParagraphElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusOn = (to: "list" | "detail") =>
    focusAfterRender(
      () => (to === "list" ? listHeading : detailHeading).current,
    );

  function open(row: Position | null, data: PositionData) {
    setDraft({ row, data });
    setFormDirty(false);
    setEpoch((v) => v + 1);
  }
  function closeImmediate() {
    setDraft(null);
    setFormDirty(false);
    setFeedback(null);
    focusOn("list");
  }
  function requestSwitch(
    target:
      { kind: "row"; row: Position } | { kind: "new" } | { kind: "close" },
  ) {
    if (
      target.kind === "row" &&
      draft?.row?.id === target.row.id &&
      target.row.revision <= draft.row.revision
    )
      return;
    if (formDirty) {
      setPendingSwitch(target);
      return;
    }
    setFeedback(null);
    if (target.kind === "close") closeImmediate();
    else if (target.kind === "new") open(null, newPosition);
    else open(target.row, positionData(target.row));
  }
  function saved(row: Position) {
    const next = afterSaveRef.current;
    afterSaveRef.current = null;
    refreshSources();
    if (next) {
      if (next.kind === "close") closeImmediate();
      else if (next.kind === "new") open(null, newPosition);
      else open(next.row, positionData(next.row));
      return;
    }
    open(row, positionData(row));
  }
  function archived() {
    setDraft(null);
    setFormDirty(false);
    refreshSources();
  }
  async function save(data: PositionData) {
    const row = draft?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setConfirmation({ kind: "inactive", row, data });
      return;
    }
    await run(() => (row ? updatePosition(row, data) : createPosition(data)), {
      success: "Position saved.",
      onSuccess: saved,
      onFailure: () => {
        afterSaveRef.current = null;
      },
    });
    focusOn("detail");
  }
  async function confirm() {
    if (!confirmation) return;
    const action = confirmation;
    const result =
      action.kind === "archive"
        ? await run(() => archivePosition(action.row), {
            success: "Position archived.",
            onSuccess: archived,
          })
        : await run(() => updatePosition(action.row, action.data), {
            success: "Position made inactive.",
            onSuccess: saved,
            onFailure: () => {
              afterSaveRef.current = null;
            },
          });
    setConfirmation(null);
    const succeeded =
      result?.status === "success" || result?.status === "no_change";
    focusOn(action.kind === "archive" && succeeded ? "list" : "detail");
  }
  async function reload() {
    const row = draft?.row;
    if (!row) return;
    await run(() => getPosition(row.id), {
      success: "Loaded the latest saved version.",
      onSuccess: saved,
    });
    focusOn("detail");
  }
  const q = search.trim().toLowerCase();
  const visible = positions.filter(
    (row) =>
      matchesFilter(row, filter) &&
      (!q ||
        row.name.toLowerCase().includes(q) ||
        (row.display_label?.toLowerCase().includes(q) ?? false)),
  );
  return (
    <section className="section" aria-labelledby="positions-title">
      <header className="section-header">
        <div>
          <h2 id="positions-title">Positions</h2>
          <p className="section-lede">Listed in board order.</p>
        </div>
        <div className="cluster">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => requestSwitch({ kind: "new" })}
          >
            Add position
          </button>
        </div>
      </header>
      <div className="toolbar">
        <label>
          Search
          <input
            type="search"
            placeholder="Filter positions…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <RecordFilterSelect
          label="Position status"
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
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly={draft !== null}
        onReload={() => {
          void reload();
        }}
      />
      <div className="split">
        <div className="split-list">
          <p ref={listHeading} tabIndex={-1} className="split-list-header">
            <span>
              {visible.length === 0
                ? "No positions match this filter"
                : visible.length === 1
                  ? "1 position"
                  : `${visible.length} positions`}
            </span>
          </p>
          {visible.length > 0 && (
            <ul className="record-list" aria-label="Positions">
              {visible.map((row) => {
                const selected = draft?.row?.id === row.id;
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      className={`record-item${selected ? " is-selected" : ""}`}
                      aria-current={selected ? "true" : undefined}
                      disabled={busy}
                      onClick={() => requestSwitch({ kind: "row", row })}
                    >
                      <span className="record-title">
                        <span className="display">
                          {row.display_label ?? row.name}
                        </span>
                        {selected && formDirty && (
                          <span
                            className="dirty-dot"
                            title="Unsaved changes"
                            aria-label="Unsaved changes"
                          />
                        )}
                        <RecordStatusTag record={row} />
                      </span>
                      {row.display_label !== null && (
                        <span className="record-meta">{row.name}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="split-detail">
          {draft ? (
            <PositionForm
              key={epoch}
              headingRef={detailHeading}
              row={draft.row}
              initial={draft.data}
              busy={busy}
              feedback={feedback}
              onDirtyChange={setFormDirty}
              saveActionRef={saveActionRef}
              onSave={(data) => {
                void save(data);
              }}
              onCancel={() => requestSwitch({ kind: "close" })}
              onArchive={() => {
                if (draft.row)
                  setConfirmation({ kind: "archive", row: draft.row });
              }}
            />
          ) : (
            <div className="split-empty">
              <h3 className="pc-title">No position chosen</h3>
              <p>Choose a position to edit, or add one.</p>
            </div>
          )}
        </div>
      </div>
      {confirmation && (
        <Confirmation
          title={
            confirmation.kind === "archive"
              ? "Archive position?"
              : "Make position inactive?"
          }
          confirmLabel={
            confirmation.kind === "archive"
              ? "Archive position"
              : "Make inactive"
          }
          busyLabel={confirmation.kind === "archive" ? "Archiving…" : "Saving…"}
          danger={confirmation.kind === "archive"}
          busy={busy}
          onConfirm={() => {
            void confirm();
          }}
          onCancel={() => {
            afterSaveRef.current = null;
            setConfirmation(null);
          }}
        >
          <p>
            {confirmation.kind === "archive"
              ? "Archive or move this position’s active coverage first. Archiving can’t be undone."
              : "You can make it active again later."}
          </p>
        </Confirmation>
      )}
      {pendingSwitch && (
        <DirtySwitchDialog
          subject={draft?.row?.name ?? "this new position"}
          busy={busy}
          onSaveAndContinue={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            afterSaveRef.current = next;
            const started = saveActionRef.current?.() ?? false;
            if (!started) afterSaveRef.current = null;
          }}
          onDiscard={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            setFeedback(null);
            if (next.kind === "close") closeImmediate();
            else if (next.kind === "new") open(null, newPosition);
            else open(next.row, positionData(next.row));
          }}
          onCancel={() => setPendingSwitch(null)}
        />
      )}
    </section>
  );
}

function PositionForm({
  row,
  initial,
  busy,
  feedback,
  headingRef,
  onSave,
  onCancel,
  onArchive,
  onDirtyChange,
  saveActionRef,
}: {
  row: Position | null;
  initial: PositionData;
  busy: boolean;
  feedback?: Feedback | null | undefined;
  /** The form's heading, which takes focus after a save. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  onSave: (data: PositionData) => void;
  onCancel: () => void;
  onArchive: () => void;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  saveActionRef?: { current: (() => boolean) | null } | undefined;
}) {
  const [data, setData] = useState(initial);
  const statusHelp = useId();
  const archived = row !== null && row.archived_at !== null;
  const dirty = !archived && JSON.stringify(data) !== JSON.stringify(initial);
  useEffect(() => {
    onDirtyChange?.(dirty);
    // Hiding a tab suspends effects but preserves the edit.
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!saveActionRef) return;
    saveActionRef.current = () => {
      if (!data.name.trim() || !Number.isFinite(data.sort_order)) return false;
      onSave(data);
      return true;
    };
    return () => {
      saveActionRef.current = null;
    };
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="pc-title">
            {row ? row.name : "New position"}
            {row && <RecordStatusTag record={row} />}
          </h3>
        </div>
        <div className="cluster">
          <SaveStatusPill dirty={dirty} feedback={feedback ?? null} />
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={busy}
            onClick={onCancel}
          >
            Close
          </button>
        </div>
      </div>
      <DirtyBar
        dirty={dirty}
        busy={busy}
        saveLabel="Save position"
        onDiscard={() => setData(initial)}
        onSave={
          data.name.trim() && Number.isFinite(data.sort_order)
            ? () => onSave(data)
            : undefined
        }
      />
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Position details</legend>
        <div className="fields">
          <label>
            Name
            <input
              required
              maxLength={240}
              value={data.name}
              onChange={(e) => setData((d) => ({ ...d, name: e.target.value }))}
            />
          </label>
          <label>
            Display label
            <input
              maxLength={240}
              value={data.display_label ?? ""}
              onChange={(e) =>
                setData((d) => ({
                  ...d,
                  display_label: e.target.value || null,
                }))
              }
            />
          </label>
          <label>
            Sort order
            <input
              type="number"
              required
              step="1"
              min={-Number.MAX_SAFE_INTEGER}
              max={Number.MAX_SAFE_INTEGER}
              value={data.sort_order}
              onChange={(e) =>
                setData((d) => ({ ...d, sort_order: e.target.valueAsNumber }))
              }
            />
          </label>
          <div>
            <label>
              Status
              <select
                value={data.active_status}
                aria-describedby={statusHelp}
                onChange={(e) =>
                  setData((d) => ({
                    ...d,
                    active_status:
                      e.target.value === "inactive" ? "inactive" : "active",
                  }))
                }
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <p className="field-help" id={statusHelp}>
              A position with active coverage can&rsquo;t be made inactive or
              archived.
            </p>
          </div>
          <label className="span-all">
            Notes
            <textarea
              rows={3}
              maxLength={8000}
              placeholder={NOTES_PLACEHOLDER}
              value={data.notes ?? ""}
              onChange={(e) =>
                setData((d) => ({ ...d, notes: e.target.value || null }))
              }
            />
          </label>
        </div>
      </fieldset>
      <div className="form-actions">
        {!archived && (
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save position"}
          </button>
        )}
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={onCancel}
        >
          {archived ? "Close" : "Cancel"}
        </button>
        {row && !archived && (
          <>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={onArchive}
            >
              Archive position
            </button>
          </>
        )}
      </div>
    </form>
  );
}
