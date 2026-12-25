import { formatLocalTimestamp } from "../lib/fileDetails";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { Confirmation, LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { editorFindingLabel } from "../lib/editorText";
import { getSettings, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import {
  editAssignment,
  type Finding as EditorFinding,
} from "../lib/scheduleEditor";
import { formatHours } from "../lib/duration";
import { displayFriendlyDate } from "../lib/localDate";
import { magnetStyle } from "../lib/magnetColor";
import { staffLabels } from "../lib/staffLabels";
import { textSearchKey } from "../lib/text";
import {
  employeeLabel,
  positionLabel,
  positionWithSlot,
  boardShiftClock,
  isOpen,
} from "../lib/board";
import { uncoveredMinutes } from "../lib/handoffTimeline";
import {
  draftWorkload,
  paidOnce,
  policyFromSettings,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import {
  planChoiceDetails,
  scheduleHref,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  blockingAssignments,
  byFinding,
  countFindings,
  listAcceptedFindings,
  provisionalCoverage,
  loadReviewedAssignments,
  settledFindings,
  type AcceptedFindings,
  type ValidationResult,
} from "../lib/validation";
import { planLabel } from "../year/yearPlan";
import { ReviewDialog } from "./ReviewDialog";

function useDraft(plan: Schedule | undefined, policy: SchedulingPolicy | null) {
  const query = useAsyncQuery(
    plan ? plan.id + ":" + plan.revision : null,
    async () => {
      if (!plan) throw new Error("Choose a draft.");
      const [reviewed, accepted] = await Promise.all([
        loadReviewedAssignments(plan),
        listAcceptedFindings(plan.id).then(readCommandResult),
      ]);
      return { ...reviewed, accepted: byFinding(accepted) };
    },
  );
  const data = query.currentData;
  const summary = useMemo(
    () => data && policy && summarize(data, policy),
    [data, policy],
  );
  return { ...query, data, summary };
}

interface DraftSummaryMetric {
  readonly label: string;
  readonly display: string;
  readonly value: number | null;
  /** Formats a nonzero B − A difference; a zero difference reads "No change". */
  readonly formatDelta: (delta: number) => string;
}

const signed = (format: (n: number) => string) => (d: number) =>
  (d > 0 ? "+" : "−") + format(Math.abs(d));
const signedHours = signed(formatHours);
const signedCount = signed(String);

function summarize(
  {
    rows,
    validation,
    accepted,
  }: {
    rows: readonly Assignment[];
    validation: ValidationResult;
    accepted: AcceptedFindings;
  },
  policy: SchedulingPolicy,
): readonly DraftSummaryMetric[] {
  const minutes = uncoveredMinutes(rows, blockingAssignments(validation));
  const complete = validation.complete && !validation.truncated;
  const summary = draftWorkload(rows, policy);
  // Time a person's overlapping shifts share is paid once, as in overtime.
  const paid = paidOnce(rows);
  const totalScheduledMinutes = rows.reduce(
    (sum, r) => sum + (isOpen(r) ? 0 : paid(r)),
    0,
  );
  // The same number as in the Issues panel: open shifts have their own figure.
  const { toCheck } = countFindings(
    validation,
    settledFindings(validation, accepted),
  );
  return [
    {
      label: "Scheduled hours",
      display: formatHours(totalScheduledMinutes),
      value: totalScheduledMinutes,
      formatDelta: signedHours,
    },
    {
      label: "Uncovered hours",
      display:
        minutes !== null
          ? formatHours(minutes) +
            (provisionalCoverage(validation) ? " provisional" : "")
          : "Unavailable",
      value: minutes,
      formatDelta: signedHours,
    },
    {
      label: "Open shifts",
      display: String(summary.openSlots),
      value: summary.openSlots,
      formatDelta: signedCount,
    },
    {
      label: "To fix",
      display: String(validation.error_count) + (complete ? "" : " (partial)"),
      value: complete ? validation.error_count : null,
      formatDelta: signedCount,
    },
    {
      label: "To check",
      display: String(toCheck) + (complete ? "" : " (partial)"),
      value: complete ? toCheck : null,
      formatDelta: signedCount,
    },
    {
      label: "Weekly overtime",
      display: formatHours(summary.totalOvertimeMinutes),
      value: summary.totalOvertimeMinutes,
      formatDelta: signedHours,
    },
  ];
}

// An added shift has no coverage slot to pair with another draft's.
function slotKey(a: Assignment) {
  return JSON.stringify([
    a.schedule_date,
    a.coverage_item_id ?? "added:" + a.id,
    a.coverage_slot_index_snapshot,
  ]);
}
function holidayChanged(a: Assignment, b: Assignment) {
  return (
    a.holiday_name_snapshot !== b.holiday_name_snapshot ||
    a.holiday_set_snapshot !== b.holiday_set_snapshot ||
    a.holiday_coverage_behavior_snapshot !==
      b.holiday_coverage_behavior_snapshot
  );
}

function holidayLabel(a: Assignment) {
  if (!a.holiday_name_snapshot) return "No holiday";
  const set = a.holiday_set_snapshot;
  const rotation =
    set && set !== "none" ? "Set " + set.toUpperCase() : "No set";
  return `${a.holiday_name_snapshot} · ${rotation} · ${a.holiday_coverage_behavior_snapshot === "custom" ? "Custom" : "Normal"} coverage`;
}

// Staff exports prefer the captured label and fall back to the shift name.
function printedShift(a: Assignment) {
  return a.shift_display_snapshot ?? a.shift_name_snapshot;
}

function printedEmployee(a: Assignment) {
  return a.staff_copy_label ?? a.employee_display_name_snapshot;
}

function changedRows(
  left: readonly Assignment[],
  right: readonly Assignment[],
) {
  const remaining = new Map(right.map((a) => [slotKey(a), a]));
  const result: {
    date: string;
    left?: Assignment;
    right?: Assignment | undefined;
  }[] = [];
  for (const a of left) {
    const key = slotKey(a);
    const b = remaining.get(key);
    remaining.delete(key);
    if (
      !b ||
      a.assigned_employee_id !== b.assigned_employee_id ||
      employeeLabel(a) !== employeeLabel(b) ||
      printedEmployee(a) !== printedEmployee(b) ||
      a.shift_position_id !== b.shift_position_id ||
      positionLabel(a) !== positionLabel(b) ||
      a.coverage_required_count_snapshot !==
        b.coverage_required_count_snapshot ||
      a.coverage_template_name_snapshot !== b.coverage_template_name_snapshot ||
      holidayChanged(a, b) ||
      a.shift_template_id !== b.shift_template_id ||
      a.shift_name_snapshot !== b.shift_name_snapshot ||
      printedShift(a) !== printedShift(b) ||
      a.coverage_item_display_snapshot !== b.coverage_item_display_snapshot ||
      a.shift_category_snapshot !== b.shift_category_snapshot ||
      a.shift_night_snapshot !== b.shift_night_snapshot ||
      a.shift_recovery_snapshot !== b.shift_recovery_snapshot ||
      a.assignment_source !== b.assignment_source ||
      a.actual_start_datetime !== b.actual_start_datetime ||
      a.actual_end_datetime !== b.actual_end_datetime ||
      a.shift_paid_minutes_snapshot !== b.shift_paid_minutes_snapshot ||
      a.notes !== b.notes ||
      a.locked !== b.locked
    )
      result.push({ date: a.schedule_date, left: a, right: b });
  }
  for (const b of remaining.values())
    result.push({ date: b.schedule_date, right: b });
  return result.sort((a, b) => a.date.localeCompare(b.date));
}

function shift(a: Assignment | undefined, other: Assignment | undefined) {
  if (!a) {
    return (
      <span className="diff-magnet is-missing">No slot in this draft</span>
    );
  }
  // Identical clocks can come from different templates. Manual assignments
  // also change how rest rules apply even when the person stays the same.
  const details: string[] = [];
  if (other) {
    const name = printedEmployee(a);
    if (
      name &&
      name !== printedEmployee(other) &&
      (a.assigned_employee_id === other.assigned_employee_id ||
        name !== employeeLabel(a))
    )
      details.push(`Staff copy shows “${name}”`);
    if (
      a.coverage_template_name_snapshot !==
      other.coverage_template_name_snapshot
    )
      details.push(`Coverage plan “${a.coverage_template_name_snapshot}”`);
    if (printedShift(a) !== printedShift(other)) details.push(printedShift(a));
    else if (a.shift_name_snapshot !== other.shift_name_snapshot)
      details.push(a.shift_name_snapshot);
    else if (a.shift_template_id !== other.shift_template_id)
      details.push(`Different shift · ${a.shift_name_snapshot}`);
    if (
      a.shift_position_id !== other.shift_position_id &&
      positionLabel(a) === positionLabel(other)
    )
      details.push(`Different position · ${a.position_name_snapshot}`);
    if (
      a.coverage_item_display_snapshot !== other.coverage_item_display_snapshot
    )
      details.push(a.coverage_item_display_snapshot ?? "No coverage label");
    if (a.shift_category_snapshot !== other.shift_category_snapshot)
      details.push(`Category ${a.shift_category_snapshot}`);
    if (a.shift_night_snapshot !== other.shift_night_snapshot)
      details.push(
        a.shift_night_snapshot ? "Counts as night" : "Doesn’t count as night",
      );
    if (a.shift_recovery_snapshot !== other.shift_recovery_snapshot)
      details.push(
        a.shift_recovery_snapshot
          ? "Recovery required"
          : "No recovery requirement",
      );
    if (a.assignment_source !== other.assignment_source)
      details.push(
        a.assignment_source === "manual"
          ? "Placed by hand"
          : "Placed by the app",
      );
    if (a.notes !== other.notes)
      details.push(
        !a.notes ? "No note" : other.notes ? "Different note" : "Has note",
      );
  }
  if (other ? holidayChanged(a, other) : a.holiday_name_snapshot)
    details.push(holidayLabel(a));
  const open = isOpen(a);
  return (
    <Link
      className={`diff-magnet${open ? " is-open" : ""}`}
      style={open ? undefined : magnetStyle(a.shift_color_snapshot)}
      to={
        "/?" +
        new URLSearchParams({ id: a.schedule_id, assignment: a.id }).toString()
      }
    >
      <span className="diff-magnet-head">
        <strong>{open ? "Open shift" : employeeLabel(a)}</strong>
        <span className="diff-magnet-pos">{positionWithSlot(a)}</span>
      </span>
      <span className="diff-magnet-meta">
        <span>
          {boardShiftClock(a)} · {formatHours(a.shift_paid_minutes_snapshot)}
        </span>
        {a.locked && <span className="tag">Locked</span>}
      </span>
      {details.length > 0 && (
        <span className="diff-magnet-notes">{details.join(" · ")}</span>
      )}
    </Link>
  );
}
function range(p: Schedule) {
  return p.start_date + "/" + p.end_date;
}

type DiffCategory = "all" | "reassigned" | "open" | "meta";

function diffCategory(
  left: Assignment | undefined,
  right: Assignment | undefined,
): Exclude<DiffCategory, "all"> {
  if (!left || !right || isOpen(left) !== isOpen(right)) return "open";
  if (left.assigned_employee_id !== right.assigned_employee_id)
    return "reassigned";
  return "meta";
}

function diffSearchText(
  left: Assignment | undefined,
  right: Assignment | undefined,
): string {
  const parts: string[] = [];
  for (const item of [left, right]) {
    if (!item) continue;
    parts.push(
      isOpen(item) ? "open shift" : employeeLabel(item),
      positionWithSlot(item),
      item.shift_name_snapshot,
      displayFriendlyDate(item.schedule_date),
    );
  }
  return textSearchKey(parts.join(" "));
}

const DIFF_PAGE_SIZE = 60;

function diffMetaReasons(a: Assignment, b: Assignment): string[] {
  const tags: string[] = [];
  if (a.locked !== b.locked)
    tags.push(b.locked ? "Locked in B" : "Unlocked in B");
  if (a.notes !== b.notes)
    tags.push(
      !b.notes ? "Note removed" : !a.notes ? "Note added" : "Note changed",
    );
  if (boardShiftClock(a) !== boardShiftClock(b))
    tags.push(`${boardShiftClock(a)} → ${boardShiftClock(b)}`);
  else if (a.shift_name_snapshot !== b.shift_name_snapshot)
    tags.push(`${a.shift_name_snapshot} → ${b.shift_name_snapshot}`);
  if (a.assignment_source !== b.assignment_source)
    tags.push(b.assignment_source === "manual" ? "Manual in B" : "Auto in B");
  if (holidayChanged(a, b)) tags.push("Holiday rule changed");
  if (a.coverage_template_name_snapshot !== b.coverage_template_name_snapshot)
    tags.push("Coverage plan changed");
  if (!tags.length) tags.push("Slot details changed");
  return tags;
}

interface PendingCherryPick {
  readonly direction: "b-to-a" | "a-to-b";
  readonly targetSchedule: Schedule;
  readonly targetRow: Assignment;
  readonly sourceRow: Assignment;
  readonly warnings: readonly EditorFinding[];
}

export function CompareDrafts({
  plans,
  openId,
  onChanged,
  onClose,
}: {
  plans: readonly Schedule[];
  openId?: string | undefined;
  onChanged: (id: string) => void;
  onClose: () => void;
}) {
  const settings = useCommandQuery("policy", getSettings);
  const policy = useMemo(
    () =>
      settings.currentData ? policyFromSettings(settings.currentData) : null,
    [settings.currentData],
  );
  const details = useMemo(() => planChoiceDetails(plans), [plans]);
  const drafts = plans.filter((p) => p.status === "draft" && !p.archived_at);
  const counts = new Map<string, number>();
  for (const p of drafts) counts.set(range(p), (counts.get(range(p)) ?? 0) + 1);
  const options = drafts.filter((p) => (counts.get(range(p)) ?? 0) > 1);
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [liveSchedules, setLiveSchedules] = useState<
    Readonly<Record<string, Schedule>>
  >({});
  const [category, setCategory] = useState<DiffCategory>("all");
  const [diffView, setDiffView] = useState<"split" | "unified">("split");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(DIFF_PAGE_SIZE);
  const [cherryBusyKey, setCherryBusyKey] = useState<string | null>(null);
  const [cherryMsg, setCherryMsg] = useState("");
  const [cherryError, setCherryError] = useState("");
  const [pendingCherry, setPendingCherry] = useState<PendingCherryPick | null>(
    null,
  );
  const rowsRef = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const baseA = options.find((p) => p.id === first) ?? options[0];
  const others = options.filter(
    (p) => baseA && range(baseA) === range(p) && p.id !== baseA.id,
  );
  const baseB = others.find((p) => p.id === second) ?? others[0];
  const a = baseA
    ? liveSchedules[baseA.id] &&
      liveSchedules[baseA.id]!.revision >= baseA.revision
      ? liveSchedules[baseA.id]
      : baseA
    : undefined;
  const b = baseB
    ? liveSchedules[baseB.id] &&
      liveSchedules[baseB.id]!.revision >= baseB.revision
      ? liveSchedules[baseB.id]
      : baseB
    : undefined;
  const left = useDraft(a, policy);
  const right = useDraft(b, policy);
  // PTO, eligibility and policy changes can affect both reports without
  // changing either draft's revision.
  useOtherScreenChanges(() => {
    settings.reload();
    left.reload();
    right.reload();
  });
  const summaryA = left.summary;
  const summaryB = right.summary;
  const changes = useMemo(() => {
    if (!left.data || !right.data) return null;
    const labels = staffLabels([], left.data.rows, right.data.rows);
    return changedRows(
      labels.assignments(left.data.rows, true),
      labels.assignments(right.data.rows, true),
    );
  }, [left.data, right.data]);

  const catCounts = useMemo(() => {
    const c = { all: 0, reassigned: 0, open: 0, meta: 0 };
    if (!changes) return c;
    c.all = changes.length;
    for (const row of changes) c[diffCategory(row.left, row.right)]++;
    return c;
  }, [changes]);

  const needle = textSearchKey(search);
  const searching = needle !== "";
  // Built once when a search starts. Rebuilding it for every key press would
  // slow typing on large drafts.
  const searchTexts = useMemo(
    () =>
      searching && changes
        ? changes.map((row) => diffSearchText(row.left, row.right))
        : null,
    [changes, searching],
  );
  const filteredChanges = useMemo(() => {
    if (!changes) return [];
    return changes.filter((row, i) => {
      if (category !== "all" && diffCategory(row.left, row.right) !== category)
        return false;
      if (searchTexts && !searchTexts[i]!.includes(needle)) return false;
      return true;
    });
  }, [changes, category, searchTexts, needle]);

  const groupedChanges = useMemo(() => {
    const groups: {
      date: string;
      rows: {
        date: string;
        left?: Assignment | undefined;
        right?: Assignment | undefined;
      }[];
    }[] = [];
    for (const row of filteredChanges.slice(0, limit)) {
      const last = groups.at(-1);
      if (last && last.date === row.date) last.rows.push(row);
      else groups.push({ date: row.date, rows: [row] });
    }
    return groups;
  }, [filteredChanges, limit]);

  function showMore(pointer: boolean) {
    setLimit(limit + DIFF_PAGE_SIZE);
    if (filteredChanges.length > limit + DIFF_PAGE_SIZE) return;
    // The button goes with the last page, so move on to the first new row.
    focusAfterRender(() => {
      rowsRef.current
        ?.querySelectorAll(".diff-pair-row")
        [limit]?.querySelector("a")
        ?.focus({ preventScroll: pointer });
      return null;
    });
  }

  const checking = settings.loading || left.loading || right.loading;
  useAnnouncement(checking ? "Checking both drafts…" : null);

  async function applyCherryPick(
    direction: "b-to-a" | "a-to-b",
    targetRow: Assignment,
    sourceRow: Assignment,
    acknowledgedWarningIds: readonly string[] | null = null,
  ) {
    const targetSchedule = direction === "b-to-a" ? a : b;
    if (!targetSchedule || cherryBusyKey !== null) return;
    const busyKey = `${direction}:${targetRow.id}`;
    setCherryBusyKey(busyKey);
    setCherryMsg("");
    setCherryError("");
    try {
      const action = isOpen(sourceRow)
        ? ({ kind: "open" } as const)
        : ({
            kind: "assign",
            employee_id: sourceRow.assigned_employee_id!,
          } as const);
      const res = await editAssignment({
        schedule_id: targetSchedule.id,
        assignment_id: targetRow.id,
        expected_assignment_revision: targetRow.revision,
        expected_schedule_revision: targetSchedule.revision,
        action,
        acknowledged_warning_ids: acknowledgedWarningIds,
      });
      if (res.status === "requires_confirmation") {
        setPendingCherry({
          direction,
          targetSchedule,
          targetRow,
          sourceRow,
          warnings: res.data.analysis.warnings,
        });
        return;
      }
      if (res.status === "success") {
        setPendingCherry(null);
        onChanged(res.data.schedule.id);
        setLiveSchedules((prev) => ({
          ...prev,
          [res.data.schedule.id]: res.data.schedule,
        }));
        const fromName = direction === "b-to-a" ? "Draft B" : "Draft A";
        const toName = direction === "b-to-a" ? "Draft A" : "Draft B";
        setCherryMsg(
          `Applied ${positionWithSlot(targetRow)} (${isOpen(sourceRow) ? "Open" : employeeLabel(sourceRow)}) from ${fromName} to ${toName}.`,
        );
      } else if ("error" in res) {
        setPendingCherry(null);
        setCherryError(`Could not apply change: ${res.error.message}`);
      }
    } catch (err) {
      setPendingCherry(null);
      setCherryError(`Could not apply change: ${errorText(err)}`);
    } finally {
      setCherryBusyKey(null);
    }
  }

  const choice = (
    value: Schedule,
    list: Schedule[],
    label: string,
    choose: (v: string) => void,
  ) => (
    <label>
      {label}
      <select value={value.id} onChange={(e) => choose(e.target.value)}>
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {planLabel(p)} ·{" "}
            {details.get(p.id) ??
              `Created ${formatLocalTimestamp(p.created_at)}`}
          </option>
        ))}
      </select>
    </label>
  );
  const openLink = (plan: Schedule, label: string) => (
    <Link
      className="btn btn-sm"
      to={scheduleHref(plan.id)}
      onClick={(event) => {
        const modified =
          event.ctrlKey || event.shiftKey || event.altKey || event.metaKey;
        // This draft is already behind the dialog, so the link changes nothing.
        // Another one replaces the page, unless unsaved edits keep it here.
        if (plan.id === openId && !modified) onClose();
      }}
    >
      {label}
    </Link>
  );
  return (
    <ReviewDialog title="Compare drafts" onClose={onClose}>
      {!a || !b ? (
        <div className="empty">
          <p>
            Two active drafts with the same start and end dates are needed.
            Generate another draft for the same dates to compare alternatives.
          </p>
        </div>
      ) : (
        <>
          <div className="diff-picker-row">
            {choice(a, options, "Draft A", setFirst)}
            <button
              type="button"
              className="btn btn-sm diff-swap-btn"
              title="Swap Draft A and Draft B"
              aria-label="Swap Draft A and Draft B"
              onClick={() => {
                setFirst(b.id);
                setSecond(a.id);
              }}
            >
              ⇄
            </button>
            {choice(b, others, "Draft B", setSecond)}
          </div>
          <p className="fine-print">
            Only drafts with matching dates appear. Opening a shift leaves the
            current schedule unchanged.
          </p>
          {settings.error && (
            <LoadError message={settings.error} onRetry={settings.reload} />
          )}
          {checking && <p className="status-line">Checking both drafts…</p>}
          {left.error && (
            <LoadError message={left.error} onRetry={left.reload} />
          )}
          {right.error && (
            <LoadError message={right.error} onRetry={right.reload} />
          )}
          {changes && summaryA && summaryB && (
            <>
              <div className="diff-draft-links">
                {openLink(a, "Open Draft A")}
                {openLink(b, "Open Draft B")}
              </div>
              <div
                className="diff-kpi-strip"
                role="region"
                aria-label="Draft comparison summary"
              >
                {summaryA.map((metricA, i) => {
                  const metricB = summaryB[i]!;
                  const delta =
                    metricA.value !== null && metricB.value !== null
                      ? metricB.value - metricA.value
                      : null;
                  const higherIsBetter = metricA.label === "Scheduled hours";
                  const tone =
                    delta === null || delta === 0
                      ? "is-same"
                      : higherIsBetter
                        ? delta > 0
                          ? "is-better"
                          : "is-worse"
                        : delta < 0
                          ? "is-better"
                          : "is-worse";
                  const filterForMetric: DiffCategory | null =
                    metricA.label === "Open shifts" ||
                    metricA.label === "Uncovered hours"
                      ? "open"
                      : metricA.label === "Scheduled hours" ||
                          metricA.label === "Weekly overtime"
                        ? "reassigned"
                        : null;
                  const body = (
                    <>
                      <span className="diff-kpi-label">{metricA.label}</span>
                      <div className="diff-kpi-values display">
                        <span title={`Draft A: ${metricA.display}`}>
                          {metricA.display}
                        </span>
                        <span className="diff-kpi-arrow" aria-hidden="true">
                          →
                        </span>
                        <strong title={`Draft B: ${metricB.display}`}>
                          {metricB.display}
                        </strong>
                      </div>
                      {delta !== null && (
                        <span className={`diff-kpi-delta ${tone}`}>
                          {delta === 0
                            ? "No change"
                            : `B ${metricA.formatDelta(delta)}`}
                        </span>
                      )}
                    </>
                  );
                  if (!filterForMetric) {
                    return (
                      <div
                        key={metricA.label}
                        className="diff-kpi-card is-static"
                      >
                        {body}
                      </div>
                    );
                  }
                  return (
                    <button
                      type="button"
                      key={metricA.label}
                      className={`diff-kpi-card${category === filterForMetric ? " is-active" : ""}`}
                      aria-pressed={category === filterForMetric}
                      onClick={() => {
                        setCategory((cur) =>
                          cur === filterForMetric ? "all" : filterForMetric,
                        );
                        setLimit(DIFF_PAGE_SIZE);
                      }}
                      title={`Click to filter differences by ${filterForMetric}`}
                    >
                      {body}
                    </button>
                  );
                })}
              </div>
              <p className="fine-print">
                Uncovered hours count simultaneous gaps across actual shift
                times, including shifts with something to fix and double
                bookings. Overtime uses paid minutes within these dates.
              </p>

              {changes.length === 0 ? (
                <div className="empty">
                  <p>
                    These two drafts have identical assignments and details.
                  </p>
                </div>
              ) : (
                <>
                  <div className="diff-filter-bar">
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Filter diff category"
                    >
                      {(
                        [
                          ["all", `All (${catCounts.all})`],
                          [
                            "reassigned",
                            `Reassigned (${catCounts.reassigned})`,
                          ],
                          ["open", `Open / added (${catCounts.open})`],
                          ["meta", `Details (${catCounts.meta})`],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          aria-pressed={category === val}
                          onClick={() => {
                            setCategory(val);
                            setLimit(DIFF_PAGE_SIZE);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="search"
                      className="diff-search-input"
                      aria-label="Filter changed slots by staff or position"
                      placeholder="Filter by staff, position, or date…"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setLimit(DIFF_PAGE_SIZE);
                      }}
                    />
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Diff layout"
                    >
                      <button
                        type="button"
                        aria-pressed={diffView === "split"}
                        onClick={() => setDiffView("split")}
                      >
                        Side-by-side
                      </button>
                      <button
                        type="button"
                        aria-pressed={diffView === "unified"}
                        onClick={() => setDiffView("unified")}
                      >
                        Visual diff
                      </button>
                    </div>
                  </div>
                  {cherryMsg && (
                    <p className="notice notice-info" role="status">
                      {cherryMsg}
                    </p>
                  )}
                  {cherryError && (
                    <p className="notice notice-error" role="alert">
                      {cherryError}
                    </p>
                  )}

                  {filteredChanges.length === 0 ? (
                    <div className="empty">
                      <p>No changed slots match this filter.</p>
                    </div>
                  ) : diffView === "unified" ? (
                    <div className="diff-unified-grid" ref={rowsRef}>
                      {groupedChanges.map((group) => (
                        <section key={group.date} className="diff-date-group">
                          <h4 className="diff-date-heading display">
                            {displayFriendlyDate(group.date)}
                          </h4>
                          <div className="diff-unified-cards">
                            {group.rows.map((r) => {
                              const badge = !r.left
                                ? "+"
                                : !r.right
                                  ? "−"
                                  : "~";
                              const toneCls = !r.left
                                ? "is-added"
                                : !r.right
                                  ? "is-removed"
                                  : "is-changed";
                              const slot = r.left ?? r.right!;
                              const personChanged =
                                Boolean(r.left && r.right) &&
                                r.left!.assigned_employee_id !==
                                  r.right!.assigned_employee_id;
                              const canPickToA =
                                personChanged && !r.left!.locked;
                              const canPickToB =
                                personChanged && !r.right!.locked;
                              const metaTags =
                                r.left && r.right && !personChanged
                                  ? diffMetaReasons(r.left, r.right)
                                  : [];
                              return (
                                <div
                                  key={
                                    r.left
                                      ? "u-a:" + r.left.id
                                      : "u-b:" + (r.right?.id ?? "")
                                  }
                                  className={`diff-unified-card ${toneCls}`}
                                >
                                  <span
                                    className="diff-unified-badge"
                                    aria-hidden="true"
                                  >
                                    {badge}
                                  </span>
                                  <div className="diff-unified-body">
                                    <Link
                                      className="diff-unified-link"
                                      to={
                                        "/?" +
                                        new URLSearchParams({
                                          id: slot.schedule_id,
                                          assignment: slot.id,
                                        }).toString()
                                      }
                                    >
                                      <strong>
                                        {positionWithSlot(slot)} ·{" "}
                                        {boardShiftClock(slot)}
                                      </strong>
                                    </Link>
                                    {r.left && r.right && !personChanged ? (
                                      <div className="diff-unified-move">
                                        <span>
                                          {isOpen(r.left)
                                            ? "Open"
                                            : employeeLabel(r.left)}
                                        </span>
                                        {metaTags.map((tag) => (
                                          <span key={tag} className="tag">
                                            {tag}
                                          </span>
                                        ))}
                                      </div>
                                    ) : (
                                      <div className="diff-unified-move">
                                        <span className="is-from">
                                          {r.left
                                            ? isOpen(r.left)
                                              ? "Open"
                                              : employeeLabel(r.left)
                                            : "No slot"}
                                        </span>
                                        <span aria-hidden="true">→</span>
                                        <span className="is-to">
                                          {r.right
                                            ? isOpen(r.right)
                                              ? "Open"
                                              : employeeLabel(r.right)
                                            : "No slot"}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                  {(canPickToA || canPickToB) && (
                                    <div className="diff-cherry-actions">
                                      {canPickToA && (
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          disabled={cherryBusyKey !== null}
                                          onClick={() =>
                                            void applyCherryPick(
                                              "b-to-a",
                                              r.left!,
                                              r.right!,
                                            )
                                          }
                                        >
                                          {cherryBusyKey ===
                                          `b-to-a:${r.left!.id}`
                                            ? "Applying…"
                                            : "B → A"}
                                        </button>
                                      )}
                                      {canPickToB && (
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-quiet"
                                          disabled={cherryBusyKey !== null}
                                          onClick={() =>
                                            void applyCherryPick(
                                              "a-to-b",
                                              r.right!,
                                              r.left!,
                                            )
                                          }
                                        >
                                          {cherryBusyKey ===
                                          `a-to-b:${r.right!.id}`
                                            ? "Applying…"
                                            : "A → B"}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <div className="diff-groups" ref={rowsRef}>
                      <div className="diff-col-heads" aria-hidden="true">
                        <span>Draft A</span>
                        <span>Draft B</span>
                      </div>
                      {groupedChanges.map((group) => (
                        <section key={group.date} className="diff-date-group">
                          <h4 className="diff-date-heading display">
                            {displayFriendlyDate(group.date)}
                          </h4>
                          <div className="diff-date-rows">
                            {group.rows.map((r) => {
                              const personChanged =
                                Boolean(r.left && r.right) &&
                                r.left!.assigned_employee_id !==
                                  r.right!.assigned_employee_id;
                              const canPickToA =
                                personChanged && !r.left!.locked;
                              const canPickToB =
                                personChanged && !r.right!.locked;
                              return (
                                <div
                                  key={
                                    r.left
                                      ? "a:" + r.left.id
                                      : "b:" + (r.right?.id ?? "")
                                  }
                                  className="diff-pair-row"
                                >
                                  <div className="diff-pair-side">
                                    <span className="diff-mobile-badge">
                                      Draft A
                                    </span>
                                    {shift(r.left, r.right)}
                                    {canPickToB && (
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-quiet diff-cherry-btn"
                                        disabled={cherryBusyKey !== null}
                                        onClick={() =>
                                          void applyCherryPick(
                                            "a-to-b",
                                            r.right!,
                                            r.left!,
                                          )
                                        }
                                      >
                                        {cherryBusyKey ===
                                        `a-to-b:${r.right!.id}`
                                          ? "Applying…"
                                          : "Apply A → B"}
                                      </button>
                                    )}
                                  </div>
                                  <div className="diff-pair-side">
                                    <span className="diff-mobile-badge">
                                      Draft B
                                    </span>
                                    {shift(r.right, r.left)}
                                    {canPickToA && (
                                      <button
                                        type="button"
                                        className="btn btn-sm diff-cherry-btn"
                                        disabled={cherryBusyKey !== null}
                                        onClick={() =>
                                          void applyCherryPick(
                                            "b-to-a",
                                            r.left!,
                                            r.right!,
                                          )
                                        }
                                      >
                                        {cherryBusyKey ===
                                        `b-to-a:${r.left!.id}`
                                          ? "Applying…"
                                          : "Apply B → A"}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </section>
                      ))}
                    </div>
                  )}
                  {filteredChanges.length > limit && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      // A click made with the keyboard has a count of 0.
                      onClick={(event) => showMore(event.detail > 0)}
                    >
                      Show more changes ({limit} of {filteredChanges.length}{" "}
                      shown)
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {pendingCherry && (
        <Confirmation
          title={`Apply change to ${pendingCherry.direction === "b-to-a" ? "Draft A" : "Draft B"} with warnings?`}
          confirmLabel="Apply anyway"
          busy={cherryBusyKey !== null}
          onConfirm={() =>
            void applyCherryPick(
              pendingCherry.direction,
              pendingCherry.targetRow,
              pendingCherry.sourceRow,
              pendingCherry.warnings.map((w) => w.warning_id),
            )
          }
          onCancel={() => setPendingCherry(null)}
        >
          <p>
            Applying{" "}
            <strong>
              {positionWithSlot(pendingCherry.targetRow)} (
              {isOpen(pendingCherry.sourceRow)
                ? "Open"
                : employeeLabel(pendingCherry.sourceRow)}
              )
            </strong>{" "}
            triggers{" "}
            {pendingCherry.warnings.length === 1
              ? "this warning"
              : "these warnings"}
            :
          </p>
          <ul>
            {pendingCherry.warnings.map((w) => (
              <li key={w.warning_id}>{editorFindingLabel(w.code)}</li>
            ))}
          </ul>
        </Confirmation>
      )}
    </ReviewDialog>
  );
}
