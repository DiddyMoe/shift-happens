import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  Activity,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router";
import { Finalization } from "../Finalization";
import { displayLocalDate } from "../lib/localDate";
import { setShellContext } from "../lib/shellStatus";
import { rememberedInspectorWidth } from "../lib/theme";
import { usePlanData } from "./usePlanData";
import { useInspectorLayout } from "./useInspectorLayout";
import { LoadError } from "../RecordControls";
import { ScheduleBoard } from "../ScheduleBoard";
import {
  ScheduleOutputActions,
  type OutputDialogKind,
} from "../ScheduleOutput";
import { trapDialogFocus } from "../lib/dialogFocus";
import type { GenerationWarning } from "../lib/generation";
import type { TimeOfDay } from "../lib/employees";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { GapBar } from "../gap/GapBar";
import { useGapFocus } from "../gap/useGapFocus";
import { StampBar } from "../stamps/StampBar";
import { useStamps } from "../stamps/useStamps";
import { TypeItBar } from "../typeIt/TypeItBar";
import { useTypeIt } from "../typeIt/useTypeIt";
import { minutesClock } from "../lib/localTime";
import { timeOfDayOf } from "../lib/timeOfDay";
import { errorText } from "../lib/recordFeedback";
import { notesError } from "../lib/text";
import { announce, announceFeedback, useAnnouncement } from "../lib/announce";
import {
  type Direction,
  type EditorAction,
  type EditorOutcome,
  type RemovedShift,
} from "../lib/scheduleEditor";
import {
  isNoteEdit,
  useAssignmentEdits,
  type EditCommand,
  type EditFeedback,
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
import { callOffLeftOpen, useCallMemory } from "../callOff/calls";
import { DockSplitter } from "./DockSplitter";
import { ConfirmAdd, ConfirmAssign, ConfirmRemove } from "./ConfirmEdit";
import { describeShift } from "./editSentence";
import { IssuesPanel, type IssueView } from "./IssuesPanel";
import { PlanLifecycleDialog, type Lifecycle } from "./PlanLifecycleDialog";
import { useNotesAutosave, useShiftNotes } from "./useShiftNotes";
import { PlanMenu, type PlanMenuExtras } from "./PlanMenu";
import { BoardTopBar } from "./BoardTopBar";
import { BoardViewMenu } from "./BoardViewMenu";
import { HoursBalanceDialog } from "./HoursBalance";
import { ResultBar } from "./ResultBar";
import type { ScheduleTool } from "./ScheduleTools";
import { AvailableBenchDrawer } from "./AvailableBenchDrawer";
import { isTypingTarget } from "../lib/dialogFocus";
import type { BoardFocus } from "./boardFocus";
import { useBoardFocus } from "./useBoardFocus";
import { useBoardPreferences, type BoardView } from "./useBoardPreferences";
import { usePlanShortcuts } from "./usePlanShortcuts";
import { usePinForNotes } from "./usePinForNotes";
import { useTitleFocus } from "./useTitleFocus";
import { useCurrentSelection } from "./useCurrentSelection";
import {
  affectedAssignments,
  provisionalCoverage,
  indexAssignmentIssues,
  settledFindings,
} from "../lib/validation";
import {
  causeNames,
  hasUsableNote,
  OPEN_SHIFTS_CAUSE,
  shiftProblems,
} from "./causes";
import {
  TimeMachineScrubber,
  type EditCheckpoint,
} from "./TimeMachineScrubber";
import { scheduleHours } from "../lib/schedulingPolicy";
import { useAssignFocus } from "./useAssignFocus";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { useIssues } from "./useIssues";

/** `returnTo` for a shift that was opened from the review page. */
const REVIEW = "review";
const initialIssueView: IssueView = { isListed: false, page: 0 };

// Keep note keystrokes and unrelated inspector updates off the board.
// Event handlers still use the latest committed selection and revisions.
const Board = memo(ScheduleBoard);

function useBoardAction<Args extends unknown[], Result>(
  action: (...args: Args) => Result,
) {
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  });
  return useCallback((...args: Args) => current.current(...args), []);
}

function sheetTitle() {
  return document.getElementById("sheet-title");
}
/** The first of these shifts that is on screen. */
function firstCard(ids: Iterable<string>) {
  for (const id of ids) {
    const shift = CSS.escape(id);
    const card = document.querySelector<HTMLElement>(
      `button[data-board-key="shift-${shift}"], .handoff-shell button[data-shift="${shift}"]:enabled`,
    );
    if (card) return card;
  }
  return null;
}

const CallOff = lazy(() =>
  import("./CallOff").then((m) => ({ default: m.CallOff })),
);
const RosterChanges = lazy(() =>
  import("./RosterChanges").then((m) => ({ default: m.RosterChanges })),
);
const ScheduleTools = lazy(() =>
  import("./ScheduleTools").then((m) => ({ default: m.ScheduleTools })),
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
  onEdited: (schedule: Schedule) => void;
  /** The plan no longer exists; the workspace moves on to another. */
  onDeleted: (schedule: Schedule) => void;
  onGenerate: () => void;
  onSwitch: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [callOff, setCallOff] = useState(() =>
    params.get("open") === "calloff"
      ? {
          shift: params.get("assignment") ?? "",
          absent: params.get("absent"),
          // Counts the requests. An open panel starts over for a new one.
          request: 0,
        }
      : !params.has("open") &&
          !params.has("assignment") &&
          callOffLeftOpen(scheduleId)
        ? { shift: "", absent: null, request: 0 }
        : null,
  );
  const [linkedAssignmentId] = useState(() => params.get("assignment"));
  const linked = useRef(linkedAssignmentId);
  /** The linked shift was just added: focus it once it is on the board. */
  const focusLinked = useRef(false);
  const focusAfterRender = useFocusAfterRender();
  const [selectedId, setSelectedId] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [hoverId, setHoverId] = useState("");
  const [chosenId, setChosenId] = useState("");
  function clearCandidate() {
    setChosenId("");
    setHoverId("");
  }
  const {
    noteDrafts,
    hasDraftNotes,
    updateDraft,
    reconcileNotes,
    discardNotes,
  } = useShiftNotes();
  const { busy, run: runOperation } = useWorkspaceOperation(
    scheduleId,
    selectedId,
  );
  const [feedback, setFeedback] = useState<EditFeedback | null>(null);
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
  /** Notes typed in the issues panel and not accepted yet, by `causeKey`. The
   * panel closes and each check replaces its causes, so they live here. */
  const [issueNotes, setIssueNotes] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  /** The finding to go back to, or `REVIEW` for the review page. */
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [isSwapping, setSwapping] = useState(false);
  const [swapPreviewTarget, setSwapPreviewTarget] = useState<Assignment | null>(
    null,
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [checkpoints, setCheckpoints] = useState<readonly EditCheckpoint[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  /** The print preview was opened from the review, so closing it returns there. */
  const [printsReview, setPrintsReview] = useState(false);
  const [showChanges, setShowChanges] = useState<"final" | "published" | null>(
    null,
  );
  const [output, setOutput] = useState<OutputDialogKind | null>(null);
  const [adding, setAdding] = useState<{
    date?: string;
    employeeId?: string;
  } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [dockWidth, setDockWidth] = useState<number | null>(
    rememberedInspectorWidth,
  );
  const [resizingDock, setResizingDock] = useState(false);
  const boardPrefs = useBoardPreferences(linkedAssignmentId !== null);
  /** The dialog opened from the top row, apart from the open schedule's own. */
  const [tool, setTool] = useState<ScheduleTool | "hours" | null>(null);
  // Tools set `boardFocus` through its `setBoardFocus`. The board draws `focus`.
  const {
    focus,
    boardFocus,
    setBoardFocus,
    hasChanged,
    markChanged,
    clearChanged,
  } = useBoardFocus();
  /** The open shift whose board shows who can take it. */
  const [gapId, setGapId] = useState<string | null>(null);
  // The cause that is open in the issues panel. Another tool's stays.
  const lightCause = useCallback(
    (next: BoardFocus | null) =>
      setBoardFocus(
        (shown) => next ?? (shown?.source === "causes" ? null : shown),
      ),
    [setBoardFocus],
  );
  // Highlight the day selected inside the Free staff bench drawer.
  const lightBenchDate = useCallback(
    (date: string | null) =>
      setBoardFocus((shown) =>
        date
          ? { source: "bench", date }
          : shown?.source === "bench"
            ? null
            : shown,
      ),
    [setBoardFocus],
  );

  // `?open=issues` or `?open=calloff` opens the requested tool each time it appears.
  const openParam = params.get("open");
  const [seenOpenParam, setSeenOpenParam] = useState<string | null>(null);
  if (openParam !== seenOpenParam) {
    setSeenOpenParam(openParam);
    if (openParam) setReviewOpen(false);
    if (openParam === "issues") {
      setSheetFor(null);
      setReturnTo(null);
      setIssuesFocus(null);
      setIssueView(initialIssueView);
      setCallOff(null);
      setInspectorMode("issues");
    } else if (openParam === "calloff") {
      setInspectorMode(null);
      requestCallOff(params.get("assignment") ?? "", params.get("absent"));
    }
  }
  function requestCallOff(shift: string, absent: string | null) {
    setCallOff((previous) => ({
      shift,
      absent,
      request: (previous?.request ?? 0) + 1,
    }));
  }

  const { title, titleRef } = useTitleFocus();
  const planData = usePlanData(scheduleId, startRefresh, receiveRows);
  const { detail, loading, error, currentRefresh: candidateRefresh } = planData;
  const {
    pending,
    cancelPending,
    isSavingNote,
    noteSaving,
    failedNotes,
    editFor,
    batchEdit,
    applyDominoChain,
    performSwap,
    replay,
    undoSteps,
    redoSteps,
    addFor,
    remove,
    confirm,
  } = useAssignmentEdits({
    plan: detail,
    runOperation,
    setFeedback,
    onSaved: applyEdit,
    onChanged: markChanged,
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
    const linkedRow = assignments.find((r) => r.id === linkedId);
    if (linkedId && linkedRow) {
      setSelectedId(linkedId);
      if (linkedRow.open_shift) setStepContext("open");
      // Without a card for it, focus stays where the add dialog returned it.
      focusAfterRender(focus ? () => firstCard([linkedId]) : sheetTitle);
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

  const rowIndex = detail?.roster.indexOf(selectedId) ?? -1;
  const row = detail?.roster.rows[rowIndex];
  const removing = removingId ? detail?.roster.get(removingId) : undefined;

  // Redo returns to the same ID. Branches and history eviction remove IDs.
  const historyTotal =
    (detail?.history.undo_count ?? 0) + (detail?.history.redo_count ?? 0);
  if (detail && checkpoints.length) {
    const retained = checkpoints.flatMap((cp) => {
      const pos = detail.history.step_ids.indexOf(cp.id);
      return pos < 0 ? [] : [pos === cp.pos ? cp : { ...cp, pos }];
    });
    if (
      retained.length !== checkpoints.length ||
      retained.some((cp, i) => cp !== checkpoints[i])
    )
      setCheckpoints(retained);
  }
  if (historyOpen && detail && historyTotal === 0) {
    setHistoryOpen(false);
  }
  const historyOtMinutes = useMemo(() => {
    if (!historyOpen || !detail) return 0;
    let ot = 0;
    for (const r of scheduleHours(
      detail.roster,
      detail.policy,
      detail.schedule.start_date,
      detail.schedule.end_date,
    )) {
      ot += r.overtimeMinutes;
    }
    return ot;
  }, [historyOpen, detail]);

  useWindowDraft(
    hasDraftNotes,
    "shift notes for " + (detail?.schedule.name ?? "this schedule"),
  );
  const shiftOpen =
    inspectorMode === "shift" && sheetFor !== null && row?.id === sheetFor;
  // Anything else that opens puts the question away. So does another view, a
  // move to other weeks and an answer, here or elsewhere.
  const asked = gapId && detail?.roster.get(gapId);
  const gapRow =
    asked &&
    asked.open_shift &&
    !asked.locked &&
    detail?.schedule.status === "draft" &&
    !detail.schedule.archived_at &&
    boardPrefs.view === "employees" &&
    boardFocus === null &&
    inspectorMode === null &&
    callOff === null &&
    !reviewOpen
      ? asked
      : null;
  if (gapId && detail && !gapRow) setGapId(null);
  const {
    data: candidates,
    previous: previousCandidates,
    loading: candidateLoading,
    error: candidateError,
  } = useAssignmentCandidates(
    detail?.schedule,
    shiftOpen ? row : gapRow,
    candidateRefresh,
  );
  const shownCandidates = candidates ?? previousCandidates;
  const candidateRead = useMemo(() => {
    if (!shownCandidates || !detail) return null;
    return {
      ...shownCandidates,
      candidates: shownCandidates.candidates.map((c) => ({
        ...c,
        display_name: detail.roster.label(c.employee_id, c.display_name),
      })),
    };
  }, [shownCandidates, detail]);
  // The one order for everyone who could take the shift in question.
  const rankedFor = shiftOpen ? row : gapRow;
  const ranked = useMemo(
    () =>
      candidateRead && rankedFor && detail
        ? rankCandidates(
            candidateRead.candidates.filter(
              (c) => c.employee_id !== rankedFor.assigned_employee_id,
            ),
            rankedFor,
            detail.roster,
            detail.policy,
          )
        : null,
    [candidateRead, rankedFor, detail],
  );
  const savedNotes = row?.notes ?? "";
  const notes =
    row && detail?.schedule.status === "draft" && !detail.schedule.archived_at
      ? (noteDrafts.get(row.id) ?? savedNotes)
      : savedNotes;

  const issues = useIssues(
    scheduleId,
    candidateRefresh !== null,
    detail?.roster.rows.length ?? 0,
    detail !== null && loading,
  );

  const issueDetails = useMemo(
    () => indexAssignmentIssues(issues.result, issues.settled),
    [issues.result, issues.settled],
  );
  const roster = detail?.roster;
  const names = useMemo(() => causeNames(roster), [roster]);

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
  // Each step replaces the sheet. Keep focus on the button that was used.
  function stepFromSheet(delta: -1 | 1) {
    stepShift(delta);
    focusAfterRender(() => {
      const button = document.querySelector<HTMLButtonElement>(
        `.dock-stepper button:${delta < 0 ? "first" : "last"}-of-type`,
      );
      return button && !button.disabled ? button : sheetTitle();
    });
  }
  function selectStep(target: Assignment) {
    clearCandidate();
    setSwapping(false);
    setSelectedId(target.id);
    setSheetFor(target.id);
    setInspectorMode("shift");
  }
  function applyEdit(command: EditCommand, data: EditorOutcome) {
    onEdited(data.schedule);
    if (command.kind === "add") {
      // A new row changes the board's order. Reload, then show the shift.
      setAdding(null);
      clearCandidate();
      setReturnTo(reviewOpen ? REVIEW : null);
      setReviewOpen(false);
      setCallOff(null);
      linked.current = data.assignment.id;
      focusLinked.current = true;
      setSheetFor(data.assignment.id);
      setStepContext("shift");
      setInspectorMode("shift");
      planData.reload();
      return;
    }
    applySaved(command, data);
    // A note can finish saving after the manager opened another shift.
    if (isNoteEdit(command) || stamps.saved(command, data)) return;
    setSelectedId(data.assignment.id);
    if (inspectorMode === "shift") setSheetFor(data.assignment.id);
    if (gapRow?.id === data.assignment.id) {
      // The question is answered. Go on at the shift, now in its row.
      focusAfterRender(() => firstCard([data.assignment.id]) ?? title.current);
      return;
    }
    // The edit can remove the button that made it.
    focusAfterRender(
      () =>
        sheetTitle() ??
        document.getElementById("issues-title") ??
        document.getElementById("bench-title") ??
        firstCard([data.assignment.id]),
      true,
    );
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
    // A note changes nothing about who can work the shift.
    if (!isNoteEdit(command)) clearCandidate();
    planData.applyEdit(command.request.expected_schedule_revision, data);
  }

  function applyRemoval(data: RemovedShift) {
    const removed = data.assignment_id;
    clearChanged();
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
    focusAfterRender(() => sheetTitle() ?? title.current, true);
    planData.reload();
  }

  async function advanceAfterSave(isCurrent: IsCurrent) {
    // A saved edit can resolve other findings, too. Only step to a remaining issue.
    if (effectiveStepNoun === "issue") {
      const updated = await issues.run();
      if (updated && detail && rowIndex >= 0 && isCurrent()) {
        const settled = settledFindings(updated, issues.accepts.accepted);
        const remaining = new Set(
          updated.findings
            .filter(({ id }) => !settled.has(id))
            .flatMap(affectedAssignments),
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
    // The pressed button is gone now, with its sheet or with the candidate.
    focusAfterRender(sheetTitle, true);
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

  // A note saving by itself must not take focus or a click from the top row,
  // so its buttons stay enabled then. See holdForNote.
  const isReviewing =
    reviewOpen &&
    detail?.schedule.status === "draft" &&
    !detail.schedule.archived_at;
  const barDisabled =
    (busy && !noteSaving) || loading || pending !== null || lifecycle !== null;
  const disabled = busy || barDisabled;
  const readOnly =
    !detail ||
    detail.schedule.status !== "draft" ||
    detail.schedule.archived_at !== null;
  const hasIssueNotes = useMemo(
    () => hasUsableNote(issueNotes, issues.result, issues.accepts.accepted),
    [issueNotes, issues.result, issues.accepts.accepted],
  );
  useWindowDraft(
    // Only a schedule that can no longer change has no field for the note.
    hasIssueNotes && (!detail || !readOnly),
    "warning notes for " + (detail?.schedule.name ?? "this schedule"),
  );
  usePinForNotes(hasIssueNotes || hasDraftNotes, pinSchedule);
  const { leaveNote, saveWaitingNote } = useNotesAutosave({
    noteDrafts,
    roster: detail?.roster,
    paused: readOnly || disabled,
    onSave: (target, text) =>
      editFor(target, { kind: "note", notes: text || null }),
  });
  const { moves, pick, chain, isChosen, preview, assignFocus } = useAssignFocus(
    {
      row: shiftOpen ? row : null,
      ranked,
      candidateRead,
      roster: detail?.roster,
      policy: detail?.policy,
      chosenId,
      hoverId,
      swapPreviewTarget,
      isSwapping,
      changed: focus?.changed,
    },
  );
  // A link can request Issues before the roster has loaded. Wait for its
  // actual size before showing the manual-check prompt or opening a modal.
  const issuesOpen = inspectorMode === "issues" && detail !== null;
  const benchOpen =
    inspectorMode === "bench" &&
    detail !== null &&
    !detail.schedule.archived_at;
  // Like the review, it takes the place of the board.
  const callOffOpen =
    callOff !== null && detail !== null && !detail.schedule.archived_at;
  useCallMemory(scheduleId, detail?.roster, callOffOpen);

  // ScheduleBoard draws its grid under this condition too, and the styles size
  // the workspace around the grid.
  const hasGrid =
    detail !== null &&
    detail.roster.rows.length > 0 &&
    (boardPrefs.view === "employees" || boardPrefs.view === "positions");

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
    issuesFocus,
    candidateId: isChosen && pick ? pick.employeeId : "",
    returnTo,
  });

  const plan = detail?.schedule ?? initial;
  const planDetails = useMemo(() => planChoiceDetails(schedules), [schedules]);
  const planDetail = planDetails.get(scheduleId);
  const final =
    plan !== null && plan.status === "final" && plan.archived_at === null;
  const isCurrent =
    current?.kind === "current" && current.schedule.id === scheduleId;

  // Publish active schedule context to the bottom Workspace Status Rail.
  useEffect(() => {
    if (!plan) {
      setShellContext(null);
      return;
    }
    const dates = `${displayLocalDate(plan.start_date)} – ${displayLocalDate(plan.end_date)}`;
    const badge =
      openShifts === null
        ? undefined
        : openShifts > 0
          ? `${openShifts} open`
          : plan.status === "final"
            ? "Final"
            : "All filled";
    const badgeTone =
      openShifts !== null && openShifts > 0
        ? "warn"
        : plan.status === "final"
          ? "ok"
          : "neutral";
    setShellContext({
      label: plan.name,
      detail: `${dates} · ${boardPrefs.horizon.toUpperCase()}`,
      badge,
      tone: badgeTone,
    });
    return () => setShellContext(null);
  }, [plan, openShifts, boardPrefs.horizon]);

  // The shortcut or top row button to run once a note has saved.
  const afterNote = useRef<Direction | "print" | HTMLButtonElement | null>(
    null,
  );
  function stepHistory(direction: Direction) {
    if (barDisabled || readOnly || !detail || isReviewing) return;
    // A note not saved yet is the newest edit. Save it first. Otherwise this
    // would undo an older edit, and saving the note would then clear Redo.
    if (busy || saveWaitingNote()) {
      afterNote.current = direction;
      return;
    }
    const head = detail.history[direction];
    if (!head) return;
    // Undoing an unlock locks the shift again, and so does redoing a lock.
    if (head.action === (direction === "undo" ? "unlock" : "lock")) {
      const target = detail.roster.get(head.assignment_id);
      if (target && unsavedNoteStopsLock([target])) return;
    }
    replay(head);
  }
  function undo() {
    stepHistory("undo");
  }
  function redo() {
    stepHistory("redo");
  }
  function printPlan() {
    if (barDisabled || !detail) return;
    if (busy) afterNote.current = "print";
    else if (isReviewing) printReview();
    else setOutput("print");
  }
  /** The result bar's Undo takes back what its message reports, also while a
   * newer note waits to be saved. */
  function undoReported(steps: number) {
    if (detail?.history.undo?.action === "unlock") {
      const changed = [...(focus?.changed ?? [])];
      const rows = [detail.history.undo.assignment_id, ...changed].flatMap(
        (id) => detail.roster.get(id) ?? [],
      );
      if (unsavedNoteStopsLock(rows)) return;
    }
    undoSteps(steps);
    // The pressed button goes away. Continue at the shift it changed.
    focusAfterRender(() => changedCard() ?? title.current, true);
  }
  /** Finalize, Print and the rest need the saved note, so their click waits. */
  function holdForNote(event: MouseEvent<HTMLElement>) {
    const button =
      busy && noteSaving && event.target instanceof Element
        ? event.target.closest("button")
        : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    afterNote.current = button;
  }
  const runAfterNote = useEffectEvent(() => {
    const next = afterNote.current;
    afterNote.current = null;
    // If the note did not save, leave its message up and change nothing else.
    if (!next || (feedback?.failed && feedback.note)) return;
    if (next === "print") printPlan();
    else if (typeof next === "string") stepHistory(next);
    else next.click();
  });
  useEffect(() => {
    if (!busy) runAfterNote();
  }, [busy]);

  function selectInspectorTab(mode: "shift" | "issues" | "bench") {
    setCallOff(null);
    if (mode === "shift") {
      if (!row) return;
      setSheetFor(row.id);
      // In the new layout the tabs go away once the shift is open.
      focusAfterRender(sheetTitle, true);
    } else if (mode === "issues") {
      clearCandidate();
      if (returnTo) {
        setIssuesFocus(returnTo);
        setReturnTo(null);
      }
      if (issues.status === "idle") void issues.run();
    } else {
      clearCandidate();
      setReturnTo(null);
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

  function showIssues(cause?: string) {
    clearCandidate();
    setCallOff(null);
    setReturnTo(null);
    setIssuesFocus(null);
    setIssueView({ ...initialIssueView, cause });
    setInspectorMode("issues");
    if (issues.status === "idle") void issues.run();
  }
  /** The review takes the place of the board. */
  function openReview() {
    clearCandidate();
    setCallOff(null);
    setReturnTo(null);
    setSheetFor(null);
    setInspectorMode(null);
    setFeedback(null);
    setReviewOpen(true);
    if (issues.status === "idle" || issues.status === "failed")
      void issues.run();
  }
  function printReview() {
    setReviewOpen(false);
    setPrintsReview(true);
    setOutput("print");
  }
  function changeOutput(next: OutputDialogKind | null) {
    setOutput(next);
    if (next || !printsReview) return;
    setPrintsReview(false);
    setReviewOpen(true);
  }
  function toggleIssues() {
    if (isDocked && inspectorMode === "issues") closeInspector();
    else showIssues();
  }

  /** Makes room for a tool that uses the board. */
  function closeTools() {
    clearCandidate();
    setCallOff(null);
    setReviewOpen(false);
    setReturnTo(null);
    setSheetFor(null);
    setInspectorMode(null);
    setBoardFocus(null);
    setGapId(null);
  }
  function openCallOff(shift = "", absent: string | null = null) {
    setFeedback(null);
    setReviewOpen(false);
    setInspectorMode(null);
    requestCallOff(shift, absent);
  }
  function changeView(view: BoardView) {
    setCallOff(null);
    boardPrefs.setView(view);
  }
  function closeCallOff() {
    setCallOff(null);
    // The board was hidden, so go on at the button that opens this.
    focusAfterRender(
      () =>
        document.querySelector<HTMLElement>("[data-call-off]") ?? title.current,
      true,
    );
  }

  function openShift(
    item: Assignment,
    fromIssuesKey: string | null = null,
    employeeId?: string,
    isSwap = false,
  ) {
    // Opening another shift would drop the result of a save that is running.
    if (busy) return;
    setCallOff(null);
    setReviewOpen(false);
    setSwapping(isSwap);
    setHoverId("");
    setChosenId(employeeId ?? "");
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
    boardPrefs.showShifts();
  }

  function openFromIssues(
    focusKey: string,
    assignmentId: string,
    employeeId?: string,
    isSwap?: boolean,
  ) {
    const target = detail?.roster.get(assignmentId);
    if (!target || busy) return;
    openShift(target, focusKey, employeeId, isSwap);
    // The pressed button goes away with the list it was in.
    focusAfterRender(sheetTitle, true);
    // From the open shifts, Next and Assign & next stay with open shifts.
    if (target.open_shift && !focusKey.startsWith("minimum:"))
      setStepContext("open");
  }

  function jumpToIssue(
    kind: "error" | "warning" | "any" | "open",
    fromIssuesKey: string | null = null,
  ) {
    if (!detail || busy) return;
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
      openShift(target, fromIssuesKey);
      if (kind !== "any") setStepContext(kind === "open" ? "open" : "issue");
      return;
    }
    // No shift matches, so list what was asked for.
    showIssues(kind === "open" ? OPEN_SHIFTS_CAUSE : undefined);
  }
  // A link to a shift of the schedule that is already open, for example from
  // Compare drafts. ScheduleWorkspace then takes the shift out of the address.
  const linkParam = openParam === null ? params.get("assignment") : null;
  const [seenLink, setSeenLink] = useState(linkParam);
  if (linkParam !== seenLink) {
    setSeenLink(linkParam);
    const target = linkParam && detail?.roster.get(linkParam);
    if (target) {
      setTool(null);
      openShift(target);
    }
  }
  /** What stands against them was on screen, so it is not asked about again. */
  function assignShown(
    target: Assignment,
    { employeeId, candidate }: RankedCandidate,
    openNext = false,
  ) {
    editFor(
      target,
      { kind: "assign", employee_id: employeeId },
      openNext,
      candidate.warnings.map((w) => w.warning_id),
    );
  }

  function closeInspector() {
    clearCandidate();
    if (callOffOpen) {
      closeCallOff();
      return;
    }
    if (returnTo === REVIEW) {
      openReview();
      return;
    }
    if (returnTo) {
      setIssuesFocus(returnTo);
      setReturnTo(null);
      setInspectorMode("issues");
      return;
    }
    const hadFocus = inspector.current?.contains(document.activeElement);
    setSheetFor(null);
    setInspectorMode(null);
    // The button that opened it can be gone, as with the bar of the gap view.
    if (shiftOpen && selectedId)
      focusAfterRender(() => firstCard([selectedId]) ?? title.current, true);
    else if (hadFocus)
      focusAfterRender(
        () => (issuesOpen ? issuesButton.current : null) ?? title.current,
        true,
      );
  }

  /** Unconditionally closes the docked right inspector (used by dock ✕ button). */
  function dismissInspector() {
    clearCandidate();
    const hadFocus = inspector.current?.contains(document.activeElement);
    setReturnTo(null);
    setSheetFor(null);
    setInspectorMode(null);
    if (shiftOpen && selectedId)
      focusAfterRender(() => firstCard([selectedId]) ?? title.current, true);
    else if (hadFocus)
      focusAfterRender(
        () => (issuesOpen ? issuesButton.current : null) ?? title.current,
        true,
      );
  }

  const stampsBoard =
    readOnly ||
    isReviewing ||
    callOffOpen ||
    boardPrefs.view !== "employees" ||
    (!hasGrid && detail.roster.rows.length > 0)
      ? null
      : "new";
  const otherTool =
    inspectorMode !== null ||
    callOff !== null ||
    reviewOpen ||
    gapRow !== null ||
    adding !== null ||
    lifecycle !== null ||
    output !== null ||
    showChanges !== null ||
    tool !== null;
  const typeIt = useTypeIt({
    scheduleId,
    isLoaded: detail !== null,
    offered:
      detail !== null &&
      detail.roster.rows.length > 0 &&
      !isReviewing &&
      !callOffOpen,
    interrupted: otherTool,
    onStart: closeTools,
    focusAfterRender,
    title,
  });
  const stamps = useStamps({
    plan: detail,
    board: stampsBoard,
    interrupted: otherTool || typeIt.isOpen,
    busy: disabled,
    refresh: candidateRefresh,
    boardFocus,
    setBoardFocus,
    setFeedback,
    focusAfterRender,
    title,
    onStart: () => {
      typeIt.end();
      closeTools();
    },
    onShowDay: () => setFocusRequest((request) => request + 1),
    onPlace: (shift, employeeId, shown) =>
      editFor(shift, { kind: "assign", employee_id: employeeId }, false, shown),
  });
  const toggleStamps = useBoardAction(() => stamps.toggle());

  usePlanShortcuts({
    canDismiss:
      typeIt.isOpen ||
      stamps.isOn ||
      historyOpen ||
      ((callOffOpen || (isDocked && !!inspectorMode)) && !busy),
    closeInspector: typeIt.isOpen
      ? typeIt.leave
      : stamps.isOn
        ? stamps.finish
        : historyOpen
          ? () => setHistoryOpen(false)
          : closeInspector,
    clearResult: gapRow
      ? stopAsking
      : !isReviewing && (hasChanged || feedback)
        ? () => {
            clearChanged();
            setFeedback(null);
          }
        : null,
    undoInSheet: shiftOpen && !isDocked,
    print: printPlan,
    undo,
    redo,
  });

  const toggleBench = useCallback(() => {
    // F also works inside the panel that it replaces or closes.
    if (inspector.current?.contains(document.activeElement))
      focusAfterRender(
        () => document.getElementById("bench-title") ?? title.current,
        true,
      );
    setCallOff(null);
    clearCandidate();
    setReturnTo(null);
    setInspectorMode((mode) => (mode === "bench" ? null : "bench"));
  }, [focusAfterRender, inspector, title]);

  const [recentLog, setRecentLog] = useState<
    readonly { action: string; time: string }[]
  >([]);
  // The Add shift dialog and the modal Issues and Free staff drawers cover the
  // result bar, so they show and announce the message themselves.
  const feedbackInPanel =
    adding !== null || ((benchOpen || issuesOpen) && !isDocked);

  // Record every non-error board feedback message into the session Undo history log
  const lastLoggedRef = useRef<EditFeedback | null>(null);
  useEffect(() => {
    if (!feedback || feedback.failed || !feedback.message) return;
    if (feedback === lastLoggedRef.current) return;
    lastLoggedRef.current = feedback;
    const now = new Date();
    const time = minutesClock(now.getHours() * 60 + now.getMinutes()).replace(
      ":",
      "",
    );
    setRecentLog((prev) =>
      [{ action: feedback.message, time }, ...prev].slice(0, 12),
    );
  }, [feedback]);

  // Announce each new message once. A panel that shows the message also
  // announces it, and the details dialog does the same for its own errors; the
  // result bar only shows it.
  const announcedFeedback = useRef<EditFeedback | null>(null);
  useEffect(() => {
    if (!feedback || announcedFeedback.current === feedback) return;
    announcedFeedback.current = feedback;
    const shownElsewhere =
      feedbackInPanel || (lifecycle?.kind === "details" && feedback.failed);
    if (shownElsewhere) return;
    announceFeedback(feedback);
    if (feedback.then) announce(feedback.then);
  }, [feedback, feedbackInPanel, lifecycle]);

  // The shift sheet covers the board in a narrow window and holds the bar then.
  const barInSheet = shiftOpen && !isDocked;
  const dismissFeedback = useCallback(() => setFeedback(null), []);
  const resultBar = feedback && (
    <ResultBar
      feedback={feedback}
      then={stamps.isOn ? feedback.then : undefined}
      inSheet={barInSheet}
      hidden={feedbackInPanel}
      busy={disabled}
      canUndo={
        !readOnly &&
        detail.history.undo !== null &&
        (feedback.undoSteps ?? 0) <= detail.history.undo_count
      }
      onUndo={undoReported}
      onReload={() => {
        reload();
        onPlansChanged();
        focusAfterRender(() => title.current, true);
      }}
      onTimeout={dismissFeedback}
      onDismiss={() => {
        dismissFeedback();
        focusAfterRender(
          () => (barInSheet ? sheetTitle() : title.current),
          true,
        );
      }}
    />
  );
  function changedCard() {
    return barInSheet ? sheetTitle() : firstCard(focus?.changed ?? []);
  }

  // Toggle Available Bench inspector tab with single key 'F'
  const canOpenBench = detail !== null && !detail.schedule.archived_at;
  useEffect(() => {
    if (!canOpenBench || isReviewing || callOffOpen) return;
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
  }, [canOpenBench, isReviewing, callOffOpen, toggleBench]);

  const scheduleDates = useMemo(() => {
    if (!detail) return [] as string[];
    const set = new Set<string>();
    for (const r of detail.roster.rows) set.add(r.schedule_date);
    return [...set].sort();
  }, [detail]);

  const result = issues.result;
  const { toFix = 0, toCheck = 0, open: openLeft = 0 } = issues.counts ?? {};
  const issuesLeft = toFix + toCheck + openLeft;
  function commandBar(finalizeButton: ReactNode) {
    if (!plan) return null;
    const menu = (extras?: PlanMenuExtras) => (
      <PlanMenu
        schedule={plan}
        extras={extras}
        isCurrent={isCurrent}
        canDelete={detail !== null && canDeleteSchedule(detail.schedule)}
        disabled={barDisabled || selection.busy || !detail}
        onGenerate={onGenerate}
        onRebuild={() => setParams({ open: "generate", id: scheduleId })}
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
    );
    const reopenButton = final && (
      <button
        type="button"
        className="btn btn-sm"
        disabled={barDisabled || !detail}
        onClick={() => setLifecycle({ kind: "reopen", schedule: plan })}
      >
        Reopen as draft…
      </button>
    );
    const outputActions = detail && (
      <ScheduleOutputActions
        unsavedNotes={noteDrafts.size}
        schedule={plan}
        onReload={() => {
          setOutput(null);
          setPrintsReview(false);
          reload();
          onPlansChanged();
        }}
        weekStart={detail.policy.workweekStart}
        disabled={barDisabled}
        open={output}
        onOpenChange={changeOutput}
        compact={!final}
        dialogsOnly
        primary={final ? "print" : undefined}
      />
    );
    return (
      <BoardTopBar
        ref={titleRef}
        plan={plan}
        schedules={schedules}
        details={planDetails}
        currentId={current?.kind === "current" ? current.schedule.id : null}
        kind={kind}
        onSwitch={onSwitch}
        onGenerate={onGenerate}
        onImport={() => setTool("import")}
        view={
          detail ? { value: boardPrefs.view, onChange: changeView } : undefined
        }
        viewMenu={
          detail &&
          (boardPrefs.view === "employees" ||
            boardPrefs.view === "positions") ? (
            <BoardViewMenu
              preferences={boardPrefs}
              stamping={stamps.isOn}
              onToggleStamps={stampsBoard ? toggleStamps : undefined}
            />
          ) : undefined
        }
        history={
          detail && !readOnly
            ? {
                state: detail.history,
                recentLog,
                disabled: barDisabled,
                undo,
                redo,
                onOpenTimeline: () => {
                  if (historyTotal > 0) setHistoryOpen((o) => !o);
                },
              }
            : undefined
        }
        callOff={
          detail && !detail.schedule.archived_at
            ? {
                open: callOffOpen,
                onClick: toggleCallOffFromBoard,
              }
            : undefined
        }
        status={{
          ref: issuesButton,
          openCount: openShifts,
          isEmpty: detail?.roster.rows.length === 0,
          check: issues.status,
          counts: issues.counts,
          result,
          disabled: !detail || loading,
          isDocked,
          issuesOpen,
          onNextOpen: () => jumpToIssue("open"),
          onIssues: toggleIssues,
        }}
        onClickCapture={holdForNote}
      >
        {reopenButton}
        {final && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={barDisabled || !detail}
            aria-keyshortcuts="Control+P"
            onClick={() => setOutput("print")}
          >
            Print…
          </button>
        )}
        {finalizeButton}
        {menu({
          onPrint: () => setOutput("print"),
          onExport: () => setOutput("export"),
          onFreeStaff: canOpenBench ? toggleBench : undefined,
          onHoursBalance: () => setTool("hours"),
          onCompare: () => setTool("compare"),
          onCopyWeek: () => setTool("copy"),
        })}
        {outputActions}
      </BoardTopBar>
    );
  }

  const issuesContent = issuesOpen && (
    <IssuesPanel
      schedule={detail?.schedule ?? null}
      roster={detail?.roster}
      policy={detail?.policy}
      returnFocus={issuesFocus}
      view={issueView}
      onViewChange={changeIssueView}
      typedNotes={issueNotes}
      onTypedNotesChange={setIssueNotes}
      docked={isDocked}
      dialogRef={issuesDialog}
      canClose={!isDocked}
      issues={issues}
      onBoardFocus={lightCause}
      onOpenAssignment={openFromIssues}
      onQuickAssign={
        !readOnly
          ? (item, employeeId) =>
              editFor(item, { kind: "assign", employee_id: employeeId })
          : undefined
      }
      disabled={disabled}
      feedback={isDocked ? null : feedback}
      busy={busy}
      onReload={reload}
      onClose={() => {
        if (!issuesOpen) return;
        setInspectorMode(null);
        if (
          isDocked ||
          !document.activeElement ||
          document.activeElement === document.body
        )
          issuesButton.current?.focus();
      }}
    />
  );

  const shiftContent = shiftOpen && row && detail && (
    <AssignmentSheet
      key={row.id}
      row={row}
      isSwapping={isSwapping}
      onSwapping={setSwapping}
      problems={shiftProblems(issues.result, issues.settled, row.id, names)}
      savedNotes={savedNotes}
      readOnly={readOnly}
      disabled={disabled}
      busy={busy}
      candidateRead={candidateRead}
      candidateLoading={candidateLoading}
      candidateError={candidateError}
      ranked={ranked}
      moves={moves}
      pick={pick}
      chain={chain}
      isChosen={isChosen}
      onPick={(id) => {
        setHoverId("");
        setChosenId(id);
      }}
      onPreview={setHoverId}
      onAssign={(person, openNext) => assignShown(row, person, openNext)}
      onCallOff={
        detail.schedule.archived_at
          ? undefined
          : () => openCallOff(row.id, row.assigned_employee_id)
      }
      onNextOpen={
        detail.roster.openRows.length
          ? () => {
              // Keeps the way back to the review or the checks.
              jumpToIssue("open", returnTo);
              focusAfterRender(sheetTitle, true);
            }
          : undefined
      }
      roster={detail.roster}
      policy={detail.policy}
      notes={notes}
      notesDisabled={loading || pending !== null || lifecycle !== null}
      onNotesChange={(text) =>
        updateDraft(
          row.id,
          // While a note saves, the saved text is about to change.
          text.trim() === savedNotes.trim() && !isSavingNote(row.id)
            ? undefined
            : text,
        )
      }
      onNotesBlur={(to) => leaveNote(row.id, to)}
      resultBar={barInSheet ? resultBar : null}
      noteFailed={failedNotes.get(row.id) === notes}
      onEdit={edit}
      onRemove={() => setRemovingId(row.id)}
      onReload={reload}
      backLabel={
        returnTo === REVIEW
          ? "Back to review"
          : returnTo
            ? "Back to checks"
            : undefined
      }
      hideClose={isDocked && !returnTo}
      onClose={isDocked ? closeInspector : () => sheet.current?.close()}
      generationWarnings={generationWarnings}
      onSwap={(other, shown) => {
        setSwapPreviewTarget(null);
        performSwap(row, other, shown);
      }}
      onPreviewSwap={setSwapPreviewTarget}
      onApplyDomino={(chain) =>
        applyDominoChain(
          row,
          chain.empAId,
          chain.shiftA,
          chain.empBId,
          // What the row says about the second person. That the first one
          // falls short after giving up that shift is not said there.
          chain.cover.candidate.warnings
            .map((w) => w.code)
            .filter((c) => c !== "source_employee_minimum_shortfall_worsened"),
        )
      }
      onPrevShift={canStep ? () => stepFromSheet(-1) : undefined}
      onNextShift={canStep ? () => stepFromSheet(1) : undefined}
      shiftIndexLabel={
        stepIdx >= 0 ? `${stepIdx + 1} of ${stepPool.length}` : undefined
      }
      stepNoun={effectiveStepNoun}
    />
  );
  const benchContent = benchOpen && detail && (
    <AvailableBenchDrawer
      roster={detail.roster}
      policy={detail.policy}
      schedule={detail.schedule}
      refresh={candidateRefresh}
      dates={scheduleDates}
      initialDate={
        row?.schedule_date ?? scheduleDates[0] ?? detail.schedule.start_date
      }
      readOnly={readOnly}
      disabled={disabled}
      docked={isDocked}
      feedback={isDocked ? null : feedback}
      busy={busy}
      onReload={reload}
      onAssign={(slot, empId) =>
        editFor(slot, { kind: "assign", employee_id: empId })
      }
      onInspectSlot={(slot, empId) => openShift(slot, null, empId)}
      onDateHighlight={isDocked ? lightBenchDate : undefined}
      onClose={() =>
        isDocked ? setInspectorMode(null) : benchDialog.current?.close()
      }
    />
  );

  function askWho(item: Assignment) {
    if (busy) return;
    closeTools();
    setGapId(item.id);
    // The open card goes away with its row.
    focusAfterRender(() => document.getElementById("gap-title"));
  }
  function stopAsking() {
    setGapId(null);
    const id = gapRow?.id;
    if (id) focusAfterRender(() => firstCard([id]) ?? title.current);
  }
  const openNear = (date: string, period: TimeOfDay) =>
    detail?.roster.openRows.filter(
      (a) => a.schedule_date === date && timeOfDayOf(a) === period,
    ) ?? [];
  // The bottom rows' "3 open" buttons. The same one again goes back.
  const openGap = useBoardAction((date: string, period: TimeOfDay) => {
    const near = openNear(date, period);
    const [first] = near;
    if (!first || busy) return;
    const free = near.find((a) => !a.locked);
    if (gapRow && near.includes(gapRow)) {
      setGapId(null);
      // Some week views show these buttons only while the question is open.
      const key = `band-${period}-${date}`;
      focusAfterRender(
        () =>
          document.querySelector<HTMLElement>(`[data-board-key="${key}"]`) ??
          firstCard([gapRow.id]) ??
          title.current,
      );
    } else if (!readOnly && free) askWho(free);
    else openShift(first);
  });
  const closeGap = useBoardAction(() => setGapId(null));
  // Another tool can take the yellow bar away while it holds the focus.
  const wasAsking = useRef(false);
  useEffect(() => {
    if (
      wasAsking.current &&
      !gapRow &&
      document.activeElement === document.body
    )
      (document.getElementById("bench-title") ?? title.current)?.focus();
    wasAsking.current = gapRow !== null;
  }, [gapRow, title]);
  const takeGap = useBoardAction((person: RankedCandidate) => {
    if (gapRow) assignShown(gapRow, person);
  });
  const gapFocus = useGapFocus({
    row: gapRow,
    ranked,
    roster: detail?.roster,
    disabled: disabled || candidateLoading,
    onAssign: takeGap,
  });
  const jumpFromBoard = useBoardAction(jumpToIssue);
  const reviewedCandidates = useBoardAction(() => candidates);
  const selectFromBoard = useBoardAction((item: Assignment) => {
    if (stamps.pick(item.id)) return;
    if (
      boardPrefs.view === "employees" &&
      item.open_shift &&
      !item.locked &&
      !readOnly
    )
      askWho(item);
    else openShift(item);
  });
  const quickAssign = useBoardAction((item: Assignment, employeeId: string) =>
    editFor(item, { kind: "assign", employee_id: employeeId }),
  );
  const quickOpen = useBoardAction((item: Assignment) =>
    editFor(item, { kind: "open" }),
  );
  // A locked shift cannot save its note, so an unsaved note would be stuck.
  function unsavedNoteStopsLock(targets: readonly Assignment[]) {
    const item = targets.find((a) => !a.locked && noteDrafts.has(a.id));
    if (!item || !detail) return false;
    const note = `The note on ${describeShift(item, detail)}`;
    setFeedback((previous) => ({
      stale: false,
      // If the note failed to save, keep offering the reload it needs.
      ...(previous?.note ? previous : null),
      message: notesError(noteDrafts.get(item.id) ?? "")
        ? `Nothing was locked. ${note} is too long to save. Shorten it first.`
        : `Nothing was locked. ${note} isn’t saved yet. Try again once it saves.`,
      failed: true,
      // Saving the note replaces this message.
      note: true,
    }));
    return true;
  }
  const toggleLock = useBoardAction((item: Assignment) => {
    if (!unsavedNoteStopsLock([item]))
      editFor(item, { kind: item.locked ? "unlock" : "lock" });
  });
  const batchFromBoard = useBoardAction(
    (...[targets, kind]: Parameters<typeof batchEdit>) => {
      if (kind !== "lock" || !unsavedNoteStopsLock(targets))
        batchEdit(targets, kind);
      // The board's bar closes with the pressed button.
      focusAfterRender(
        () => firstCard(targets.map(({ id }) => id)) ?? title.current,
        true,
      );
    },
  );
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
  const removeFromBoard = useBoardAction((item: Assignment) =>
    setRemovingId(item.id),
  );
  const toggleCallOffFromBoard = useBoardAction(() => {
    if (callOffOpen) closeCallOff();
    else openCallOff();
  });
  const callOffElement = callOffOpen && detail && (
    <Suspense fallback={<p className="status-line">Loading the call-off…</p>}>
      <CallOff
        key={callOff.request}
        candidateRefresh={candidateRefresh}
        initialShift={callOff.shift}
        expectedEmployee={callOff.absent}
        roster={detail.roster}
        schedules={schedules}
        schedule={detail.schedule}
        policy={detail.policy}
        busy={disabled}
        onEdit={(row, action, shown, window) =>
          editFor(row, action, false, shown, window)
        }
        onApplyDomino={(targetRow, chain, window) =>
          applyDominoChain(
            targetRow,
            chain.empAId,
            chain.shiftA,
            chain.empBId,
            chain.cover.candidate.warnings
              .map((w) => w.code)
              .filter(
                (c) => c !== "source_employee_minimum_shortfall_worsened",
              ),
            window,
          )
        }
        onReload={reload}
        onClose={closeCallOff}
        onReview={(a) => {
          openShift(a);
          focusAfterRender(sheetTitle, true);
        }}
        onReopen={() =>
          setLifecycle({ kind: "reopen", schedule: detail.schedule })
        }
      />
    </Suspense>
  );

  useAnnouncement(loading && !detail && !error ? "Loading schedule…" : null);

  // The yellow bar of the tool that is in use, between the top row and the board.
  const toolBar: ReactNode = gapRow ? (
    <GapBar
      row={gapRow}
      others={openNear(gapRow.schedule_date, timeOfDayOf(gapRow)).filter(
        (a) => a !== gapRow && !a.locked,
      )}
      ranked={ranked}
      error={candidateError}
      onRetry={reload}
      onChoose={askWho}
      onList={() => {
        openShift(gapRow);
        focusAfterRender(sheetTitle);
      }}
      onClose={stopAsking}
    />
  ) : stamps.isOn && detail ? (
    <StampBar
      stamps={stamps}
      roster={detail.roster}
      onWhy={(shift) => {
        openShift(shift);
        focusAfterRender(sheetTitle);
      }}
      onRetry={reload}
    />
  ) : typeIt.isOpen && detail ? (
    <TypeItBar
      plan={detail}
      schedules={schedules}
      view={boardPrefs.view}
      busy={disabled}
      refresh={candidateRefresh}
      ref={typeIt.bar}
      field={typeIt.field}
      edits={{ editFor, batchEdit, performSwap, undoSteps }}
      runOperation={runOperation}
      setBoardFocus={setBoardFocus}
      setFeedback={setFeedback}
      onStep={stepHistory}
      onReload={reload}
      onView={changeView}
      onCallOff={openCallOff}
      onFound={typeIt.finish}
      onClose={typeIt.close}
    />
  ) : null;

  return (
    <>
      {tool === "hours"
        ? detail && (
            <HoursBalanceDialog
              roster={detail.roster}
              policy={detail.policy}
              scheduleStart={detail.schedule.start_date}
              scheduleEnd={detail.schedule.end_date}
              onSelectShift={(shift, employeeId) =>
                openShift(shift, null, employeeId)
              }
              onClose={() => setTool(null)}
            />
          )
        : tool && (
            <Suspense fallback={<p className="status-line">Loading…</p>}>
              <ScheduleTools
                tool={tool}
                openId={scheduleId}
                onCreated={onPlansChanged}
                onChanged={(id) => {
                  if (id === scheduleId) reload();
                  onPlansChanged();
                }}
                onClose={() => setTool(null)}
              />
            </Suspense>
          )}
      {showChanges && detail && (
        <Suspense fallback={<p className="status-line">Loading changes…</p>}>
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
          disabled={barDisabled}
          roster={detail.roster}
          issues={issues}
          pinSchedule={pinSchedule}
          isReviewing={isReviewing}
          onReview={openReview}
          onLeaveReview={() => setReviewOpen(false)}
          onOpenAssignment={(id, isSwap) => {
            openFromIssues(REVIEW, id, undefined, isSwap);
            focusAfterRender(() => sheetTitle() ?? title.current);
          }}
          onQuickAssign={(assignmentId, employeeId) => {
            const target = detail.roster.get(assignmentId);
            if (target) quickAssign(target, employeeId);
          }}
          onAddShift={() => {
            setFeedback(null);
            setAdding({});
          }}
          onOpenPrintPreview={printReview}
          resultBar={isReviewing ? resultBar : null}
          onChanged={(schedule, historyUnavailable) => {
            setReviewOpen(false);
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
            focusAfterRender(() => title.current);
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

      {!barInSheet && !isReviewing && resultBar}

      {loading && !detail && !error && (
        <p className="status-line">Loading schedule…</p>
      )}
      {error && <LoadError message={error} onRetry={reload} />}

      {toolBar && <div className="ws-tool-bar">{toolBar}</div>}
      {historyOpen &&
        detail &&
        !readOnly &&
        !isReviewing &&
        !callOffOpen &&
        historyTotal > 0 && (
          <TimeMachineScrubber
            history={detail.history}
            recentLog={recentLog}
            checkpoints={checkpoints}
            openCount={detail.roster.openRows.length}
            otMinutes={historyOtMinutes}
            disabled={barDisabled}
            onAddCheckpoint={(cp) =>
              setCheckpoints((prev) => [
                ...prev.filter((c) => c.id !== cp.id),
                cp,
              ])
            }
            onStep={undoSteps}
            onRedoSteps={redoSteps}
            onUndo={undo}
            onRedo={redo}
            onClose={() => setHistoryOpen(false)}
          />
        )}
      {callOffElement}

      {detail && (
        // Hidden, not removed: the board keeps its place and loses its shortcuts.
        <Activity mode={isReviewing || callOffOpen ? "hidden" : "visible"}>
          <div
            className={`ws-dock-shell${hasGrid ? " has-grid" : ""}${dockedOpen ? " has-dock" : ""}${resizingDock ? " is-resizing-dock" : ""}`}
            style={
              dockedOpen && dockWidth !== null
                ? ({ "--dock-width": `${dockWidth}px` } as React.CSSProperties)
                : undefined
            }
          >
            <div className={`ws-dock-main${hasGrid ? " has-grid" : ""}`}>
              {detail.history.unavailable && (
                <p className="notice notice-error">
                  Undo and redo aren&rsquo;t available right now. Your saved
                  changes are safe.
                </p>
              )}
              {detail.besideError && (
                <LoadError
                  message={`The schedules beside this one could not be read. A rest that is too short at its first or last day may not show. ${detail.besideError}`}
                  onRetry={reload}
                />
              )}
              {detail.roster.rows.length > 0 ? (
                <Board
                  preferences={boardPrefs}
                  schedules={schedules}
                  schedule={detail.schedule}
                  candidateRefresh={candidateRefresh}
                  reviewedCandidates={reviewedCandidates}
                  roster={detail.roster}
                  besideFailed={detail.besideError !== ""}
                  policy={detail.policy}
                  selectedId={shiftOpen ? selectedId : ""}
                  focusRequest={focusRequest}
                  focusShift={(shiftOpen ? row : stamps.shift) ?? undefined}
                  focus={gapFocus ?? assignFocus ?? focus}
                  onOpenGap={openGap}
                  onGapHidden={closeGap}
                  reassignmentPreview={preview}
                  inspectorOpen={dockedOpen}
                  onJumpToNextIssue={jumpFromBoard}
                  issueDetails={result ? issueDetails : undefined}
                  coverageNotice={
                    issues.status === "checking"
                      ? "Checking rules… These counts may change."
                      : provisionalCoverage(result)
                        ? "These counts may be too high. The schedule check says why."
                        : undefined
                  }
                  readOnly={readOnly}
                  disabled={disabled}
                  label={`${detail.schedule.name} shifts`}
                  onSelect={selectFromBoard}
                  onQuickAssign={quickAssign}
                  stamping={stamps.isOn}
                  onToggleStamps={stampsBoard ? toggleStamps : undefined}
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
                  onOpenHours={() => setTool("hours")}
                  onOpenTypeIt={() => typeIt.open()}
                  historyOpen={historyOpen}
                  historyCount={
                    detail.history.undo_count + detail.history.redo_count
                  }
                  onToggleHistory={
                    !readOnly
                      ? () => setHistoryOpen((open) => !open)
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
                      New schedule…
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
                <DockSplitter
                  inspector={inspector}
                  width={dockWidth}
                  onWidth={setDockWidth}
                  onResizing={setResizingDock}
                />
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
                      {issuesLeft > 0 ? ` (${issuesLeft})` : ""}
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
                    <button
                      type="button"
                      className="btn btn-quiet btn-sm"
                      onClick={dismissInspector}
                      aria-label="Close inspector"
                      title="Close inspector"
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
              </aside>
            )}
          </div>
        </Activity>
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
          feedback={feedback}
          onReload={reload}
          onClose={() => {
            setAdding(null);
            setFeedback(null);
          }}
          onAdd={addFor}
        />
      )}
      {pending?.kind === "add" && detail && (
        <ConfirmAdd
          pending={pending}
          plan={detail}
          hasUndo={detail.history.undo !== null}
          busy={busy}
          onConfirm={confirm}
          onCancel={cancelPending}
        />
      )}
      {pending && pending.kind !== "add" && detail && (
        <ConfirmAssign
          pending={pending}
          plan={detail}
          busy={busy}
          onConfirm={confirm}
          onCancel={cancelPending}
        />
      )}
      {removing && detail && !readOnly && (
        <ConfirmRemove
          shift={removing}
          plan={detail}
          hasUndo={detail.history.undo !== null}
          busy={busy}
          onConfirm={() => {
            setRemovingId(null);
            remove(removing);
          }}
          onCancel={() => setRemovingId(null)}
        />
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
            if (lifecycle.kind === "archive") discardNotes();
            // Archiving or reopening removes the button that started it. That
            // can be the one in the call-off, which stays open.
            if (lifecycle.kind !== "details")
              focusAfterRender(
                () =>
                  document.querySelector<HTMLElement>(".call-off h2") ??
                  title.current,
              );
            setLifecycle(null);
            planData.reload();
            planChanged();
          }}
        />
      )}
    </>
  );
}
