import { emitAppEvent } from "../lib/appEvents";
import { tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useWindowDraft } from "../hooks/useWindowDraft";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router";
import { Finalization } from "../Finalization";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useInspectorLayout } from "./useInspectorLayout";
import { MenuChevron } from "../Popover";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { ScheduleBoard, type ReassignmentPreview } from "../ScheduleBoard";
import {
  ScheduleOutputActions,
  type OutputDialogKind,
} from "../ScheduleOutput";
import { indexAssignments } from "../lib/board";
import { trapDialogFocus } from "../lib/dialogFocus";
import { listEmployees, type Employee } from "../lib/employees";
import type { GenerationWarning } from "../lib/generation";
import { getSettings, readCommandResult, type CommandResult } from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import { displayLocalDateTime } from "../lib/localDateTime";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";
import {
  getHistory,
  type EditorAction,
  type EditorOutcome,
  type HistoryState,
} from "../lib/scheduleEditor";
import { useAssignmentEdits, type EditCommand } from "./useAssignmentEdits";
import { useWorkspaceOperation, type IsCurrent } from "./useWorkspaceOperation";
import {
  archiveSchedule,
  canDeleteSchedule,
  deleteSchedule,
  listAssignments,
  reopenSchedule,
  updateSchedule,
  type Assignment,
  type CurrentSchedule,
  type Schedule,
  type ScheduleDeletion,
} from "../lib/schedules";
import {
  policyFromSettings,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { AssignmentSheet, Findings, Minimum } from "./AssignmentSheet";
import { IssuesPanel, type IssueView } from "./IssuesPanel";
import { PlanDetailsDialog } from "./PlanDetailsDialog";
import { PlanMenu } from "./PlanMenu";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import { useCurrentSelection } from "./useCurrentSelection";
import {
  affectedAssignments,
  provisionalCoverage,
  indexAssignmentIssues,
} from "../lib/validation";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { useIssues } from "./useIssues";

const initialIssueView: IssueView = {
  tab: "findings",
  filterKind: "all",
  code: "",
  employee: "",
  page: 0,
};

type Lifecycle =
  | { kind: "archive" | "reopen" | "details"; schedule: Schedule }
  | { kind: "delete"; schedule: Schedule; preview: ScheduleDeletion };

// Keep note keystrokes and unrelated inspector updates off the board.
// Event handlers still use the latest committed selection and revisions.
const Board = memo(ScheduleBoard);
function useBoardAction<Args extends unknown[]>(
  action: (...args: Args) => void,
) {
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  });
  return useCallback((...args: Args) => current.current(...args), []);
}

const CallOff = lazy(() =>
  import("./CallOff").then((m) => ({ default: m.CallOff })),
);
const RosterChanges = lazy(() =>
  import("./RosterChanges").then((m) => ({ default: m.RosterChanges })),
);

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/**
 * One open plan: unified Schedule Command Header, full-bleed staffing board,
 * and non-blocking Docked Right Inspector (Shift | Issues) on desktop with
 * responsive slide-over drawer fallback on narrower screens.
 */
export function PlanWorkspace({
  scheduleId,
  initial,
  initialOpenShifts,
  kind,
  current,
  schedules,
  generationWarnings,
  onPlansChanged,
  onDraftNotesChange,
  onDeleted,
  onGenerate,
  onSwitch,
}: {
  scheduleId: string;
  /** The plan as listed, shown until its details load. */
  initial: Schedule | null;
  initialOpenShifts: number | null;
  /** Why this plan is open without an explicit choice, if it is. */
  kind: "current" | "most_recent" | null;
  current: CurrentSchedule | null;
  /** Draft and final plans, for switching. */
  schedules: readonly Schedule[];
  /** Warnings retained from the most recent generation run for this plan. */
  generationWarnings?: readonly GenerationWarning[] | undefined;
  onPlansChanged: () => void;
  onDraftNotesChange: (scheduleId: string | null) => void;
  /** The plan no longer exists; the workspace moves on to another. */
  onDeleted: (schedule: Schedule) => void;
  onGenerate: () => void;
  onSwitch: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [callOff, setCallOff] = useState<string | null>(() =>
    params.get("open") === "calloff" ? (params.get("assignment") ?? "") : null,
  );
  const [linkedAssignmentId] = useState(() => params.get("assignment"));
  const linked = useRef(linkedAssignmentId);
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{
    refresh: number;
    schedule: Schedule;
    rows: readonly Assignment[];
    history: HistoryState;
    employees: readonly Employee[];
    policy: SchedulingPolicy;
  } | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [hoverId, setHoverId] = useState("");
  const [choice, setChoice] = useState<{
    id: string;
    suggested: boolean;
  } | null>(null);
  function clearCandidate() {
    setChoice(null);
    setHoverId("");
  }
  // This workspace is keyed by schedule. Stepping away from a shift should
  // preserve its draft without writing it to the schedule.
  const [noteDrafts, setNoteDrafts] = useState(() => new Map<string, string>());
  const hasDraftNotes = noteDrafts.size > 0;
  useEffect(() => {
    onDraftNotesChange(hasDraftNotes ? scheduleId : null);
    return () => onDraftNotesChange(null);
  }, [hasDraftNotes, scheduleId, onDraftNotesChange]);
  function updateDraft(id: string, text?: string) {
    // The dashboard can refresh or change its default while a note is open.
    // Keep this keyed workspace mounted even if that refresh fails.
    if (text !== undefined && !hasDraftNotes) pinSchedule();
    setNoteDrafts((previous) => {
      const next = new Map(previous);
      if (text === undefined) next.delete(id);
      else next.set(id, text);
      return next;
    });
  }
  // Undo, redo or a reload can restore exactly what the manager typed.
  // Retire only drafts that now match the saved text.
  function reconcileNotes(rows: readonly Pick<Assignment, "id" | "notes">[]) {
    setNoteDrafts((previous) => {
      if (!previous.size) return previous;
      let next = previous;
      for (const { id, notes } of rows) {
        if (previous.get(id) !== (notes ?? "")) continue;
        if (next === previous) next = new Map(previous);
        next.delete(id);
      }
      return next;
    });
  }
  const [loading, setLoading] = useState(true);
  const { busy, run: runOperation } = useWorkspaceOperation(
    scheduleId,
    selectedId,
  );
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);

  // Inspector mode: null (closed), "shift" (assignment editor), or "issues".
  const [inspectorMode, setInspectorMode] = useState<"shift" | "issues" | null>(
    () => (linkedAssignmentId && callOff === null ? "shift" : null),
  );
  const [sheetFor, setSheetFor] = useState<string | null>(linkedAssignmentId);
  const [stepContext, setStepContext] = useState<"open" | "issue" | "shift">(
    "shift",
  );
  const [issueView, setIssueView] = useState(initialIssueView);
  const [issuesFocus, setIssuesFocus] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState<"final" | "published" | null>(
    null,
  );
  const [output, setOutput] = useState<OutputDialogKind | null>(null);
  const [titleFocus, setTitleFocus] = useState(0);

  // `?open=issues` opens Issues each time it appears in the address.
  const issuesRequested = params.get("open") === "issues";
  const [seenIssuesRequest, setSeenIssuesRequest] = useState(false);
  if (issuesRequested !== seenIssuesRequest) {
    setSeenIssuesRequest(issuesRequested);
    if (issuesRequested) {
      setSheetFor(null);
      setReturnTo(null);
      setIssuesFocus(null);
      setIssueView(initialIssueView);
      setInspectorMode("issues");
    }
  }

  const title = useRef<HTMLHeadingElement>(null);
  const { pending, cancelPending, editFor, performSwap, replay, confirm } =
    useAssignmentEdits({
      schedule: loaded?.schedule,
      runOperation,
      setFeedback,
      onSaved: applyEdit,
      onAdvance: advanceAfterSave,
      onOutdated: () => setRefresh((value) => value + 1),
    });

  useOtherScreenChanges(() => {
    setRefresh((value) => value + 1);
  });

  useEffect(() => {
    let canceled = false;
    // History and schedule share one database snapshot. Read the potentially
    // large assignment list outside the write coordinator at that revision.
    async function loadEditor() {
      const { schedule, ...history } = readCommandResult(
        await getHistory(scheduleId),
      );
      if (canceled) return null;
      const rows = readCommandResult(
        await listAssignments(scheduleId, undefined, schedule.revision),
      );
      return { schedule, history, rows };
    }
    async function load() {
      setLoading(true);
      clearCandidate();
      cancelPending();
      // A late save on another screen can refresh the board mid-edit.
      // Keep the draft and its original revision for the normal stale check.
      setLifecycle((current) => (current?.kind === "details" ? current : null));
      try {
        const [editor, employeesRes, settings] = await Promise.all([
          loadEditor(),
          listEmployees("active", null, ""),
          getSettings(),
        ]);
        if (canceled || !editor) return;
        const employees = readCommandResult(employeesRes);
        const policy = policyFromSettings(readCommandResult(settings));
        const { rows: assignments } = editor;
        const linkedId = linked.current;
        linked.current = null;
        reconcileNotes(assignments);
        setLoaded({ refresh, ...editor, employees, policy });
        setSelectedId((id) =>
          linkedId && assignments.some((r) => r.id === linkedId)
            ? linkedId
            : id && assignments.some((r) => r.id === id)
              ? id
              : "",
        );
        setError("");
      } catch (e) {
        if (!canceled) {
          setLoaded(null);
          setError(errorText(e));
        }
      } finally {
        if (!canceled) setLoading(false);
      }
    }
    void load();
    return () => {
      canceled = true;
    };
  }, [scheduleId, refresh, cancelPending]);

  const rows = loaded?.rows;
  const employees = loaded?.employees;
  const roster = useMemo(
    () => (rows && employees ? indexAssignments(rows, employees) : null),
    [rows, employees],
  );
  const detail = useMemo(
    () =>
      loaded?.schedule.id === scheduleId && roster
        ? { ...loaded, roster }
        : null,
    [loaded, roster, scheduleId],
  );
  const rowIndex = detail?.roster.indexOf(selectedId) ?? -1;
  const row = detail?.roster.rows[rowIndex];

  useWindowDraft(
    hasDraftNotes,
    "shift notes for " + (detail?.schedule.name ?? "this schedule"),
  );
  const shiftOpen =
    inspectorMode === "shift" && sheetFor !== null && row?.id === sheetFor;
  const candidateRefresh = detail?.refresh === refresh ? refresh : null;
  const {
    data: candidates,
    loading: candidateLoading,
    error: candidateError,
  } = useAssignmentCandidates(
    detail?.schedule,
    shiftOpen ? row : null,
    candidateRefresh,
  );
  const candidateRead = useMemo(() => {
    if (!candidates || !detail) return null;
    return {
      ...candidates,
      candidates: candidates.candidates.map((c) => ({
        ...c,
        display_name: detail.roster.label(c.employee_id, c.display_name),
      })),
    };
  }, [candidates, detail]);
  const savedNotes = row?.notes ?? "";
  const notes =
    row && detail?.schedule.status === "draft" && !detail.schedule.archived_at
      ? (noteDrafts.get(row.id) ?? savedNotes)
      : savedNotes;

  const issues = useIssues(
    scheduleId,
    detail?.refresh === refresh,
    detail?.roster.rows.length ?? 0,
  );

  const issueDetails = useMemo(
    () => indexAssignmentIssues(issues.result),
    [issues.result],
  );

  const openShifts = detail?.roster.openRows.length ?? initialOpenShifts;

  // Broadcast live open-shift & error counts so the sidebar Schedule link can show a subtle badge.
  useEffect(() => {
    emitAppEvent("schedule-badge", {
      openShifts: openShifts ?? 0,
      errors: issues.result?.error_count ?? 0,
    });
  }, [openShifts, issues.result?.error_count]);

  // A different plan can become current while this board is closed.
  useEffect(
    () => () => {
      emitAppEvent("schedule-badge", { openShifts: 0, errors: 0 });
    },
    [],
  );

  function pinSchedule() {
    if (!params.has("id")) setParams({ id: scheduleId }, { replace: true });
  }

  function planChanged() {
    pinSchedule();
    onPlansChanged();
  }

  const selection = useCurrentSelection(
    current?.setting_revision ?? null,
    (result, changed) => {
      setFeedback(result);
      if (changed) planChanged();
    },
  );

  function reload() {
    cancelPending();
    setFeedback(null);
    issues.reset();
    setRefresh((v) => v + 1);
  }

  // Keep a filtered pool only while the selection belongs to it. The
  // unfiltered board already has the selected row index.
  const effectiveStepNoun =
    stepContext === "open" && row?.open_shift
      ? "open"
      : stepContext === "issue" && row && issueDetails.has(row.id)
        ? "issue"
        : "shift";
  const stepPool = useMemo(() => {
    if (!detail) return [];
    if (effectiveStepNoun === "open") return detail.roster.openRows;
    if (effectiveStepNoun === "issue")
      return detail.roster.rows.filter((r) => issueDetails.has(r.id));
    return detail.roster.rows;
  }, [detail, effectiveStepNoun, issueDetails]);
  const stepIdx = useMemo(
    () =>
      stepPool === detail?.roster.rows
        ? rowIndex
        : stepPool.findIndex((r) => r.id === selectedId),
    [stepPool, detail, rowIndex, selectedId],
  );

  const canStep = stepPool.length > 1 && stepIdx >= 0;
  function stepShift(delta: number) {
    if (!canStep) return;
    const nextIdx = (stepIdx + delta + stepPool.length) % stepPool.length;
    const target = stepPool[nextIdx];
    if (target) selectStep(target);
  }
  function selectStep(target: Assignment) {
    clearCandidate();
    setSelectedId(target.id);
    setSheetFor(target.id);
    setInspectorMode("shift");
  }
  function applyEdit(command: EditCommand, data: EditorOutcome) {
    if (command.kind === "edit" && command.request.action.kind === "note")
      updateDraft(data.assignment.id);
    else if (command.kind === "replay") {
      const { assignment, secondary_assignment } = data;
      reconcileNotes(
        secondary_assignment
          ? [assignment, secondary_assignment]
          : [assignment],
      );
    }
    clearCandidate();
    setSelectedId(data.assignment.id);
    if (inspectorMode === "shift") setSheetFor(data.assignment.id);
    // The transaction returns every changed slot, the schedule and its
    // history. Slot dates and ordering are immutable. Keep the weekday
    // label added by listAssignments and leave concurrent reloads intact.
    setLoaded((current) => {
      if (
        !current ||
        current.schedule.revision !== command.request.expected_schedule_revision
      )
        return current;
      const { schedule, history, assignment, secondary_assignment } = data;
      const rows = current.rows.map((item) => {
        const saved =
          item.id === assignment.id
            ? assignment
            : item.id === secondary_assignment?.id
              ? secondary_assignment
              : null;
        return saved
          ? { ...saved, operational_day_label: item.operational_day_label }
          : item;
      });
      return { ...current, schedule, history, rows };
    });
  }

  async function advanceAfterSave(isCurrent: IsCurrent) {
    // A saved edit can resolve other findings, too. Only step to a remaining issue.
    if (effectiveStepNoun === "issue") {
      const updated = await issues.run();
      if (updated && detail && rowIndex >= 0 && isCurrent()) {
        const remaining = new Set(
          updated.findings.flatMap(affectedAssignments),
        );
        // Newly flagged shifts aren't in the old filtered pool. Edits
        // preserve the order and IDs of the full schedule.
        const rows = detail.roster.rows;
        for (let offset = 1; offset < rows.length; offset++) {
          const next = rows[(rowIndex + offset) % rows.length];
          if (next && remaining.has(next.id)) {
            selectStep(next);
            break;
          }
        }
      }
    } else stepShift(1);
  }

  function edit(action: EditorAction) {
    if (!row) return;
    editFor(row, action);
  }

  async function reopen() {
    if (lifecycle?.kind !== "reopen") return;
    const captured = lifecycle.schedule;
    await runOperation(async (isCurrent) => {
      try {
        const result = await reopenSchedule(captured.id, captured.revision);
        if (!isCurrent()) return;
        readCommandResult(result);
        setLifecycle(null);
        setRefresh((v) => v + 1);
        planChanged();
        setFeedback({
          message:
            result.status === "no_change"
              ? "This schedule is already a draft."
              : [
                  "Reopened as draft. Undo and redo start empty.",
                  result.status === "success"
                    ? (result.warnings
                        ?.map((warning) => warning.message)
                        .join(" ") ?? "")
                    : "",
                ]
                  .filter(Boolean)
                  .join(" "),
          stale: false,
          failed: false,
        });
      } catch (e) {
        if (isCurrent()) {
          setLifecycle(null);
          setFeedback({ message: errorText(e), stale: true, failed: true });
        }
      }
    });
  }

  async function mutatePlan<T>(
    run: () => Promise<CommandResult<T>>,
    message: string,
    focusTitle: boolean,
  ) {
    await runOperation(async (isCurrent) => {
      setFeedback(null);
      try {
        const result = await run();
        if (!isCurrent()) return;
        mutationFeedback(
          result,
          () => {
            if (lifecycle?.kind === "archive") setNoteDrafts(new Map());
            setLifecycle(null);
            setRefresh((v) => v + 1);
            planChanged();
            if (focusTitle) setTitleFocus((v) => v + 1);
          },
          setFeedback,
          message,
        );
        if (lifecycle?.kind !== "details") setLifecycle(null);
      } catch (e) {
        if (isCurrent()) {
          if (lifecycle?.kind !== "details") setLifecycle(null);
          setFeedback({ message: errorText(e), stale: false, failed: true });
        }
      }
    });
  }

  async function previewDelete(target: Schedule) {
    await runOperation(async (isCurrent) => {
      setFeedback(null);
      try {
        const result = await deleteSchedule(target.id, target.revision, false);
        if (!isCurrent()) return;
        if (result.status === "requires_confirmation")
          setLifecycle({
            kind: "delete",
            schedule: target,
            preview: result.data,
          });
        else
          setFeedback(
            "error" in result
              ? {
                  message: result.error.message,
                  stale: result.status === "stale_revision",
                  failed: true,
                }
              : {
                  message: "Reload this schedule before deleting it.",
                  stale: true,
                  failed: true,
                },
          );
      } catch (e) {
        if (isCurrent())
          setFeedback({ message: errorText(e), stale: false, failed: true });
      }
    });
  }

  async function confirmDelete() {
    if (lifecycle?.kind !== "delete") return;
    const target = lifecycle.schedule;
    await runOperation(async (isCurrent) => {
      try {
        const result = await deleteSchedule(target.id, target.revision, true);
        if (!isCurrent()) return;
        readCommandResult(result);
        setLifecycle(null);
        onDeleted(target);
      } catch (e) {
        if (isCurrent()) {
          setLifecycle(null);
          setFeedback({ message: errorText(e), stale: true, failed: true });
        }
      }
    });
  }

  const disabled =
    busy ||
    (detail !== null && detail.refresh !== refresh) ||
    loading ||
    pending !== null ||
    lifecycle !== null;
  const readOnly =
    !detail ||
    detail.schedule.status !== "draft" ||
    detail.schedule.archived_at !== null;
  const candidate = candidateRead?.candidates.find(
    (e) =>
      e.employee_id === choice?.id &&
      (!choice.suggested || e.status !== "blocked"),
  );
  const candidateId = candidate?.employee_id ?? "";
  const proposed = hoverId
    ? candidateRead?.candidates.find((e) => e.employee_id === hoverId)
    : candidate;
  const reassignmentPreview = useMemo<ReassignmentPreview | null>(() => {
    if (
      !shiftOpen ||
      !row ||
      !proposed ||
      proposed.status === "blocked" ||
      proposed.employee_id === row.assigned_employee_id
    )
      return null;
    return {
      assignment: row,
      sourceEmployeeId: row.open_shift ? null : row.assigned_employee_id,
      targetEmployeeId: proposed.employee_id,
      targetDisplayName: proposed.display_name,
      targetWeeklyMinutesBefore: Math.max(
        0,
        proposed.weekly_paid_minutes - row.shift_paid_minutes_snapshot,
      ),
      targetWeeklyMinutesAfter: proposed.weekly_paid_minutes,
      targetStatus: proposed.status,
    };
  }, [shiftOpen, row, proposed]);
  // A link can request Issues before the roster has loaded. Wait for its
  // actual size before showing the manual-check prompt or opening a modal.
  const issuesOpen = inspectorMode === "issues" && detail !== null;

  const { isDocked, dockedOpen, sheet, inspector, issuesDialog, issuesButton } =
    useInspectorLayout({
      shiftOpen,
      issuesOpen,
      issuesFocus,
      candidateId,
      returnTo,
      canDismiss: !busy && (!shiftOpen || notes === savedNotes),
      onDismiss: () => {
        // Dismiss the entire dock, even if the shift was opened from Issues.
        clearCandidate();
        setReturnTo(null);
        setSheetFor(null);
        setInspectorMode(null);
      },
    });

  useEffect(() => {
    if (titleFocus > 0) title.current?.focus();
  }, [titleFocus]);

  const plan = detail?.schedule ?? initial;
  const planDetails = useMemo(() => planChoiceDetails(schedules), [schedules]);
  const planDetail = planDetails.get(scheduleId);
  const final =
    plan !== null && plan.status === "final" && plan.archived_at === null;
  const isCurrent =
    current?.kind === "current" && current.schedule.id === scheduleId;

  function undo() {
    if (disabled || readOnly || !detail?.history.undo) return;
    replay(detail.history.undo);
  }
  function redo() {
    if (disabled || readOnly || !detail?.history.redo) return;
    replay(detail.history.redo);
  }

  function selectInspectorTab(mode: "shift" | "issues") {
    if (mode === "shift") {
      if (!row) return;
      setSheetFor(row.id);
    } else {
      clearCandidate();
      if (returnTo) {
        setIssuesFocus(returnTo);
        setReturnTo(null);
      }
      if (issues.status === "idle") issues.run();
    }
    setInspectorMode(mode);
  }
  const onInspectorKey = useTablistKeys(
    ["shift", "issues"] as const,
    inspectorMode ?? "issues",
    selectInspectorTab,
  );

  const changeIssueView = useCallback((view: IssueView) => {
    setIssueView(view);
    setIssuesFocus(null);
  }, []);

  function showIssues() {
    clearCandidate();
    setReturnTo(null);
    setIssuesFocus(null);
    setIssueView(initialIssueView);
    setInspectorMode((prev) =>
      prev === "issues" && isDocked ? null : "issues",
    );
    if (issues.status === "idle" && !(isDocked && issuesOpen)) issues.run();
  }

  function openShift(
    item: Assignment,
    fromIssuesKey: string | null = null,
    employeeId?: string,
  ) {
    setHoverId("");
    setChoice(employeeId ? { id: employeeId, suggested: true } : null);
    setReturnTo(fromIssuesKey);
    setStepContext(
      fromIssuesKey
        ? "issue"
        : item.open_shift
          ? "open"
          : issueDetails.has(item.id)
            ? "issue"
            : "shift",
    );
    // An explicit jump can wrap to the same shift after manual paging.
    setFocusRequest((request) => request + 1);
    setSelectedId(item.id);
    setSheetFor(item.id);
    setInspectorMode("shift");
  }

  function openFromIssues(
    focusKey: string,
    assignmentId: string,
    employeeId?: string,
  ) {
    const target = detail?.roster.get(assignmentId);
    if (!target) return;
    openShift(target, focusKey, employeeId);
    // Keep Next and Assign & next in the open-shifts queue when the
    // manager explicitly filtered out other kinds of findings.
    if (
      target.open_shift &&
      issueView.tab === "findings" &&
      (issueView.filterKind === "open_shift" || issueView.code === "open_shift")
    )
      setStepContext("open");
  }

  function jumpToIssue(kind: "error" | "warning" | "any" | "open") {
    if (!detail) return;
    const matches = (item: Assignment) =>
      kind === "any"
        ? issueDetails.has(item.id) || item.open_shift
        : kind === "open"
          ? item.open_shift
          : issueDetails.get(item.id)?.severity === kind;
    // Continue past the selected shift even after its finding was resolved.
    const start = rowIndex + 1;
    const { rows } = detail.roster;
    for (let i = 0; i < rows.length; i++) {
      const target = rows[(start + i) % rows.length];
      if (!target || !matches(target)) continue;
      openShift(target);
      if (kind !== "any") setStepContext(kind === "open" ? "open" : "issue");
      return;
    }
    showIssues();
  }
  function assignNext() {
    if (row && candidate?.status === "eligible" && canStep)
      editFor(
        row,
        { kind: "assign", employee_id: candidate.employee_id },
        true,
      );
  }

  function closeInspector() {
    clearCandidate();
    if (returnTo) {
      setIssuesFocus(returnTo);
      setReturnTo(null);
      setInspectorMode("issues");
      return;
    }
    setSheetFor(null);
    setInspectorMode(null);
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      isDocked &&
      inspectorMode &&
      !event.defaultPrevented &&
      !document.querySelector("dialog[open],:popover-open") &&
      !busy
    ) {
      event.preventDefault();
      closeInspector();
      return;
    }
    if (
      event.altKey ||
      event.metaKey ||
      !event.ctrlKey ||
      event.defaultPrevented ||
      event.repeat ||
      document.querySelector("dialog[open]")
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "p" && !event.shiftKey) {
      event.preventDefault();
      if (plan && !disabled) setOutput("print");
      return;
    }
    // Keep undo and redo local to the field being edited.
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest("input, textarea, select") !== null)
    )
      return;
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if (key === "y" || (key === "z" && event.shiftKey)) {
      event.preventDefault();
      redo();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const result = issues.result;
  const issueCount = (result?.error_count ?? 0) + (result?.warning_count ?? 0);
  const openCount = openShifts ?? 0;
  const issuesLabel =
    issues.status === "checking"
      ? "Review issues · Checking"
      : issues.status === "failed"
        ? "Review issues · Check failed"
        : issues.status === "idle"
          ? "Review issues · Not checked"
          : !result?.complete || result.truncated
            ? `Review issues · Incomplete check · ${plural(issueCount, "finding", "findings")} returned · ${plural(openCount, "open shift", "open shifts")} on the schedule`
            : `Review issues · ${plural(issueCount, "finding", "findings")} across the schedule · ${plural(openCount, "open shift", "open shifts")} · ${plural(Math.max(0, result.warning_count - openCount), "rule warning", "rule warnings")} · ${plural(result.error_count, "blocking error", "blocking errors")}`;

  function commandBar(finalizeButton: ReactNode) {
    if (!plan) return null;
    const undoTitle = detail?.history.undo?.summary
      ? `Undo: ${detail.history.undo.summary} (Ctrl+Z)`
      : "Undo (Ctrl+Z)";
    const redoTitle = detail?.history.redo?.summary
      ? `Redo: ${detail.history.redo.summary} (Ctrl+Y)`
      : "Redo (Ctrl+Y)";
    return (
      <header className="ws-command-header">
        <div className="ws-cmd-left">
          <div className="ws-title-row">
            <h1
              id="page-title"
              ref={title}
              tabIndex={-1}
              className="visually-hidden"
            >
              {plan.name}
              {planDetail && " · " + planDetail}
            </h1>
            <PlanPicker
              schedules={schedules}
              details={planDetails}
              openId={scheduleId}
              currentId={
                current?.kind === "current" ? current.schedule.id : null
              }
              onSwitch={onSwitch}
              onGenerate={onGenerate}
              triggerClassName="btn ws-title-picker"
              triggerLabel={
                <>
                  <span className="ws-title-picker-text">{plan.name}</span>
                  <MenuChevron />
                </>
              }
            />
            <span className="ws-kind">
              {kind === "current" && (
                <span className="tag tag-current">Current</span>
              )}
              {kind === "most_recent" && (
                <span className="tag">Most recent</span>
              )}
              <PlanTags schedule={plan} current={false} />
            </span>
            <span className="ws-date-inline display">
              {displayLocalDate(plan.start_date)} –{" "}
              {displayLocalDate(plan.end_date)}
            </span>
            {planDetail && <span className="fine-print">{planDetail}</span>}
            {final && (
              <span className="ws-readonly-hint">Read-only (Final)</span>
            )}
            {detail?.schedule.archived_at && (
              <span className="ws-readonly-hint">Read-only (Archived)</span>
            )}
          </div>
        </div>

        <div
          className="ws-cmd-actions"
          role="group"
          aria-label="Schedule actions"
        >
          {detail && !readOnly && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={disabled || !detail.history.undo}
                aria-label={undoTitle}
                aria-keyshortcuts="Control+Z"
                title={undoTitle}
                onClick={undo}
              >
                <span aria-hidden="true">↶</span>
                <span>Undo</span>
                {detail.history.undo_count > 0 && (
                  <span className="ws-count">{detail.history.undo_count}</span>
                )}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={disabled || !detail.history.redo}
                aria-label={redoTitle}
                aria-keyshortcuts="Control+Y Control+Shift+Z"
                title={redoTitle}
                onClick={redo}
              >
                <span aria-hidden="true">↷</span>
                <span>Redo</span>
                {detail.history.redo_count > 0 && (
                  <span className="ws-count">{detail.history.redo_count}</span>
                )}
              </button>
              <span className="ws-cmd-sep" aria-hidden="true" />
            </>
          )}
          <button
            ref={issuesButton}
            type="button"
            className="btn btn-sm ws-issues"
            disabled={!detail || loading}
            aria-pressed={isDocked ? issuesOpen : undefined}
            aria-haspopup={isDocked ? undefined : "dialog"}
            aria-label={issuesLabel}
            title={issuesLabel}
            onClick={showIssues}
          >
            Review issues
            <span className="ws-issues-status" aria-hidden="true">
              {issues.status === "checking" && "…"}
              {issues.status === "failed" && "failed"}
              {issues.status === "idle" && "check"}
              {issues.status === "done" && result && (
                <span
                  className={`ws-issue ${result.error_count ? "is-error" : issueCount || !result.complete || result.truncated ? "is-warn" : "is-ok"}`}
                >
                  {issueCount}
                  {(!result.complete || result.truncated) && "+"}
                </span>
              )}
            </span>
          </button>
          {detail && (
            <ScheduleOutputActions
              unsavedNotes={noteDrafts.size}
              schedule={plan}
              onReload={() => {
                setOutput(null);
                reload();
                onPlansChanged();
              }}
              weekStart={detail.policy.workweekStart}
              disabled={disabled}
              open={output}
              onOpenChange={setOutput}
              compact={!final}
              primary={final ? "print" : undefined}
            />
          )}
          <span className="ws-cmd-sep" aria-hidden="true" />
          {final && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled || !detail}
              onClick={() => setLifecycle({ kind: "reopen", schedule: plan })}
            >
              Reopen as draft…
            </button>
          )}
          {finalizeButton}
          <PlanMenu
            schedule={plan}
            isCurrent={isCurrent}
            canDelete={detail !== null && canDeleteSchedule(detail.schedule)}
            disabled={disabled || selection.busy || !detail}
            onGenerate={onGenerate}
            onSetCurrent={() => selection.set(scheduleId)}
            onClearCurrent={selection.clear}
            onChanges={setShowChanges}
            onCallOff={() => {
              setFeedback(null);
              setInspectorMode(null);
              setCallOff("");
            }}
            onDetails={() => {
              setFeedback(null);
              setLifecycle({ kind: "details", schedule: plan });
            }}
            onArchive={() => setLifecycle({ kind: "archive", schedule: plan })}
            onDelete={() => void previewDelete(plan)}
          />
        </div>
      </header>
    );
  }

  const issuesContent = issuesOpen && (
    <IssuesPanel
      schedule={detail?.schedule ?? null}
      roster={detail?.roster}
      returnFocus={issuesFocus}
      view={issueView}
      onViewChange={changeIssueView}
      docked={isDocked}
      dialogRef={issuesDialog}
      result={issues.result}
      status={issues.status}
      error={issues.error}
      checkedAt={issues.checkedAt}
      onRun={issues.run}
      onOpenAssignment={openFromIssues}
      onClose={() => {
        if (!issuesOpen) return;
        setInspectorMode(null);
        if (
          !isDocked &&
          (!document.activeElement || document.activeElement === document.body)
        )
          issuesButton.current?.focus();
      }}
    />
  );

  const shiftContent = shiftOpen && row && detail && (
    <AssignmentSheet
      key={row.id}
      row={row}
      savedNotes={savedNotes}
      readOnly={readOnly}
      disabled={disabled}
      busy={busy}
      candidateRead={candidateRead}
      candidateLoading={candidateLoading}
      candidateError={candidateError}
      candidateId={candidateId}
      onCandidateChange={(id) => {
        setHoverId("");
        setChoice(id ? { id, suggested: false } : null);
      }}
      onPreview={setHoverId}
      candidate={candidate}
      roster={detail.roster}
      policy={detail.policy}
      onAssignNext={canStep ? assignNext : undefined}
      notes={notes}
      onNotesChange={(text) =>
        updateDraft(row.id, text === savedNotes ? undefined : text)
      }
      feedback={feedback}
      onEdit={edit}
      onReload={reload}
      closeLabel={returnTo ? "Back to issues" : "Close"}
      onClose={isDocked ? closeInspector : () => sheet.current?.close()}
      generationWarnings={generationWarnings}
      onSwap={(other) => performSwap(row, other)}
      onPrevShift={canStep ? () => stepShift(-1) : undefined}
      onNextShift={canStep ? () => stepShift(1) : undefined}
      shiftIndexLabel={
        stepIdx >= 0 ? `${stepIdx + 1}/${stepPool.length}` : undefined
      }
      stepNoun={effectiveStepNoun}
    />
  );
  const jumpFromBoard = useBoardAction(jumpToIssue);
  const reviewedCandidates = useBoardAction(() => candidates);
  const selectFromBoard = useBoardAction((item: Assignment) => openShift(item));
  const quickAssign = useBoardAction((item: Assignment, employeeId: string) =>
    editFor(item, { kind: "assign", employee_id: employeeId }),
  );
  const quickOpen = useBoardAction((item: Assignment) =>
    editFor(item, { kind: "open" }),
  );
  const toggleLock = useBoardAction((item: Assignment) =>
    editFor(item, { kind: item.locked ? "unlock" : "lock" }),
  );
  const swapFromBoard = useBoardAction(performSwap);
  return (
    <>
      {callOff !== null && detail && !detail.schedule.archived_at && (
        <Suspense fallback={<p role="status">Loading replacements…</p>}>
          <CallOff
            candidateRefresh={candidateRefresh}
            initialShift={callOff.shift}
            expectedEmployee={callOff.absent}
            roster={detail.roster}
            schedule={detail.schedule}
            policy={detail.policy}
            busy={disabled}
            feedback={feedback}
            onEdit={editFor}
            onReload={reload}
            onClose={() => setCallOff(null)}
            onReview={(a) => {
              setCallOff(null);
              openShift(a);
            }}
            onReopen={() =>
              setLifecycle({ kind: "reopen", schedule: detail.schedule })
            }
          />
        </Suspense>
      )}
      {showChanges && detail && (
        <Suspense fallback={<p role="status">Loading changes…</p>}>
          <RosterChanges
            source={showChanges}
            schedule={detail.schedule}
            detail={planDetail}
            onClose={() => setShowChanges(null)}
          />
        </Suspense>
      )}
      {detail ? (
        <Finalization
          planDetail={planDetail}
          unsavedNotes={noteDrafts}
          policy={detail.policy}
          schedules={schedules}
          schedule={detail.schedule}
          disabled={disabled}
          roster={detail.roster}
          onOpenAssignment={(id) => {
            const item = detail.roster.get(id);
            if (item) {
              openShift(item);
              setStepContext("issue");
            }
          }}
          onOpenPrintPreview={() => setOutput("print")}
          onValidation={issues.seed}
          onChanged={(schedule, historyUnavailable) => {
            cancelPending();
            clearCandidate();
            if (schedule.status === "draft") {
              reload();
              setFeedback({
                message:
                  "The schedule changed. Review the refreshed schedule before finalizing.",
                stale: true,
                failed: true,
              });
              return;
            }
            setNoteDrafts(new Map());
            setFeedback(null);
            setLoaded((value) =>
              value?.schedule.id === schedule.id
                ? {
                    ...value,
                    schedule,
                    history: {
                      undo: null,
                      redo: null,
                      undo_count: 0,
                      redo_count: 0,
                      unavailable:
                        historyUnavailable ?? value.history.unavailable,
                    },
                  }
                : value,
            );
            planChanged();
          }}
        >
          {commandBar}
        </Finalization>
      ) : (
        commandBar(null)
      )}

      {!shiftOpen && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => {
            reload();
            onPlansChanged();
          }}
          reloadLabel="Reload schedule"
        />
      )}

      {loading && !detail && !error && (
        <p className="status-line" role="status">
          Loading schedule…
        </p>
      )}
      {error && <LoadError message={error} onRetry={reload} />}

      {detail && (
        <div className={`ws-dock-shell${dockedOpen ? " has-dock" : ""}`}>
          <div className="ws-dock-main">
            {detail.history.unavailable && (
              <p className="notice notice-error">
                Undo and redo aren&rsquo;t available right now. Your saved
                changes are safe.
              </p>
            )}
            {detail.roster.rows.length > 0 ? (
              <Board
                schedules={schedules}
                schedule={detail.schedule}
                candidateRefresh={candidateRefresh}
                reviewedCandidates={reviewedCandidates}
                roster={detail.roster}
                policy={detail.policy}
                selectedId={shiftOpen ? selectedId : ""}
                focusRequest={focusRequest}
                focusShift={shiftOpen ? row : undefined}
                reassignmentPreview={reassignmentPreview}
                onJumpToNextIssue={jumpFromBoard}
                issueDetails={result ? issueDetails : undefined}
                coverageNotice={
                  issues.status === "checking"
                    ? "Checking rules… Coverage may change."
                    : provisionalCoverage(result)
                      ? "Coverage is provisional. Open Issues to review the rule check."
                      : undefined
                }
                readOnly={readOnly}
                disabled={disabled}
                label={`${detail.schedule.name} shifts`}
                onSelect={selectFromBoard}
                onQuickAssign={quickAssign}
                onQuickOpen={quickOpen}
                onQuickLockToggle={toggleLock}
                onSwapShifts={swapFromBoard}
              />
            ) : (
              <div className="empty">
                <h2>This schedule has no shifts.</h2>
              </div>
            )}
          </div>

          {dockedOpen && (
            <aside
              ref={inspector}
              className="dock-inspector"
              aria-label="Schedule inspector"
            >
              <div
                className="tabs dock-tabs"
                role="tablist"
                aria-label="Inspector mode"
                onKeyDown={onInspectorKey}
              >
                <button
                  type="button"
                  className="tab"
                  {...tabProps(inspectorMode === "shift")}
                  disabled={!row}
                  onClick={() => selectInspectorTab("shift")}
                >
                  Shift
                </button>
                <button
                  type="button"
                  className="tab"
                  {...tabProps(inspectorMode === "issues")}
                  onClick={() => selectInspectorTab("issues")}
                >
                  Issues
                  {result && result.findings.length > 0
                    ? ` (${result.findings.length})`
                    : ""}
                </button>
              </div>
              {shiftContent}
              {issuesContent}
            </aside>
          )}
        </div>
      )}

      {/* Modal slide-over drawers used only below 1080px viewport width */}
      <dialog
        ref={sheet}
        closedby={busy || notes !== savedNotes ? "closerequest" : "any"}
        className="sheet"
        aria-labelledby="sheet-title"
        onKeyDown={trapDialogFocus}
        onClose={() => {
          if (!isDocked && shiftOpen) closeInspector();
        }}
      >
        {!isDocked && shiftContent}
      </dialog>

      {!isDocked && issuesContent}

      {pending && (
        <Confirmation
          title="Review warnings before saving"
          busy={busy}
          onConfirm={confirm}
          onCancel={cancelPending}
          confirmLabel="Confirm and apply"
          busyLabel="Applying…"
        >
          <p>
            {pending.kind === "swap"
              ? `Swap ${pending.outcome.assignment.position_name_snapshot} (${displayLocalDateTime(pending.outcome.assignment.actual_start_datetime)}) with ${pending.outcome.secondary_assignment ? `${pending.outcome.secondary_assignment.position_name_snapshot} (${displayLocalDateTime(pending.outcome.secondary_assignment.actual_start_datetime)})` : "second shift"}.`
              : `${
                  pending.kind === "replay"
                    ? `${pending.request.direction === "undo" ? "Undo" : "Redo"} last change`
                    : pending.request.action.kind === "assign"
                      ? `Assign ${detail?.roster.employeeNames.get(pending.request.action.employee_id) ?? "employee"}`
                      : pending.request.action.kind === "open"
                        ? "Mark shift open"
                        : `Apply ${pending.request.action.kind}`
                } for ${pending.outcome.assignment.position_name_snapshot} on ${displayLocalDateTime(pending.outcome.assignment.actual_start_datetime)}.`}
          </p>
          <p>
            {pending.outcome.analysis.warnings.length
              ? "Confirming accepts the warnings listed below and saves this change."
              : "Those warnings no longer apply. Confirm to save the change."}
          </p>
          <Findings
            findings={pending.outcome.analysis.warnings}
            tone="warning"
          />
          <Minimum value={pending.outcome.analysis.source_minimum} source />
        </Confirmation>
      )}
      {lifecycle?.kind === "reopen" && (
        <Confirmation
          title="Reopen this final schedule?"
          busy={busy}
          onConfirm={() => void reopen()}
          onCancel={() => setLifecycle(null)}
          confirmLabel="Reopen as draft"
          busyLabel="Reopening…"
        >
          <p>
            {lifecycle.schedule.name} will become an editable draft. Undo and
            redo start empty.
          </p>
          <p>
            Reopening resets the publication date. You can still compare changes
            with the last roster staff received until you record a new
            publication.
          </p>
        </Confirmation>
      )}
      {lifecycle?.kind === "archive" && (
        <Confirmation
          title={`Archive ${lifecycle.schedule.name}?`}
          busy={busy}
          danger
          onConfirm={() => {
            const target = lifecycle.schedule;
            void mutatePlan(
              () => archiveSchedule(target.id, target.revision),
              "Schedule archived. Find it in All schedules under Archived.",
              true,
            );
          }}
          onCancel={() => setLifecycle(null)}
          confirmLabel="Archive schedule"
          busyLabel="Archiving…"
        >
          <p>
            <strong>{lifecycle.schedule.name}</strong>,{" "}
            <span className="display">
              {displayLocalDate(lifecycle.schedule.start_date)} to{" "}
              {displayLocalDate(lifecycle.schedule.end_date)}
            </span>
          </p>
          <p>
            The schedule and all its shifts stay available, read-only, under
            Archived in All schedules. Archiving cannot be undone.
            {isCurrent && " It also stops being the current schedule."}
          </p>
          {noteDrafts.size > 0 && (
            <p>Archiving will discard your unsaved shift notes.</p>
          )}
        </Confirmation>
      )}
      {lifecycle?.kind === "delete" && (
        <Confirmation
          title="Delete draft schedule?"
          busy={busy}
          danger
          onConfirm={() => void confirmDelete()}
          onCancel={() => setLifecycle(null)}
          confirmLabel="Delete draft"
          busyLabel="Deleting…"
        >
          <p>
            “{lifecycle.preview.name}” and its{" "}
            {plural(lifecycle.preview.assignment_count, "shift", "shifts")} will
            be permanently deleted. This can’t be undone.
          </p>
          {hasDraftNotes && (
            <p>Deleting this draft will discard your unsaved shift notes.</p>
          )}
          {lifecycle.preview.is_current && (
            <p>
              It’s your current schedule; the current selection will be cleared.
            </p>
          )}
        </Confirmation>
      )}
      {lifecycle?.kind === "details" && (
        <PlanDetailsDialog
          schedule={lifecycle.schedule}
          error={feedback?.failed ? feedback.message : ""}
          stale={!!feedback?.stale}
          isCurrent={isCurrent}
          busy={busy}
          onClose={() => setLifecycle(null)}
          onSave={(name, notes) => {
            const target = lifecycle.schedule;
            void mutatePlan(
              () => updateSchedule(target.id, target.revision, name, notes),
              "Name and notes saved.",
              false,
            );
          }}
        />
      )}
    </>
  );
}
