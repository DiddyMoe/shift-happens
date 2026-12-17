import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router";
import { Finalization } from "../Finalization";
import { rememberedInspectorWidth, rememberInspectorWidth } from "../lib/theme";
import { usePlanData } from "./usePlanData";
import { useInspectorLayout } from "./useInspectorLayout";
import { Confirmation, LoadError } from "../RecordControls";
import { ScheduleBoard, type ReassignmentPreview } from "../ScheduleBoard";
import {
  ScheduleOutputActions,
  type OutputDialogKind,
} from "../ScheduleOutput";
import { employeeLabel, positionWithSlot } from "../lib/board";
import { trapDialogFocus } from "../lib/dialogFocus";
import type { GenerationWarning } from "../lib/generation";
import { displayFriendlyDate } from "../lib/localDate";
import { shiftNameHasClock } from "../lib/shiftTime";
import { errorText, type Feedback } from "../lib/recordFeedback";
import { announce, useAnnouncement } from "../lib/announce";
import {
  type EditorAction,
  type EditorOutcome,
  type RemovedShift,
} from "../lib/scheduleEditor";
import {
  useAssignmentEdits,
  type EditCommand,
  type RowEditCommand,
} from "./useAssignmentEdits";
import { useWorkspaceOperation, type IsCurrent } from "./useWorkspaceOperation";
import {
  canDeleteSchedule,
  deleteSchedule,
  planChoiceDetails,
  type Assignment,
  type CurrentSchedule,
  type Schedule,
} from "../lib/schedules";
import { AssignmentSheet } from "./AssignmentSheet";
import { AddShift } from "./AddShift";
import { Findings, Minimum } from "./CandidateAnalysis";
import { IssuesPanel, type IssueView } from "./IssuesPanel";
import { PlanLifecycleDialog, type Lifecycle } from "./PlanLifecycleDialog";
import { useShiftNotes } from "./useShiftNotes";
import { PlanMenu } from "./PlanMenu";
import {
  PlanTitle,
  HistoryActions,
  HoursBalanceButton,
  ReviewIssuesButton,
  WorkspaceViewSwitcher,
} from "./PlanHeader";
import { AvailableBenchDrawer } from "./AvailableBenchDrawer";
import { isTypingTarget } from "../lib/dialogFocus";
import { useBoardPreferences } from "./useBoardPreferences";
import { usePlanShortcuts } from "./usePlanShortcuts";
import { useCurrentSelection } from "./useCurrentSelection";
import {
  affectedAssignments,
  provisionalCoverage,
  indexAssignmentIssues,
} from "../lib/validation";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { useIssues } from "./useIssues";
import type { CallOffFocus } from "./CallOff";

const initialIssueView: IssueView = {
  tab: "findings",
  filterKind: "all",
  code: "",
  employee: "",
  page: 0,
};

// Keep note keystrokes and unrelated inspector updates off the board.
// Event handlers still use the latest committed selection and revisions.
const Board = memo(ScheduleBoard);

function shiftSummaryWhen(shift: EditorOutcome["assignment"]) {
  const dateText = displayFriendlyDate(shift.schedule_date);
  const start = shift.actual_start_datetime.slice(11, 16);
  const end = shift.actual_end_datetime.slice(11, 16);
  const sameDay =
    shift.actual_start_datetime.slice(0, 10) ===
    shift.actual_end_datetime.slice(0, 10);
  if (shiftNameHasClock(shift.shift_name_snapshot, start, end) && sameDay) {
    return dateText;
  }
  return `${dateText} · ${start}–${end}${sameDay ? "" : " (+1d)"}`;
}

function shiftSummarySlot(shift: EditorOutcome["assignment"]) {
  return `${positionWithSlot(shift)} · ${shift.shift_name_snapshot}`;
}

function useBoardAction<Args extends unknown[], Result>(
  action: (...args: Args) => Result,
) {
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  });
  return useCallback((...args: Args) => current.current(...args), []);
}

/** Keeps the docked inspector between 280px and 560px, and under half the window. */
function clampDockWidth(width: number) {
  return Math.max(
    280,
    Math.min(560, Math.round(window.innerWidth * 0.48), Math.round(width)),
  );
}

const CallOff = lazy(() =>
  import("./CallOff").then((m) => ({ default: m.CallOff })),
);
const RosterChanges = lazy(() =>
  import("./RosterChanges").then((m) => ({ default: m.RosterChanges })),
);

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
  onEdited,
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
  onEdited: (schedule: Schedule) => void;
  /** The plan no longer exists; the workspace moves on to another. */
  onDeleted: (schedule: Schedule) => void;
  onGenerate: () => void;
  onSwitch: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [callOff, setCallOff] = useState(() =>
    params.get("open") === "calloff"
      ? { shift: params.get("assignment") ?? "", absent: params.get("absent") }
      : null,
  );
  // CallOff reports this while it is mounted and clears it when it closes.
  const [callOffFocus, setCallOffFocus] = useState<CallOffFocus | null>(null);
  const [linkedAssignmentId] = useState(() => params.get("assignment"));
  const linked = useRef(linkedAssignmentId);
  /** The linked shift was just added: focus it once it is on the board. */
  const focusLinked = useRef(false);
  const focusAfterRender = useFocusAfterRender();
  const [selectedId, setSelectedId] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [hoverId, setHoverId] = useState("");
  const [choice, setChoice] = useState<{
    id: string;
    suggested: boolean;
  } | null>(null);
  function clearCandidate() {
    setChoice(null);
    setHoverId("");
  }
  const {
    noteDrafts,
    hasDraftNotes,
    updateDraft,
    reconcileNotes,
    discardNotes,
  } = useShiftNotes(scheduleId, pinSchedule, onDraftNotesChange);
  const { busy, run: runOperation } = useWorkspaceOperation(
    scheduleId,
    selectedId,
  );
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);

  // Inspector mode: null (closed), "shift" (assignment editor), "issues", or "bench".
  const [inspectorMode, setInspectorMode] = useState<
    "shift" | "issues" | "bench" | null
  >(() => (linkedAssignmentId && callOff === null ? "shift" : null));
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
  const [adding, setAdding] = useState<{
    date?: string;
    employeeId?: string;
  } | null>(null);
  const [dockWidth, setDockWidth] = useState<number | null>(
    rememberedInspectorWidth,
  );
  const [resizingDock, setResizingDock] = useState(false);
  const boardPrefs = useBoardPreferences();

  // `?open=issues` or `?open=calloff` opens the requested tool each time it appears.
  const openParam = params.get("open");
  const [seenOpenParam, setSeenOpenParam] = useState<string | null>(null);
  if (openParam !== seenOpenParam) {
    setSeenOpenParam(openParam);
    if (openParam === "issues") {
      setSheetFor(null);
      setReturnTo(null);
      setIssuesFocus(null);
      setIssueView(initialIssueView);
      setInspectorMode("issues");
    } else if (openParam === "calloff") {
      setInspectorMode(null);
      setCallOff({
        shift: params.get("assignment") ?? "",
        absent: params.get("absent"),
      });
    }
  }

  const title = useRef<HTMLHeadingElement>(null);
  const planData = usePlanData(scheduleId, startRefresh, receiveRows);
  const { detail, loading, error, currentRefresh: candidateRefresh } = planData;
  const {
    pending,
    cancelPending,
    editFor,
    batchEdit,
    applyDominoChain,
    performSwap,
    replay,
    addFor,
    remove,
    confirm,
  } = useAssignmentEdits({
    schedule: detail?.schedule,
    runOperation,
    setFeedback,
    onSaved: applyEdit,
    onApplied: applySaved,
    onRemoved: applyRemoval,
    onAdvance: advanceAfterSave,
    onOutdated: planData.reload,
  });

  function startRefresh() {
    clearCandidate();
    cancelPending();
    // A late save on another screen can refresh the board mid-edit.
    // Keep the draft and its original revision for the normal stale check.
    setLifecycle((current) => (current?.kind === "details" ? current : null));
  }

  function receiveRows(assignments: readonly Assignment[]) {
    const linkedId = linked.current;
    const focus = focusLinked.current;
    linked.current = null;
    focusLinked.current = false;
    reconcileNotes(assignments);
    if (linkedId && assignments.some((r) => r.id === linkedId)) {
      setSelectedId(linkedId);
      // Without a card for it, focus stays where the add dialog returned it.
      if (focus)
        focusAfterRender(() =>
          document.querySelector<HTMLElement>(
            `button[data-board-key="shift-${CSS.escape(linkedId)}"]`,
          ),
        );
    } else {
      if (linkedId) {
        setSheetFor(null);
        setInspectorMode((mode) => (mode === "shift" ? null : mode));
        setFeedback({
          message: "The linked shift could not be found on this schedule.",
          failed: true,
          stale: false,
        });
      }
      setSelectedId((id) =>
        id && assignments.some((r) => r.id === id) ? id : "",
      );
    }
  }

  function assigneeLabel(shift: EditorOutcome["assignment"]) {
    const current = detail?.roster.get(shift.id);
    if (shift.open_shift) return "Open shift";
    if (current && current.assigned_employee_id === shift.assigned_employee_id)
      return employeeLabel(current);
    return shift.employee_display_name_snapshot ?? "Employee";
  }
  const rowIndex = detail?.roster.indexOf(selectedId) ?? -1;
  const row = detail?.roster.rows[rowIndex];

  useWindowDraft(
    hasDraftNotes,
    "shift notes for " + (detail?.schedule.name ?? "this schedule"),
  );
  const shiftOpen =
    inspectorMode === "shift" && sheetFor !== null && row?.id === sheetFor;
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
    candidateRefresh !== null,
    detail?.roster.rows.length ?? 0,
  );

  const issueDetails = useMemo(
    () => indexAssignmentIssues(issues.result),
    [issues.result],
  );

  const openShifts = detail?.roster.openRows.length ?? initialOpenShifts;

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
    planData.reload();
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
    onEdited(data.schedule);
    if (command.kind === "add") {
      // A new row changes the board's order. Reload, then show the shift.
      clearCandidate();
      linked.current = data.assignment.id;
      focusLinked.current = true;
      setSheetFor(data.assignment.id);
      setStepContext("shift");
      setInspectorMode("shift");
      planData.reload();
      return;
    }
    applySaved(command, data);
    setSelectedId(data.assignment.id);
    if (inspectorMode === "shift") setSheetFor(data.assignment.id);
  }
  // Puts a saved edit on the board and leaves the selection alone.
  function applySaved(command: RowEditCommand, data: EditorOutcome) {
    onEdited(data.schedule);
    if (command.kind === "edit" && command.request.action.kind === "note")
      // Text typed while this note was saving is newer than what was sent.
      reconcileNotes([
        { id: data.assignment.id, notes: command.request.action.notes },
      ]);
    else if (command.kind === "replay") {
      const { assignment, secondary_assignment } = data;
      reconcileNotes(
        secondary_assignment
          ? [assignment, secondary_assignment]
          : [assignment],
      );
    }
    clearCandidate();
    planData.applyEdit(command.request.expected_schedule_revision, data);
  }

  function applyRemoval(data: RemovedShift) {
    const removed = data.assignment_id;
    onEdited(data.schedule);
    clearCandidate();
    // A removed shift cannot be opened again, so its unsaved note goes too.
    updateDraft(removed);
    setSelectedId((id) => (id === removed ? "" : id));
    // The shift can be removed from the board while another one is open.
    if (sheetFor === removed) {
      setSheetFor(null);
      setInspectorMode((mode) => (mode === "shift" ? null : mode));
    }
    planData.reload();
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

  const disabled = busy || loading || pending !== null || lifecycle !== null;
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
        proposed.weekly_paid_minutes - proposed.added_paid_minutes,
      ),
      targetWeeklyMinutesAfter: proposed.weekly_paid_minutes,
      targetStatus: proposed.status,
    };
  }, [shiftOpen, row, proposed]);
  // A link can request Issues before the roster has loaded. Wait for its
  // actual size before showing the manual-check prompt or opening a modal.
  const issuesOpen = inspectorMode === "issues" && detail !== null;
  const benchOpen =
    inspectorMode === "bench" &&
    detail !== null &&
    !detail.schedule.archived_at;
  const callOffOpen =
    callOff !== null && detail !== null && !detail.schedule.archived_at;

  const {
    isDocked,
    dockedOpen,
    sheet,
    inspector,
    issuesDialog,
    benchDialog,
    issuesButton,
  } = useInspectorLayout({
    shiftOpen,
    issuesOpen,
    benchOpen,
    callOffOpen,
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
      setCallOff(null);
    },
  });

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

  function selectInspectorTab(mode: "shift" | "issues" | "bench") {
    setCallOff(null);
    if (mode === "shift") {
      if (!row) return;
      setSheetFor(row.id);
    } else if (mode === "issues") {
      clearCandidate();
      if (returnTo) {
        setIssuesFocus(returnTo);
        setReturnTo(null);
      }
      if (issues.status === "idle") void issues.run();
    } else {
      clearCandidate();
    }
    setInspectorMode(mode);
  }
  const inspectorTabOrder = useMemo<readonly ("shift" | "issues" | "bench")[]>(
    () =>
      detail && !detail.schedule.archived_at
        ? ["shift", "issues", "bench"]
        : ["shift", "issues"],
    [detail],
  );
  const onInspectorKey = useTablistKeys(
    inspectorTabOrder,
    inspectorMode ?? "issues",
    selectInspectorTab,
  );
  const inspectorTabsId = useId();

  const changeIssueView = useCallback((view: IssueView) => {
    setIssueView(view);
    setIssuesFocus(null);
  }, []);

  function showIssues() {
    clearCandidate();
    setCallOff(null);
    setReturnTo(null);
    setIssuesFocus(null);
    setIssueView(initialIssueView);
    setInspectorMode((prev) =>
      prev === "issues" && isDocked ? null : "issues",
    );
    if (issues.status === "idle" && !(isDocked && issuesOpen))
      void issues.run();
  }

  function openCallOff(shift = "", absent: string | null = null) {
    setFeedback(null);
    setInspectorMode(null);
    setCallOff({ shift, absent });
  }

  function openShift(
    item: Assignment,
    fromIssuesKey: string | null = null,
    employeeId?: string,
  ) {
    setCallOff(null);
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
    if (callOffOpen) {
      setCallOff(null);
      return;
    }
    if (returnTo) {
      setIssuesFocus(returnTo);
      setReturnTo(null);
      setInspectorMode("issues");
      return;
    }
    setSheetFor(null);
    setInspectorMode(null);
  }

  usePlanShortcuts({
    canDismiss: isDocked && (!!inspectorMode || callOffOpen) && !busy,
    closeInspector,
    print: () => {
      if (plan && !disabled) setOutput("print");
    },
    undo,
    redo,
  });

  const toggleBench = useCallback(() => {
    setCallOff(null);
    clearCandidate();
    setInspectorMode((mode) => (mode === "bench" ? null : "bench"));
  }, []);

  const [recentLog, setRecentLog] = useState<
    readonly { action: string; time: string }[]
  >([]);
  // Hover or keyboard focus holds the toast open. A removed element fires no
  // mouseleave or blur, so release the hold whenever the toast is hidden.
  const [toastHeld, setToastHeld] = useState(false);
  if ((shiftOpen || !feedback) && toastHeld) setToastHeld(false);

  // Record every non-error board feedback message into the session Undo history log
  const lastLoggedRef = useRef<Feedback | null>(null);
  useEffect(() => {
    if (!feedback || feedback.failed || !feedback.message) return;
    if (feedback === lastLoggedRef.current) return;
    lastLoggedRef.current = feedback;
    const now = new Date();
    const time = now.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    setRecentLog((prev) =>
      [{ action: feedback.message, time }, ...prev].slice(0, 12),
    );
  }, [feedback]);

  // Announce each new message once. While a shift is open its sheet shows and
  // announces the message, and the details dialog does the same for its own
  // errors; the toast only shows it.
  const announcedFeedback = useRef<Feedback | null>(null);
  useEffect(() => {
    if (!feedback || announcedFeedback.current === feedback) return;
    announcedFeedback.current = feedback;
    const shownElsewhere =
      shiftOpen || (lifecycle?.kind === "details" && feedback.failed);
    if (!shownElsewhere)
      announce(feedback.message, feedback.failed ? "assertive" : "polite");
  }, [feedback, shiftOpen, lifecycle]);

  // #1 Auto-dismiss non-error floating action toast after 5.5s (pauses on hover or focus)
  useEffect(() => {
    if (!feedback || feedback.failed || toastHeld) return;
    const timer = window.setTimeout(() => setFeedback(null), 5500);
    return () => window.clearTimeout(timer);
  }, [feedback, toastHeld]);

  // Toggle Available Bench inspector tab with single key 'F'
  const canOpenBench = detail !== null && !detail.schedule.archived_at;
  useEffect(() => {
    if (!canOpenBench) return;
    function onKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        isTypingTarget(e.target) ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      if (e.key.toLowerCase() === "f" && !e.shiftKey) {
        e.preventDefault();
        toggleBench();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canOpenBench, toggleBench]);

  const scheduleDates = useMemo(() => {
    if (!detail) return [] as string[];
    const set = new Set<string>();
    for (const r of detail.roster.rows) set.add(r.schedule_date);
    return [...set].sort();
  }, [detail]);

  const result = issues.result;
  function commandBar(finalizeButton: ReactNode) {
    if (!plan) return null;
    return (
      <header className="ws-command-header">
        <PlanTitle
          ref={title}
          plan={plan}
          schedules={schedules}
          details={planDetails}
          currentId={current?.kind === "current" ? current.schedule.id : null}
          kind={kind}
          final={final}
          archived={!!detail?.schedule.archived_at}
          onSwitch={onSwitch}
          onGenerate={onGenerate}
        />
        {detail && (
          <WorkspaceViewSwitcher
            view={boardPrefs.view}
            onChange={boardPrefs.setView}
          />
        )}
        <div
          className="ws-cmd-actions"
          role="group"
          aria-label="Schedule actions"
        >
          {detail && !readOnly && (
            <HistoryActions
              history={detail.history}
              recentLog={recentLog}
              disabled={disabled}
              undo={undo}
              redo={redo}
            />
          )}
          {detail && (
            <HoursBalanceButton
              roster={detail.roster}
              policy={detail.policy}
              scheduleStart={detail.schedule.start_date}
              scheduleEnd={detail.schedule.end_date}
              disabled={disabled}
              onSelectShift={(shift) => openShift(shift)}
            />
          )}
          <ReviewIssuesButton
            ref={issuesButton}
            result={result}
            status={issues.status}
            openCount={openShifts ?? 0}
            disabled={!detail || loading}
            isDocked={isDocked}
            issuesOpen={issuesOpen}
            onClick={showIssues}
            onJumpTier={jumpToIssue}
          />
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
            onAddShift={() => {
              setFeedback(null);
              setAdding({});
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
      onRun={() => void issues.run()}
      onOpenAssignment={openFromIssues}
      onQuickAssign={
        !readOnly
          ? (item, employeeId) =>
              editFor(item, { kind: "assign", employee_id: employeeId })
          : undefined
      }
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
      notesDisabled={loading || pending !== null || lifecycle !== null}
      onNotesChange={(text) =>
        updateDraft(row.id, text === savedNotes ? undefined : text)
      }
      feedback={feedback}
      onEdit={edit}
      onRemove={() => remove(row)}
      onReload={reload}
      closeLabel={returnTo ? "Back to issues" : "Close"}
      hideClose={isDocked && !returnTo}
      onClose={isDocked ? closeInspector : () => sheet.current?.close()}
      generationWarnings={generationWarnings}
      onSwap={(other) => performSwap(row, other)}
      onApplyDomino={(chain) =>
        applyDominoChain(
          row,
          chain.empAId,
          chain.empAName,
          chain.shiftA,
          chain.empBId,
          chain.empBName,
        )
      }
      onPrevShift={canStep ? () => stepShift(-1) : undefined}
      onNextShift={canStep ? () => stepShift(1) : undefined}
      shiftIndexLabel={
        stepIdx >= 0 ? `${stepIdx + 1}/${stepPool.length}` : undefined
      }
      stepNoun={effectiveStepNoun}
    />
  );
  const benchContent = benchOpen && detail && (
    <AvailableBenchDrawer
      roster={detail.roster}
      policy={detail.policy}
      scheduleStart={detail.schedule.start_date}
      scheduleEnd={detail.schedule.end_date}
      dates={scheduleDates}
      initialDate={
        row?.schedule_date ?? scheduleDates[0] ?? detail.schedule.start_date
      }
      readOnly={readOnly}
      disabled={disabled}
      docked={isDocked}
      onAssign={(slot, empId) =>
        editFor(slot, { kind: "assign", employee_id: empId })
      }
      onInspectSlot={(slot, empId) => openShift(slot, null, empId)}
      onClose={() =>
        isDocked ? setInspectorMode(null) : benchDialog.current?.close()
      }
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
  const batchFromBoard = useBoardAction(batchEdit);
  const swapFromBoard = useBoardAction(performSwap);
  const callOffFromBoard = useBoardAction(
    (employeeId: string, shiftId?: string) => openCallOff(shiftId, employeeId),
  );
  const addShiftFromBoard = useBoardAction(
    (date: string, employeeId: string) => {
      setFeedback(null);
      setAdding({ date, employeeId });
    },
  );
  const removeFromBoard = useBoardAction(remove);
  const callOffElement = callOffOpen && detail && (
    <Suspense
      fallback={
        <p className="status-line" role="status">
          Loading replacements…
        </p>
      }
    >
      <CallOff
        candidateRefresh={candidateRefresh}
        initialShift={callOff.shift}
        expectedEmployee={callOff.absent}
        roster={detail.roster}
        schedule={detail.schedule}
        policy={detail.policy}
        busy={disabled}
        docked={isDocked}
        feedback={feedback}
        onEdit={editFor}
        onReload={reload}
        onClose={() => setCallOff(null)}
        onReview={(a) => openShift(a)}
        onReopen={() =>
          setLifecycle({ kind: "reopen", schedule: detail.schedule })
        }
        onFocusChange={setCallOffFocus}
      />
    </Suspense>
  );

  useAnnouncement(loading && !detail && !error ? "Loading schedule…" : null);

  return (
    <>
      {!isDocked && callOffElement}
      {showChanges && detail && (
        <Suspense
          fallback={
            <p className="status-line" role="status">
              Loading changes…
            </p>
          }
        >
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
            discardNotes();
            setFeedback(null);
            planData.finalize(schedule, historyUnavailable);
            planChanged();
          }}
        >
          {commandBar}
        </Finalization>
      ) : (
        commandBar(null)
      )}

      {/* #1 Zero-Shift Floating Semantic Action Toast (replaces layout-shifting top banner) */}
      {!shiftOpen && feedback && (
        <div
          className={`ws-action-toast${feedback.failed ? " is-error" : ""}${dockedOpen ? " has-dock" : ""}`}
          style={
            dockedOpen && dockWidth !== null
              ? ({ "--dock-width": `${dockWidth}px` } as React.CSSProperties)
              : undefined
          }
          onMouseEnter={() => setToastHeld(true)}
          // Keyboard focus holds it too, so a tabbed-to button cannot vanish.
          onMouseLeave={(e) =>
            setToastHeld(
              e.currentTarget.querySelector(":focus-visible") !== null,
            )
          }
          onFocus={(e) => {
            if (e.target.matches(":focus-visible")) setToastHeld(true);
          }}
          onBlur={(e) => {
            if (
              !e.currentTarget.contains(e.relatedTarget) &&
              !e.currentTarget.matches(":hover")
            )
              setToastHeld(false);
          }}
        >
          <span className="ws-action-toast-dot" aria-hidden="true" />
          <span className="ws-action-toast-msg">{feedback.message}</span>
          {!feedback.failed && detail && !readOnly && detail.history.undo && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={undo}
            >
              Undo <kbd>Ctrl+Z</kbd>
            </button>
          )}
          {feedback.failed && feedback.stale && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => {
                reload();
                onPlansChanged();
              }}
            >
              Reload schedule
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-label="Dismiss notification"
            onClick={() => setFeedback(null)}
          >
            ✕
          </button>
        </div>
      )}

      {loading && !detail && !error && (
        <p className="status-line">Loading schedule…</p>
      )}
      {error && <LoadError message={error} onRetry={reload} />}

      {detail && (
        <div
          className={`ws-dock-shell${dockedOpen ? " has-dock" : ""}${resizingDock ? " is-resizing-dock" : ""}`}
          style={
            dockedOpen && dockWidth !== null
              ? ({ "--dock-width": `${dockWidth}px` } as React.CSSProperties)
              : undefined
          }
        >
          <div className="ws-dock-main">
            {detail.history.unavailable && (
              <p className="notice notice-error">
                Undo and redo aren&rsquo;t available right now. Your saved
                changes are safe.
              </p>
            )}
            {detail.roster.rows.length > 0 ? (
              <Board
                preferences={boardPrefs}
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
                inspectorOpen={dockedOpen}
                callOffFocus={isDocked && callOffOpen ? callOffFocus : null}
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
                onBatchEdit={!readOnly ? batchFromBoard : undefined}
                onSwapShifts={swapFromBoard}
                onCallOff={
                  !detail.schedule.archived_at ? callOffFromBoard : undefined
                }
                onAddShiftAt={!readOnly ? addShiftFromBoard : undefined}
                onRemoveShift={!readOnly ? removeFromBoard : undefined}
                benchOpen={benchOpen}
                onToggleBench={canOpenBench ? toggleBench : undefined}
                callOffOpen={isDocked && callOffOpen}
                onOpenCallOff={
                  !detail.schedule.archived_at
                    ? () => {
                        if (isDocked && callOffOpen) {
                          setFeedback(null);
                          setCallOff(null);
                        } else {
                          openCallOff();
                        }
                      }
                    : undefined
                }
              />
            ) : (
              <div className="empty">
                <h2>This schedule has no shifts.</h2>
                <p className="muted">
                  Add a shift directly or generate a fresh draft to populate
                  this schedule.
                </p>
                <div className="cluster" style={{ justifyContent: "center" }}>
                  {!readOnly && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={disabled}
                      onClick={() => {
                        setFeedback(null);
                        setAdding({});
                      }}
                    >
                      Add shift…
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={disabled}
                    onClick={onGenerate}
                  >
                    Generate schedule…
                  </button>
                </div>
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
                className="ws-dock-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize inspector panel"
                aria-valuemin={280}
                aria-valuemax={560}
                aria-valuenow={dockWidth ?? 360}
                tabIndex={0}
                title="Drag or press the arrow keys to resize the inspector (double-click to reset)"
                onDoubleClick={() => {
                  setDockWidth(null);
                }}
                onKeyDown={(event) => {
                  // The handle is the panel's left edge: left widens it.
                  const step =
                    event.key === "ArrowLeft"
                      ? 24
                      : event.key === "ArrowRight"
                        ? -24
                        : 0;
                  if (!step) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const width =
                    inspector.current?.getBoundingClientRect().width ??
                    dockWidth ??
                    360;
                  const next = clampDockWidth(width + step);
                  setDockWidth(next);
                  rememberInspectorWidth(next);
                }}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const el = event.currentTarget;
                  el.setPointerCapture(event.pointerId);
                  const startX = event.clientX;
                  const startW =
                    inspector.current?.getBoundingClientRect().width ??
                    dockWidth ??
                    360;
                  setResizingDock(true);
                  let latest = startW;
                  const onMove = (moveEvent: PointerEvent) => {
                    latest = clampDockWidth(
                      startW - (moveEvent.clientX - startX),
                    );
                    setDockWidth(latest);
                  };
                  const onUp = () => {
                    setResizingDock(false);
                    rememberInspectorWidth(latest);
                    window.removeEventListener("pointermove", onMove);
                    window.removeEventListener("pointerup", onUp);
                    window.removeEventListener("pointercancel", onUp);
                  };
                  window.addEventListener("pointermove", onMove);
                  window.addEventListener("pointerup", onUp);
                  window.addEventListener("pointercancel", onUp);
                }}
              />
              {callOffOpen ? (
                callOffElement
              ) : (
                <>
                  <div className="dock-header-rail">
                    <div
                      className="tabs dock-tabs"
                      role="tablist"
                      aria-label="Inspector mode"
                      onKeyDown={onInspectorKey}
                    >
                      <button
                        type="button"
                        className="tab"
                        {...tabProps(
                          inspectorMode === "shift",
                          `${inspectorTabsId}-shift`,
                        )}
                        disabled={!row}
                        onClick={() => selectInspectorTab("shift")}
                      >
                        Shift
                      </button>
                      <button
                        type="button"
                        className="tab"
                        {...tabProps(
                          inspectorMode === "issues",
                          `${inspectorTabsId}-issues`,
                        )}
                        onClick={() => selectInspectorTab("issues")}
                      >
                        Issues
                        {result && result.findings.length > 0
                          ? ` (${result.findings.length})`
                          : ""}
                      </button>
                      {canOpenBench && (
                        <button
                          type="button"
                          className="tab"
                          {...tabProps(
                            inspectorMode === "bench",
                            `${inspectorTabsId}-bench`,
                          )}
                          onClick={() => selectInspectorTab("bench")}
                        >
                          Free staff
                        </button>
                      )}
                    </div>
                    <div className="dock-header-actions">
                      {inspectorMode === "issues" && (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={issues.status === "checking"}
                          onClick={() => void issues.run()}
                          title="Recheck rules now"
                        >
                          {issues.status === "checking" ? "…" : "↻"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-quiet btn-sm"
                        onClick={closeInspector}
                        aria-label="Close inspector"
                        title="Close inspector (Esc)"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                  {inspectorMode && (
                    <div
                      className="tab-panel"
                      {...panelProps(`${inspectorTabsId}-${inspectorMode}`)}
                    >
                      {shiftContent}
                      {issuesContent}
                      {benchContent}
                    </div>
                  )}
                </>
              )}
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

      <dialog
        ref={benchDialog}
        closedby={busy ? "closerequest" : "any"}
        className="sheet"
        aria-label="Free staff"
        onKeyDown={trapDialogFocus}
        onClose={() => {
          if (!isDocked && benchOpen) setInspectorMode(null);
        }}
      >
        {!isDocked && benchContent}
      </dialog>

      {adding && detail && !readOnly && (
        <AddShift
          schedule={detail.schedule}
          roster={detail.roster}
          initialDate={
            adding.date ?? row?.schedule_date ?? detail.schedule.start_date
          }
          initialEmployeeId={adding.employeeId ?? ""}
          busy={busy}
          onClose={() => setAdding(null)}
          onAdd={(request) => {
            setAdding(null);
            addFor(request);
          }}
        />
      )}
      {pending && (
        <Confirmation
          title="Review warnings before saving"
          tone="warning"
          busy={busy}
          onConfirm={confirm}
          onCancel={cancelPending}
          confirmLabel="Confirm and apply"
          busyLabel="Applying…"
        >
          <ul className="confirm-change-list" aria-label="Pending shift change">
            {pending.kind === "pair" ? (
              <>
                <li className="confirm-change-row">
                  <span className="confirm-change-main">
                    <strong>
                      {detail?.roster.employeeNames.get(
                        pending.request.first.employee_id,
                      ) ?? "Employee"}
                    </strong>
                    <span className="confirm-change-arrow" aria-hidden="true">
                      →
                    </span>
                    <span>{shiftSummarySlot(pending.outcome.assignment)}</span>
                  </span>
                  <span className="confirm-change-when">
                    {shiftSummaryWhen(pending.outcome.assignment)}
                  </span>
                </li>
                {pending.outcome.secondary_assignment && (
                  <li className="confirm-change-row">
                    <span className="confirm-change-main">
                      <strong>
                        {detail?.roster.employeeNames.get(
                          pending.request.second.employee_id,
                        ) ?? "Employee"}
                      </strong>
                      <span className="confirm-change-arrow" aria-hidden="true">
                        →
                      </span>
                      <span>
                        {shiftSummarySlot(pending.outcome.secondary_assignment)}
                      </span>
                    </span>
                    <span className="confirm-change-when">
                      {shiftSummaryWhen(pending.outcome.secondary_assignment)}
                    </span>
                  </li>
                )}
              </>
            ) : pending.kind === "swap" ? (
              <>
                <li className="confirm-change-row">
                  <span className="confirm-change-main">
                    <strong>
                      {pending.outcome.secondary_assignment
                        ? assigneeLabel(pending.outcome.secondary_assignment)
                        : "Employee"}
                    </strong>
                    <span className="confirm-change-arrow" aria-hidden="true">
                      →
                    </span>
                    <span>{shiftSummarySlot(pending.outcome.assignment)}</span>
                  </span>
                  <span className="confirm-change-when">
                    {shiftSummaryWhen(pending.outcome.assignment)}
                  </span>
                </li>
                {pending.outcome.secondary_assignment && (
                  <li className="confirm-change-row">
                    <span className="confirm-change-main">
                      <strong>
                        {assigneeLabel(pending.outcome.assignment)}
                      </strong>
                      <span className="confirm-change-arrow" aria-hidden="true">
                        →
                      </span>
                      <span>
                        {shiftSummarySlot(pending.outcome.secondary_assignment)}
                      </span>
                    </span>
                    <span className="confirm-change-when">
                      {shiftSummaryWhen(pending.outcome.secondary_assignment)}
                    </span>
                  </li>
                )}
              </>
            ) : (
              <li className="confirm-change-row">
                <span className="confirm-change-main">
                  <strong>
                    {pending.kind === "add"
                      ? `Add ${detail?.roster.employeeNames.get(pending.request.employee_id ?? "") ?? "open shift"}`
                      : pending.kind === "replay"
                        ? `${pending.request.direction === "undo" ? "Undo" : "Redo"} change`
                        : pending.request.action.kind === "assign"
                          ? (detail?.roster.employeeNames.get(
                              pending.request.action.employee_id,
                            ) ?? "Employee")
                          : pending.request.action.kind === "open"
                            ? "Mark open"
                            : `Apply ${pending.request.action.kind}`}
                  </strong>
                  <span className="confirm-change-arrow" aria-hidden="true">
                    →
                  </span>
                  <span>{shiftSummarySlot(pending.outcome.assignment)}</span>
                </span>
                <span className="confirm-change-when">
                  {shiftSummaryWhen(pending.outcome.assignment)}
                </span>
              </li>
            )}
          </ul>
          {pending.outcome.analysis.warnings.length > 0 ? (
            <Findings
              findings={pending.outcome.analysis.warnings}
              tone="warning"
            />
          ) : (
            <p className="muted">
              Those warnings no longer apply. Confirm to save the change.
            </p>
          )}
          <Minimum value={pending.outcome.analysis.source_minimum} source />
        </Confirmation>
      )}
      {lifecycle && (
        <PlanLifecycleDialog
          lifecycle={lifecycle}
          planDetail={planDetail}
          hasDraftNotes={hasDraftNotes}
          isCurrent={isCurrent}
          busy={busy}
          runOperation={runOperation}
          feedback={feedback}
          setFeedback={setFeedback}
          onClose={() => setLifecycle(null)}
          onDeleted={onDeleted}
          onChanged={() => {
            if (lifecycle.kind === "archive") {
              discardNotes();
              focusAfterRender(() => title.current);
            }
            setLifecycle(null);
            planData.reload();
            planChanged();
          }}
        />
      )}
    </>
  );
}
