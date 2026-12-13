import { useMemo, useRef, useState } from "react";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { trapDialogFocus } from "../lib/dialogFocus";
import { formatHours } from "../lib/duration";
import { magnetStyle } from "../lib/magnetColor";
import {
  archiveCoverageItem,
  coverageItemData,
  createCoverageItem,
  dayLabels,
  isActive,
  listCoverageItems,
  positionData,
  updateCoverageItem,
  updatePosition,
  type CoverageItem,
  type CoverageTemplate,
  type DayType,
  type Position,
} from "../lib/positionsCoverage";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { readCommandResult } from "../lib/ipc";

const WEEKDAYS: readonly Exclude<DayType, "holiday_custom">[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
const SHORT_DAY: Record<Exclude<DayType, "holiday_custom">, string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

const tupleKey = (item: {
  shift_position_id: string;
  shift_template_id: string;
  actual_start_day_offset: number;
  actual_end_day_offset: number;
}) =>
  `${item.shift_position_id}|${item.shift_template_id}|${item.actual_start_day_offset}|${item.actual_end_day_offset}`;

const isOvernightShift = (shift: ShiftTemplate) =>
  shift.end_time < shift.start_time;

/**
 * 7-Day Weekly Coverage Blueprint Matrix:
 * Rows = Active Positions (sorted by sort_order, with reorder controls)
 * Columns = Mon–Sun active default weekday templates
 * Cells = 0..N shift pills with inline -/+ steppers, +1d offset badges,
 * last-item guardrail, and duplicate-safe Copy Mon -> Tue–Fri.
 */
export function CoverageBlueprintMatrix({
  positions,
  templates,
  shifts,
  sourceRefresh,
  refreshSources,
}: {
  positions: readonly Position[];
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  sourceRefresh: number;
  refreshSources: () => void;
}) {
  const [localRefresh, setLocalRefresh] = useState(0);
  const [copyConfirm, setCopyConfirm] = useState(false);
  const [addModal, setAddModal] = useState<{
    day: Exclude<DayType, "holiday_custom">;
    templateId: string;
    positionId: string;
  } | null>(null);
  const [newShiftId, setNewShiftId] = useState("");
  const [newCount, setNewCount] = useState(1);
  const [newOffsetMode, setNewOffsetMode] = useState<"0,0" | "0,1" | "1,1">(
    "0,0",
  );
  const addDialogRef = useRef<HTMLDialogElement>(null);

  const mutation = useRecordMutation();
  const { busy, feedback, setFeedback, run } = mutation;

  const activePositions = useMemo(
    () =>
      positions
        .filter((p) => isActive(p))
        .sort((a, b) =>
          a.sort_order !== b.sort_order
            ? a.sort_order - b.sort_order
            : a.name.localeCompare(b.name),
        ),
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

  const templateIdsKey = WEEKDAYS.map(
    (d) => `${d}:${defaultByDay.get(d)?.id ?? ""}`,
  ).join(",");

  const itemsQuery = useCommandQuery(
    `matrix:${sourceRefresh}:${localRefresh}:${templateIdsKey}`,
    async () => {
      const entries = await Promise.all(
        WEEKDAYS.map(async (day) => {
          const tpl = defaultByDay.get(day);
          if (!tpl) return [day, [] as readonly CoverageItem[]] as const;
          const res = await listCoverageItems(tpl.id, "active");
          return [day, readCommandResult(res)] as const;
        }),
      );
      return {
        status: "success" as const,
        data: new Map<
          Exclude<DayType, "holiday_custom">,
          readonly CoverageItem[]
        >(entries),
      };
    },
  );

  const dayItems = itemsQuery.data;

  function bump() {
    setLocalRefresh((v) => v + 1);
  }

  function stepCount(
    item: CoverageItem,
    delta: number,
    dayActiveCount: number,
  ) {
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
      void run(() => archiveCoverageItem(item), {
        success: "Removed shift from daily coverage.",
        onSuccess: bump,
      });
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
        onSuccess: bump,
      },
    );
  }

  async function reorderPosition(index: number, direction: -1 | 1) {
    const a = activePositions[index];
    const b = activePositions[index + direction];
    if (!a || !b) return;
    const orderA = a.sort_order;
    const orderB = b.sort_order === orderA ? orderA + direction : b.sort_order;
    await run(
      async () => {
        const resA = await updatePosition(a, {
          ...positionData(a),
          sort_order: orderB,
        });
        if (resA.status !== "success" && resA.status !== "no_change")
          return resA;
        return updatePosition(b, {
          ...positionData(b),
          sort_order: orderA,
        });
      },
      {
        success: `Moved ${a.display_label ?? a.name} ${direction < 0 ? "up" : "down"}.`,
        onSuccess: () => refreshSources(),
      },
    );
  }

  function openAddModal(
    day: Exclude<DayType, "holiday_custom">,
    positionId: string,
  ) {
    const tpl = defaultByDay.get(day);
    if (!tpl) return;
    const firstShift = activeShifts[0];
    setNewShiftId(firstShift?.id ?? "");
    setNewCount(1);
    setNewOffsetMode(
      firstShift && isOvernightShift(firstShift) ? "0,1" : "0,0",
    );
    setAddModal({ day, templateId: tpl.id, positionId });
    setFeedback(null);
    queueMicrotask(() => {
      if (addDialogRef.current && !addDialogRef.current.open) {
        addDialogRef.current.showModal();
      }
    });
  }

  function closeAddModal() {
    if (addDialogRef.current?.open) addDialogRef.current.close();
    setAddModal(null);
  }

  function submitAddShift() {
    if (!addModal || !newShiftId) return;
    const [startOff, endOff] = newOffsetMode.split(",").map(Number);
    const pos = activePositions.find((p) => p.id === addModal.positionId);
    void run(
      () =>
        createCoverageItem({
          coverage_template_id: addModal.templateId,
          shift_position_id: addModal.positionId,
          shift_template_id: newShiftId,
          display_label: null,
          sort_order: pos?.sort_order ?? 10,
          required_count: Math.max(1, Math.min(100, newCount)),
          actual_start_day_offset: startOff ?? 0,
          actual_end_day_offset: endOff ?? 0,
          active_status: "active",
          notes: null,
        }),
      {
        success: "Added shift to coverage.",
        onSuccess: () => {
          closeAddModal();
          bump();
        },
      },
    );
  }

  async function copyMonToTueFri() {
    if (!dayItems) return;
    const monItems = dayItems.get("monday") ?? [];
    if (monItems.length === 0) {
      setCopyConfirm(false);
      setFeedback({
        message: "Monday has no active shifts to copy.",
        stale: false,
        failed: true,
      });
      return;
    }
    const targetDays: readonly Exclude<DayType, "holiday_custom">[] = [
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
    ];
    let added = 0;
    let updated = 0;
    await run<unknown>(
      async () => {
        for (const day of targetDays) {
          const tpl = defaultByDay.get(day);
          if (!tpl) continue;
          const existing = dayItems.get(day) ?? [];
          const existingMap = new Map<string, CoverageItem>();
          for (const item of existing) existingMap.set(tupleKey(item), item);

          for (const src of monItems) {
            const match = existingMap.get(tupleKey(src));
            if (match) {
              if (match.required_count !== src.required_count) {
                const res = await updateCoverageItem(match, {
                  ...coverageItemData(match),
                  required_count: src.required_count,
                });
                if (res.status !== "success" && res.status !== "no_change") {
                  return res;
                }
                updated += 1;
              }
            } else {
              const res = await createCoverageItem({
                ...coverageItemData(src),
                coverage_template_id: tpl.id,
              });
              if (res.status !== "success" && res.status !== "no_change") {
                return res;
              }
              added += 1;
            }
          }
        }
        return { status: "success" as const, data: { added, updated } };
      },
      {
        success: `Copied Monday coverage to Tue–Fri (${added} added, ${updated} updated).`,
        onSuccess: () => {
          setCopyConfirm(false);
          bump();
        },
        onFailure: () => setCopyConfirm(false),
      },
    );
  }

  const selectedAddShift = activeShifts.find((s) => s.id === newShiftId);
  const selectedIsOvernight = selectedAddShift
    ? isOvernightShift(selectedAddShift)
    : false;

  return (
    <div className="cov-matrix-wrap">
      <div className="cov-matrix-bar">
        <p className="field-help" style={{ margin: 0 }}>
          Showing each weekday&rsquo;s active default coverage template. Adjust
          headcounts inline or click <strong>+</strong> to assign a shift to a
          day.
        </p>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy || !dayItems || !defaultByDay.has("monday")}
          onClick={() => setCopyConfirm(true)}
        >
          Copy Mon → Tue–Fri
        </button>
      </div>

      {!addModal && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={bump}
          reloadLabel="Reload coverage"
        />
      )}

      {itemsQuery.error && (
        <LoadError message={itemsQuery.error} onRetry={itemsQuery.reload} />
      )}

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
                    <span className="cov-day-short">{SHORT_DAY[day]}</span>
                    <span className="cov-day-tpl" title={tpl?.name}>
                      {tpl ? tpl.name : "No default"}
                    </span>
                  </th>
                );
              })}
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
                        disabled={busy || idx === 0}
                        aria-label={`Move ${pos.name} up`}
                        title="Move up"
                        onClick={() => void reorderPosition(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        disabled={busy || idx === activePositions.length - 1}
                        aria-label={`Move ${pos.name} down`}
                        title="Move down"
                        onClick={() => void reorderPosition(idx, 1)}
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                </th>
                {WEEKDAYS.map((day) => {
                  const list = dayItems?.get(day) ?? [];
                  const cellItems = list.filter(
                    (i) => i.shift_position_id === pos.id,
                  );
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
                              : item.actual_end_day_offset === 1
                                ? "☾"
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
                                    ? `${shift.start_time}–${shift.end_time}`
                                    : "Shift"}
                                </span>
                                {offsetTag && (
                                  <span
                                    className="cov-pill-offset"
                                    title={
                                      offsetTag === "+1d"
                                        ? "Runs on the next calendar morning"
                                        : "Overnight shift ending next day"
                                    }
                                  >
                                    {offsetTag}
                                  </span>
                                )}
                              </div>
                              <div className="cov-stepper">
                                <button
                                  type="button"
                                  className="cov-step-btn"
                                  disabled={busy || isLastInDay}
                                  aria-label={
                                    item.required_count === 1
                                      ? `Remove ${shift?.name ?? "shift"} from ${dayLabels[day]}`
                                      : `Decrease count for ${shift?.name ?? "shift"} on ${dayLabels[day]}`
                                  }
                                  title={
                                    isLastInDay
                                      ? "Each weekday default must keep at least one active shift"
                                      : item.required_count === 1
                                        ? "Remove shift from this day"
                                        : "Decrease required staff"
                                  }
                                  onClick={() =>
                                    stepCount(item, -1, dayTotalActive)
                                  }
                                >
                                  −
                                </button>
                                <span className="cov-step-val">
                                  {item.required_count}
                                </span>
                                <button
                                  type="button"
                                  className="cov-step-btn"
                                  disabled={busy || item.required_count >= 100}
                                  aria-label={`Increase count for ${shift?.name ?? "shift"} on ${dayLabels[day]}`}
                                  title="Increase required staff"
                                  onClick={() =>
                                    stepCount(item, 1, dayTotalActive)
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
                            disabled={busy || activeShifts.length === 0}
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
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Daily totals</th>
              {WEEKDAYS.map((day) => {
                const list = dayItems?.get(day) ?? [];
                let slots = 0;
                let paidMins = 0;
                for (const item of list) {
                  slots += item.required_count;
                  const shift = shiftById.get(item.shift_template_id);
                  if (shift)
                    paidMins += shift.paid_minutes * item.required_count;
                }
                return (
                  <td key={day} className="cov-foot-cell">
                    <strong>{slots}</strong> slots ·{" "}
                    <span className="muted">{formatHours(paidMins)}</span>
                  </td>
                );
              })}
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
          if (!busy) closeAddModal();
        }}
      >
        {addModal && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitAddShift();
            }}
          >
            <div className="dialog-header">
              <h2 id="cov-add-title">Add shift · {dayLabels[addModal.day]}</h2>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                disabled={busy}
                onClick={closeAddModal}
              >
                Close
              </button>
            </div>
            <div className="dialog-body">
              {feedback && (
                <RecordFeedback
                  feedback={feedback}
                  busy={busy}
                  onReload={bump}
                />
              )}
              <div className="fields">
                <label className="span-all">
                  Shift template
                  <select
                    required
                    value={newShiftId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setNewShiftId(id);
                      const sh = activeShifts.find((s) => s.id === id);
                      if (sh) {
                        setNewOffsetMode(isOvernightShift(sh) ? "0,1" : "0,0");
                      }
                    }}
                  >
                    {activeShifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.start_time}–{s.end_time},{" "}
                        {formatHours(s.paid_minutes)})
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
                    value={newCount}
                    onChange={(e) =>
                      setNewCount(Math.max(1, e.target.valueAsNumber || 1))
                    }
                  />
                </label>
                <label>
                  Day timing
                  <select
                    value={newOffsetMode}
                    onChange={(e) =>
                      setNewOffsetMode(e.target.value as "0,0" | "0,1" | "1,1")
                    }
                  >
                    {selectedIsOvernight ? (
                      <option value="0,1">
                        Starts operational day, ends next morning (0 → +1)
                      </option>
                    ) : (
                      <>
                        <option value="0,0">
                          Same operational day (0 → 0)
                        </option>
                        <option value="1,1">
                          Next calendar morning (+1 → +1)
                        </option>
                      </>
                    )}
                  </select>
                </label>
              </div>
            </div>
            <div className="dialog-footer">
              <button
                type="button"
                className="btn btn-quiet"
                disabled={busy}
                onClick={closeAddModal}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !newShiftId}
              >
                {busy ? "Adding…" : "Add to coverage"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      {copyConfirm && (
        <Confirmation
          title="Copy Monday coverage to Tuesday–Friday?"
          confirmLabel="Copy Mon → Tue–Fri"
          busyLabel="Copying…"
          busy={busy}
          onConfirm={() => void copyMonToTueFri()}
          onCancel={() => setCopyConfirm(false)}
        >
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
