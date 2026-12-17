import { isActive } from "../lib/records";
import { mondayFirst as WEEKDAYS } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Confirmation,
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { trapDialogFocus } from "../lib/dialogFocus";
import { formatHours } from "../lib/duration";
import { magnetStyle } from "../lib/magnetColor";
import { formatShiftWithClock } from "../lib/shiftTime";
import {
  archiveCoverageItem,
  coverageItemData,
  createCoverageItem,
  dayLabels,
  isOvernightShift,
  listCoverageItems,
  copyMondayCoverage,
  updateCoverageItem,
  swapPositionOrder,
  type CoverageItem,
  type CoverageTemplate,
  type DayType,
  type Position,
} from "../lib/positionsCoverage";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { timingFor, timings, type Timing } from "./timings";
import { useAnnouncement } from "../lib/announce";

const TEMPLATE_CHANGED =
  "The default template changed. Close and reopen this day.";
const POSITION_INACTIVE =
  "This position is no longer active. Reopen the matrix to choose another.";
const DUPLICATE_SHIFT =
  "This shift is already scheduled at that time. Increase its headcount in the matrix or choose another shift or day timing.";

function useMatrixDay(template: CoverageTemplate | undefined, version: number) {
  const query = useCommandQuery(
    template ? JSON.stringify([template.id, version]) : null,
    () => listCoverageItems(template!.id, "active"),
  );
  const items = template && !query.stale ? query.data : null;
  const byPosition = useMemo(() => {
    const groups = new Map<string, CoverageItem[]>();
    for (const item of items ?? []) {
      const group = groups.get(item.shift_position_id);
      if (group) group.push(item);
      else groups.set(item.shift_position_id, [item]);
    }
    return groups;
  }, [items]);
  return { ...query, items, byPosition };
}

/**
 * 7-Day Weekly Coverage Blueprint Matrix:
 * Rows = Active Positions (sorted by sort_order, with reorder controls)
 * Columns = Mon–Sun active default weekday templates
 * Cells = 0..N shift pills with inline -/+ steppers, +1d offset badges,
 * last-item guardrail, and duplicate-safe Copy Mon -> Tue–Fri.
 */
export function CoverageBlueprintMatrix({
  positions,
  onSavingChange,
  templates,
  shifts,
  sourceRefresh,
  refreshSources,
  reloadPositions,
  positionsPending,
}: {
  positions: readonly Position[];
  onSavingChange: (saving: boolean) => void;
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  sourceRefresh: number;
  refreshSources: () => void;
  reloadPositions: () => void;
  positionsPending: boolean;
}) {
  const [copyConfirm, setCopyConfirm] = useState(false);
  const [removal, setRemoval] = useState<{
    day: Weekday;
    item: CoverageItem;
  } | null>(null);
  const [addModal, setAddModal] = useState<{
    day: Exclude<DayType, "holiday_custom">;
    templateId: string;
    positionId: string;
    initialShift: ShiftTemplate;
  } | null>(null);
  const [newShiftId, setNewShiftId] = useState("");
  const [newCount, setNewCount] = useState("1");
  const [newTiming, setNewTiming] = useState<Timing>(timings[0]);
  const addDialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = addDialogRef.current;
    if (addModal && dialog && !dialog.open) dialog.showModal();
  }, [addModal]);

  const mutation = useRecordMutation(onSavingChange);
  const { feedback, setFeedback, run } = mutation;

  const activePositions = useMemo(
    () => positions.filter(isActive),
    [positions],
  );
  const activeShifts = useMemo(
    () => shifts.filter((s) => isActive(s)),
    [shifts],
  );
  const shiftById = useMemo(() => {
    const map = new Map<string, ShiftTemplate>();
    for (const s of shifts) map.set(s.id, s);
    return map;
  }, [shifts]);
  /** Required slots and paid minutes for a set of coverage items. */
  function totals(items: readonly CoverageItem[]) {
    let slots = 0;
    let minutes = 0;
    for (const item of items) {
      slots += item.required_count;
      const shift = shiftById.get(item.shift_template_id);
      if (shift) minutes += shift.paid_minutes * item.required_count;
    }
    return { slots, minutes };
  }

  const defaultByDay = useMemo(() => {
    const map = new Map<Exclude<DayType, "holiday_custom">, CoverageTemplate>();
    for (const d of WEEKDAYS) {
      const def = templates.find(
        (t) => t.day_type === d && t.is_default && isActive(t),
      );
      if (def) map.set(d, def);
    }
    return map;
  }, [templates]);

  // Each day owns its read. Changing one headcount shouldn't reload six
  // unrelated templates. Bulk operations still refresh the whole matrix.
  const queries = {
    monday: useMatrixDay(defaultByDay.get("monday"), sourceRefresh),
    tuesday: useMatrixDay(defaultByDay.get("tuesday"), sourceRefresh),
    wednesday: useMatrixDay(defaultByDay.get("wednesday"), sourceRefresh),
    thursday: useMatrixDay(defaultByDay.get("thursday"), sourceRefresh),
    friday: useMatrixDay(defaultByDay.get("friday"), sourceRefresh),
    saturday: useMatrixDay(defaultByDay.get("saturday"), sourceRefresh),
    sunday: useMatrixDay(defaultByDay.get("sunday"), sourceRefresh),
  };
  const loadError = WEEKDAYS.map((day) => queries[day].error).find(Boolean);
  const busy =
    mutation.busy ||
    WEEKDAYS.some((day) => queries[day].loading) ||
    Boolean(loadError);

  function reloadCoverage() {
    setFeedback(null);
    refreshSources();
  }

  function stepCount(
    day: Weekday,
    item: CoverageItem,
    delta: number,
    dayActiveCount: number,
  ) {
    if (busy) return;
    const next = item.required_count + delta;
    if (next > 100) return;
    if (next <= 0) {
      if (dayActiveCount <= 1) {
        setFeedback({
          message:
            "Each weekday default template must keep at least one active shift.",
          stale: false,
          failed: true,
        });
        return;
      }
      setRemoval({ day, item });
      return;
    }
    void run(
      () =>
        updateCoverageItem(item, {
          ...coverageItemData(item),
          required_count: next,
        }),
      {
        success: `Updated headcount to ${next}.`,
        onSuccess: queries[day].reload,
      },
    );
  }

  function removeShift(day: Weekday, item: CoverageItem) {
    if (busy) return;
    void run(() => archiveCoverageItem(item), {
      success: "Removed shift from daily coverage.",
      onSuccess: () => {
        setRemoval(null);
        queries[day].reload();
      },
      onFailure: () => setRemoval(null),
    });
  }

  async function reorderPosition(index: number, direction: -1 | 1) {
    const a = activePositions[index];
    const b = activePositions[index + direction];
    if (!a || !b || busy || positionsPending) return;
    await run(
      () => (direction < 0 ? swapPositionOrder(b, a) : swapPositionOrder(a, b)),
      {
        success: `Moved ${a.display_label ?? a.name} ${direction < 0 ? "up" : "down"}.`,
        // Reordering changes position revisions, never the seven day templates.
        onSuccess: reloadPositions,
      },
    );
  }

  function openAddModal(
    day: Exclude<DayType, "holiday_custom">,
    positionId: string,
  ) {
    const tpl = defaultByDay.get(day);
    if (!tpl) return;
    // Prefer an unused shift. Never silently move a duplicate to tomorrow.
    const existing = queries[day].byPosition.get(positionId) ?? [];
    const scheduled = new Set(
      existing
        .filter((item) => item.actual_start_day_offset === 0)
        .map((item) => item.shift_template_id),
    );
    const initialShift =
      activeShifts.find((shift) => !scheduled.has(shift.id)) ?? activeShifts[0];
    if (!initialShift) return;
    setNewShiftId(initialShift.id);
    setNewCount("1");
    setNewTiming(timingFor(initialShift));
    setAddModal({ day, templateId: tpl.id, positionId, initialShift });
    setFeedback(null);
  }

  function closeAddModal() {
    if (addDialogRef.current?.open) addDialogRef.current.close();
    setAddModal(null);
  }

  function submitAddShift() {
    if (
      busy ||
      !addModal ||
      !selectedAddShift ||
      !addPosition ||
      duplicate ||
      templateChanged
    )
      return;
    void run(
      () =>
        createCoverageItem({
          coverage_template_id: addModal.templateId,
          shift_position_id: addModal.positionId,
          shift_template_id: newShiftId,
          display_label: null,
          sort_order: addPosition.sort_order,
          required_count: Number(newCount),
          actual_start_day_offset: newTiming.start,
          actual_end_day_offset: newTiming.end,
          active_status: "active",
          notes: null,
        }),
      {
        success: "Added shift to coverage.",
        onSuccess: () => {
          closeAddModal();
          queries[addModal.day].reload();
        },
      },
    );
  }

  async function copyMonToTueFri() {
    if (busy) return;
    const days: {
      template: CoverageTemplate;
      items: readonly CoverageItem[];
    }[] = [];
    for (const day of WEEKDAYS.slice(0, 5)) {
      const template = defaultByDay.get(day);
      const items = queries[day].items;
      if (!template || !items?.length) {
        setCopyConfirm(false);
        setFeedback({
          message: `Check the default coverage for ${dayLabels[day]} before copying.`,
          stale: true,
          failed: true,
        });
        return;
      }
      days.push({ template, items });
    }
    await run(() => copyMondayCoverage(days), {
      success: ({ added, updated }) =>
        `Copied Monday coverage to Tue–Fri (${added} added, ${updated} updated).`,
      onSuccess: () => {
        setCopyConfirm(false);
        for (const day of WEEKDAYS.slice(1, 5)) queries[day].reload();
      },
      onFailure: () => setCopyConfirm(false),
    });
  }

  const templateChanged =
    addModal && defaultByDay.get(addModal.day)?.id !== addModal.templateId;
  const selectedAddShift = activeShifts.find((s) => s.id === newShiftId);
  const addPosition =
    addModal && activePositions.find((p) => p.id === addModal.positionId);
  const duplicate =
    addModal &&
    queries[addModal.day].byPosition
      .get(addModal.positionId)
      ?.some(
        (item) =>
          item.shift_template_id === newShiftId &&
          `${item.actual_start_day_offset},${item.actual_end_day_offset}` ===
            newTiming.value,
      );
  // Declared after the effect that opens the dialog, so these are read
  // inside it.
  useAnnouncement(templateChanged ? TEMPLATE_CHANGED : "", "assertive");
  useAnnouncement(
    addModal && !addPosition ? POSITION_INACTIVE : "",
    "assertive",
  );
  useAnnouncement(duplicate ? DUPLICATE_SHIFT : "");
  const { requestClose, confirmation } = useDialogDraft(
    !!addModal &&
      (newShiftId !== addModal.initialShift.id ||
        newCount !== "1" ||
        newTiming !== timingFor(addModal.initialShift)),
    "the new coverage shift",
    closeAddModal,
  );
  const selectedIsOvernight = selectedAddShift
    ? isOvernightShift(selectedAddShift)
    : false;
  const saved =
    !addModal && feedback && !feedback.failed && !feedback.stale
      ? feedback.message
      : "";

  return (
    <div className="cov-matrix-wrap">
      <div className="cov-matrix-bar">
        <div className="cov-matrix-status">
          <p
            className="field-help"
            style={{ visibility: saved ? "hidden" : "visible" }}
          >
            Showing each weekday&rsquo;s active default coverage template.
            Adjust headcounts inline or click <strong>+ Add</strong> to assign a
            shift to a day.
          </p>
          <span role="status">{saved}</span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || !defaultByDay.has("monday")}
          onClick={() => setCopyConfirm(true)}
        >
          Copy Mon → Tue–Fri
        </button>
      </div>

      {!addModal && (
        <RecordFeedback
          feedback={feedback}
          errorsOnly
          busy={mutation.busy}
          onReload={reloadCoverage}
          reloadLabel="Reload coverage"
        />
      )}

      {loadError && <LoadError message={loadError} onRetry={refreshSources} />}

      <div
        className="cov-matrix-scroll"
        role="region"
        aria-label="Weekly coverage blueprint matrix"
      >
        <table className="cov-matrix-table">
          <colgroup>
            <col className="cov-pos-col" />
            {WEEKDAYS.map((d) => (
              <col key={d} />
            ))}
            <col className="cov-total-col" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="cov-corner">
                Position
              </th>
              {WEEKDAYS.map((day) => {
                const tpl = defaultByDay.get(day);
                const isWknd = day === "saturday" || day === "sunday";
                return (
                  <th
                    key={day}
                    scope="col"
                    className={isWknd ? "is-weekend" : undefined}
                  >
                    <span className="cov-day-short">
                      {dayLabels[day].slice(0, 3)}
                    </span>
                    <span className="cov-day-tpl" title={tpl?.name}>
                      {tpl ? tpl.name : "No default"}
                    </span>
                  </th>
                );
              })}
              <th scope="col" className="cov-total-head">
                <span className="cov-day-short">Week</span>
                <span className="cov-day-tpl">Total</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {activePositions.map((pos, idx) => (
              <tr key={pos.id}>
                <th scope="row" className="cov-pos-head">
                  <div className="cov-pos-cell">
                    <div>
                      <span className="cov-pos-name">
                        {pos.display_label ?? pos.name}
                      </span>
                      {pos.display_label && (
                        <span className="cov-pos-sub">{pos.name}</span>
                      )}
                    </div>
                    <div
                      className="cov-reorder"
                      role="group"
                      aria-label={`Reorder ${pos.name}`}
                    >
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        // Stays focusable at the top, so focus is not lost there.
                        aria-disabled={busy || positionsPending || idx === 0}
                        aria-label={`Move ${pos.name} up`}
                        title="Move up"
                        onClick={() => void reorderPosition(idx, -1)}
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        aria-disabled={
                          busy ||
                          positionsPending ||
                          idx === activePositions.length - 1
                        }
                        aria-label={`Move ${pos.name} down`}
                        title="Move down"
                        onClick={() => void reorderPosition(idx, 1)}
                      >
                        ▼
                      </button>
                    </div>
                  </div>
                </th>
                {WEEKDAYS.map((day) => {
                  const list = queries[day].items ?? [];
                  const cellItems = queries[day].byPosition.get(pos.id) ?? [];
                  const dayTotalActive = list.length;
                  const isWknd = day === "saturday" || day === "sunday";
                  const hasTpl = defaultByDay.has(day);
                  return (
                    <td key={day} className={isWknd ? "is-weekend" : undefined}>
                      <div className="cov-cell-items">
                        {cellItems.map((item) => {
                          const shift = shiftById.get(item.shift_template_id);
                          const isLastInDay =
                            item.required_count === 1 && dayTotalActive <= 1;
                          const offsetTag =
                            item.actual_start_day_offset === 1 &&
                            item.actual_end_day_offset === 1
                              ? "+1d"
                              : null;
                          return (
                            <div
                              key={item.id}
                              className="cov-shift-pill"
                              style={magnetStyle(shift?.color_hex)}
                            >
                              <div className="cov-pill-info">
                                <span
                                  className="cov-pill-name"
                                  title={
                                    shift
                                      ? `${shift.name} (${shift.start_time}–${shift.end_time})`
                                      : "Shift"
                                  }
                                >
                                  {shift
                                    ? shift.display_label?.trim() || shift.name
                                    : "Shift"}
                                </span>
                                {offsetTag && (
                                  <span
                                    className="cov-pill-offset"
                                    title="Runs on the next calendar morning"
                                  >
                                    {offsetTag}
                                  </span>
                                )}
                              </div>
                              {shift && (
                                <span className="cov-pill-clock">
                                  {shift.start_time}–{shift.end_time}
                                </span>
                              )}
                              <div className="cov-stepper">
                                <button
                                  type="button"
                                  className={`cov-step-btn${item.required_count === 1 && !isLastInDay ? " is-remove-step" : ""}`}
                                  disabled={isLastInDay}
                                  aria-disabled={busy || isLastInDay}
                                  aria-label={
                                    item.required_count === 1
                                      ? `Remove ${pos.name} · ${shift?.name ?? "shift"} from ${dayLabels[day]}`
                                      : `Decrease count for ${pos.name} · ${shift?.name ?? "shift"} on ${dayLabels[day]}`
                                  }
                                  title={
                                    isLastInDay
                                      ? "Each weekday default must keep at least one active shift"
                                      : item.required_count === 1
                                        ? "Remove shift from this day"
                                        : "Decrease required staff"
                                  }
                                  onClick={() =>
                                    stepCount(day, item, -1, dayTotalActive)
                                  }
                                >
                                  {item.required_count === 1 && !isLastInDay
                                    ? "×"
                                    : "−"}
                                </button>
                                <span className="cov-step-val">
                                  {item.required_count}
                                </span>
                                <button
                                  type="button"
                                  className="cov-step-btn"
                                  disabled={item.required_count >= 100}
                                  aria-disabled={
                                    busy || item.required_count >= 100
                                  }
                                  aria-label={`Increase count for ${pos.name} · ${shift?.name ?? "shift"} on ${dayLabels[day]}`}
                                  title="Increase required staff"
                                  onClick={() =>
                                    stepCount(day, item, 1, dayTotalActive)
                                  }
                                >
                                  +
                                </button>
                              </div>
                            </div>
                          );
                        })}
                        {hasTpl && (
                          <button
                            type="button"
                            className="cov-add-btn"
                            disabled={
                              busy ||
                              positionsPending ||
                              activeShifts.length === 0
                            }
                            aria-label={`Add shift for ${pos.name} on ${dayLabels[day]}`}
                            onClick={() => openAddModal(day, pos.id)}
                          >
                            + Add
                          </button>
                        )}
                      </div>
                    </td>
                  );
                })}
                <TotalCell
                  className="cov-total-cell"
                  total={totals(
                    WEEKDAYS.flatMap(
                      (day) => queries[day].byPosition.get(pos.id) ?? [],
                    ),
                  )}
                />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Daily totals</th>
              {WEEKDAYS.map((day) => {
                const { items: list, error, loading } = queries[day];
                if (loading || error || !list)
                  return (
                    <td key={day}>
                      {loading
                        ? "Loading…"
                        : error
                          ? "Unavailable"
                          : "No default"}
                    </td>
                  );
                const { slots, minutes } = totals(list);
                return (
                  <td key={day}>
                    <strong>{slots}</strong> slots ·{" "}
                    <span className="muted">{formatHours(minutes)}</span>
                  </td>
                );
              })}
              <TotalCell
                className="cov-total-foot"
                total={totals(
                  WEEKDAYS.flatMap((day) => queries[day].items ?? []),
                )}
              />
            </tr>
          </tfoot>
        </table>
      </div>

      <dialog
        closedby="any"
        ref={addDialogRef}
        className="dialog"
        aria-labelledby="cov-add-title"
        onKeyDown={trapDialogFocus}
        onCancel={(e) => {
          e.preventDefault();
          if (!mutation.busy) requestClose();
        }}
        onClose={(e) => {
          // A repeated Escape can close it even though cancel was prevented.
          if (e.currentTarget.open) return;
          setAddModal(null);
          confirmation?.onCancel();
        }}
      >
        {addModal && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitAddShift();
            }}
          >
            <h2 id="cov-add-title">
              Add shift · {dayLabels[addModal.day]}
              {addPosition &&
                ` · ${addPosition.display_label ?? addPosition.name}`}
            </h2>
            <div className="stack">
              {feedback && (
                <RecordFeedback
                  feedback={feedback}
                  busy={busy}
                  onReload={reloadCoverage}
                  reloadLabel="Reload coverage"
                />
              )}
              {loadError && (
                <LoadError message={loadError} onRetry={refreshSources} />
              )}
              {templateChanged && (
                <p className="notice notice-error">{TEMPLATE_CHANGED}</p>
              )}
              {!addPosition && (
                <p className="notice notice-error">{POSITION_INACTIVE}</p>
              )}
              <div className="fields">
                <label className="span-all">
                  Shift template
                  <select
                    required
                    disabled={mutation.busy}
                    value={newShiftId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setNewShiftId(id);
                      const sh = activeShifts.find((s) => s.id === id);
                      if (sh) setNewTiming(timingFor(sh, newTiming.start));
                    }}
                  >
                    {activeShifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {formatShiftWithClock(s.name, s.start_time, s.end_time)}{" "}
                        · {formatHours(s.paid_minutes)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Required staff
                  <input
                    type="number"
                    required
                    min={1}
                    max={100}
                    disabled={mutation.busy}
                    value={newCount}
                    onChange={(e) => setNewCount(e.target.value)}
                  />
                </label>
                <label className="span-all">
                  Day timing
                  <select
                    disabled={mutation.busy}
                    value={newTiming.value}
                    onChange={(e) => {
                      const timing = timings.find(
                        (t) => t.value === e.target.value,
                      );
                      if (timing) setNewTiming(timing);
                    }}
                  >
                    {timings
                      .filter(
                        (t) => selectedIsOvernight === (t.start !== t.end),
                      )
                      .map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              {duplicate && (
                <p className="notice notice-warn">{DUPLICATE_SHIFT}</p>
              )}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={mutation.busy}
                onClick={requestClose}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  busy ||
                  !selectedAddShift ||
                  !addPosition ||
                  !!templateChanged ||
                  !!duplicate
                }
              >
                {mutation.busy ? "Adding…" : "Add to coverage"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {confirmation && <DirtySwitchDialog {...confirmation} />}
      {removal && (
        <Confirmation
          title={`Remove shift from ${dayLabels[removal.day]} coverage?`}
          confirmLabel="Remove shift"
          busyLabel="Removing…"
          danger
          busy={mutation.busy}
          confirmDisabled={busy}
          onConfirm={() => removeShift(removal.day, removal.item)}
          onCancel={() => setRemoval(null)}
        >
          <p>
            This permanently archives{" "}
            {shiftById.get(removal.item.shift_template_id)?.name ??
              "this shift"}{" "}
            for{" "}
            {positions.find((p) => p.id === removal.item.shift_position_id)
              ?.name ?? "this position"}{" "}
            on every {dayLabels[removal.day]}
            {removal.item.actual_start_day_offset === 1
              ? " (starts the next calendar day)"
              : removal.item.actual_end_day_offset === 1
                ? " (overnight)"
                : " (same day)"}
            . Existing schedules stay unchanged. Date exceptions that use this
            shift will need review.
          </p>
        </Confirmation>
      )}
      {copyConfirm && (
        <Confirmation
          title="Copy Monday coverage to Tuesday–Friday?"
          confirmLabel="Copy Mon → Tue–Fri"
          busyLabel="Copying…"
          busy={mutation.busy}
          confirmDisabled={busy}
          onConfirm={() => void copyMonToTueFri()}
          onCancel={() => setCopyConfirm(false)}
        >
          {loadError && (
            <LoadError message={loadError} onRetry={refreshSources} />
          )}
          <p>
            Every active shift from Monday&rsquo;s default template will be
            added to Tuesday, Wednesday, Thursday, and Friday (or have its
            required headcount updated if that exact position &amp; shift
            already exists). Existing unique shifts on Tue–Fri are kept intact.
          </p>
        </Confirmation>
      )}
    </div>
  );
}

function TotalCell({
  className,
  total,
}: {
  className: string;
  total: { slots: number; minutes: number };
}) {
  return (
    <td className={className}>
      <strong>{total.slots}</strong>
      <span className="muted">{formatHours(total.minutes)}</span>
    </td>
  );
}
