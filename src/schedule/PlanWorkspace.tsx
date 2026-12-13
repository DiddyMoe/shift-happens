import {
  lazy,
  Suspense,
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
import { useOutsideClick } from "../hooks/useOutsideClick";
import { MenuChevron } from "../Popover";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import {
  ScheduleBoard,
  type BoardIssueDetail,
  type ReassignmentPreview,
} from "../ScheduleBoard";
import {
  ScheduleOutputActions,
  type OutputDialogKind,
} from "../ScheduleOutput";
import { employeeLabel } from "../lib/board";
import { trapDialogFocus } from "../lib/dialogFocus";
import { listEmployees, type Employee } from "../lib/employees";
import type { GenerationWarning } from "../lib/generation";
import {
  readCommandResult,
  unreachableResult,
  type CommandResult,
} from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import { displayLocalDateTime } from "../lib/localDateTime";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";
import {
  editAssignment,
  getCandidates,
  getHistory,
  replayAssignment,
  swapAssignments,
  type ActionRequest,
  type Candidates,
  type EditorAction,
  type EditorOutcome,
  type Head,
  type HistoryState,
  type ReplayRequest,
  type SwapRequest,
} from "../lib/scheduleEditor";
import {
  archiveSchedule,
  canDeleteSchedule,
  deleteSchedule,
  getSchedule,
  listAssignments,
  reopenSchedule,
  updateSchedule,
  type Assignment,
  type CurrentSchedule,
  type Schedule,
  type ScheduleDeletion,
} from "../lib/schedules";
import { useSchedulingPolicy } from "../lib/schedulingPolicy";
import { AssignmentSheet, Findings, Minimum } from "./AssignmentSheet";
import { IssuesPanel } from "./IssuesPanel";
import { PlanDetailsDialog } from "./PlanDetailsDialog";
import { PlanMenu } from "./PlanMenu";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import { useCurrentSelection } from "./useCurrentSelection";
import { validationCodeLabel } from "../lib/validation";
import { useIssues } from "./useIssues";

type Pending =
  | { kind: "edit"; request: ActionRequest; outcome: EditorOutcome }
  | { kind: "swap"; request: SwapRequest; outcome: EditorOutcome }
  | { kind: "replay"; request: ReplayRequest; outcome: EditorOutcome };
type Lifecycle =
  | { kind: "archive" | "reopen" | "details"; schedule: Schedule }
  | { kind: "delete"; schedule: Schedule; preview: ScheduleDeletion };

const CallOff = lazy(() =>
  import("./CallOff").then((m) => ({ default: m.CallOff })),
);
const RosterChanges = lazy(() =>
  import("./RosterChanges").then((m) => ({ default: m.RosterChanges })),
);

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** Tracks whether viewport is wide enough (>= 1080px) for the Docked Right Inspector. */
function useDockedViewport(): boolean {
  const [docked, setDocked] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1080px)").matches
      : true,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1080px)");
    const listener = (e: MediaQueryListEvent) => setDocked(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);
  return docked;
}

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
  } | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [candidateSnapshot, setCandidateRead] = useState<Candidates | null>(
    null,
  );
  const [hoverId, setHoverId] = useState("");
  const [candidateId, setCandidateId] = useState("");
  function clearCandidate() {
    setCandidateId("");
    setHoverId("");
  }
  // This workspace is keyed by schedule. Stepping away from a shift should
  // preserve its draft without writing it to the schedule.
  const [noteDrafts, setNoteDrafts] = useState(() => new Map<string, string>());
  function updateDraft(id: string, text?: string) {
    setNoteDrafts((previous) => {
      const next = new Map(previous);
      if (text === undefined) next.delete(id);
      else next.set(id, text);
      return next;
    });
  }
  const [loading, setLoading] = useState(true);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [candidateError, setCandidateError] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);

  // Inspector mode: null (closed), "shift" (assignment editor), or "issues".
  const [inspectorMode, setInspectorMode] = useState<"shift" | "issues" | null>(
    () => (linkedAssignmentId && callOff === null ? "shift" : null),
  );
  const [sheetFor, setSheetFor] = useState<string | null>(linkedAssignmentId);
  const [stepContext, setStepContext] = useState<"open" | "issue" | "shift">(
    "shift",
  );
  const [issuesFocus, setIssuesFocus] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const [output, setOutput] = useState<OutputDialogKind | null>(null);
  const [titleFocus, setTitleFocus] = useState(0);

  const isDocked = useDockedViewport();
  const policy = useSchedulingPolicy();

  // `?open=issues` opens Issues each time it appears in the address.
  const issuesRequested = params.get("open") === "issues";
  const [seenIssuesRequest, setSeenIssuesRequest] = useState(false);
  if (issuesRequested !== seenIssuesRequest) {
    setSeenIssuesRequest(issuesRequested);
    if (issuesRequested) {
      setSheetFor(null);
      setReturnTo(null);
      setIssuesFocus(null);
      setInspectorMode("issues");
    }
  }

  const sheet = useRef<HTMLDialogElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const issuesDialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const issuesButton = useRef<HTMLButtonElement>(null);
  const operation = useRef(0);
  const mutating = useRef(false);

  useOtherScreenChanges(() => {
    setCandidateRead(null);
    setRefresh((value) => value + 1);
  });

  useLayoutEffect(() => {
    operation.current += 1;
    return () => {
      operation.current += 1;
    };
  }, [scheduleId, selectedId]);

  useEffect(() => {
    let canceled = false;
    async function load() {
      setLoading(true);
      setPending(null);
      setLifecycle(null);
      try {
        const [scheduleRes, employeesRes] = await Promise.all([
          getSchedule(scheduleId),
          listEmployees("active", null, ""),
        ]);
        const schedule = readCommandResult(scheduleRes);
        const employees = readCommandResult(employeesRes);
        if (canceled) return;
        const [assignmentResult, historyResult] = await Promise.all([
          listAssignments(scheduleId),
          getHistory(scheduleId),
        ]);
        if (canceled) return;
        const assignments = readCommandResult(assignmentResult);
        const history = readCommandResult(historyResult);
        const latest = readCommandResult(await getSchedule(scheduleId));
        if (latest.revision !== schedule.revision)
          throw new Error(
            "This schedule changed while loading. Reload to see the latest version.",
          );
        if (!canceled) {
          const linkedId = linked.current;
          linked.current = null;
          setLoaded({
            refresh,
            schedule,
            rows: assignments,
            history,
            employees,
          });
          setSelectedId((id) =>
            linkedId && assignments.some((r) => r.id === linkedId)
              ? linkedId
              : assignments.some((r) => r.id === id)
                ? id
                : "",
          );
          setError("");
        }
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
  }, [scheduleId, refresh]);

  const detail = loaded?.schedule.id === scheduleId ? loaded : null;
  const rowIndex = useMemo(
    () => (detail ? detail.rows.findIndex((r) => r.id === selectedId) : -1),
    [detail, selectedId],
  );
  const row = rowIndex >= 0 && detail ? detail.rows[rowIndex] : undefined;

  const shiftOpen =
    inspectorMode === "shift" && sheetFor !== null && row?.id === sheetFor;
  const candidateRead =
    shiftOpen &&
    candidateSnapshot?.schedule_id === detail?.schedule.id &&
    candidateSnapshot?.assignment_id === row?.id &&
    candidateSnapshot?.assignment_revision === row?.revision &&
    candidateSnapshot?.schedule_revision === detail?.schedule.revision
      ? candidateSnapshot
      : null;
  const savedNotes = row?.notes ?? "";
  const notes =
    row && detail?.schedule.status === "draft" && !detail.schedule.archived_at
      ? (noteDrafts.get(row.id) ?? savedNotes)
      : savedNotes;

  useEffect(() => {
    let canceled = false;
    if (!shiftOpen || !row || !detail || detail.refresh !== refresh) return;
    const selectedRow = row;
    const selectedSchedule = detail.schedule;
    async function load() {
      setCandidateRead(null);
      clearCandidate();
      setCandidateError("");
      if (
        selectedSchedule.status !== "draft" ||
        selectedSchedule.archived_at ||
        selectedRow.locked
      ) {
        setCandidateLoading(false);
        return;
      }
      setCandidateLoading(true);
      try {
        const result = readCommandResult(
          await getCandidates(selectedSchedule.id, selectedRow.id),
        );
        if (
          result.assignment_revision !== selectedRow.revision ||
          result.schedule_revision !== selectedSchedule.revision
        )
          throw new Error(
            "This schedule changed while checking candidates. Reload the schedule.",
          );
        if (!canceled) setCandidateRead(result);
      } catch (e) {
        if (!canceled) setCandidateError(errorText(e));
      } finally {
        if (!canceled) setCandidateLoading(false);
      }
    }
    void load();
    return () => {
      canceled = true;
    };
  }, [shiftOpen, row, detail, refresh]);

  const issues = useIssues(
    scheduleId,
    detail !== null,
    detail?.rows.length ?? 0,
  );

  const employeeNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const emp of detail?.employees ?? [])
      names.set(emp.id, emp.display_name);
    for (const assignment of detail?.rows ?? [])
      if (assignment.assigned_employee_id)
        names.set(assignment.assigned_employee_id, employeeLabel(assignment));
    return names;
  }, [detail]);

  const issueDetails = useMemo(() => {
    const map = new Map<
      string,
      { severity: "error" | "warning"; messages: string[]; labels: string[] }
    >();
    for (const f of issues.result?.findings ?? []) {
      const ids = [f.assignment_id, f.counterpart_assignment_id];
      for (const id of ids) {
        if (!id) continue;
        const existing = map.get(id);
        const label = validationCodeLabel(f.code);
        if (!existing) {
          map.set(id, {
            severity: f.severity,
            messages: [f.message],
            labels: [label],
          });
        } else {
          if (!existing.labels.includes(label)) {
            if (f.severity === "error") existing.labels.unshift(label);
            else existing.labels.push(label);
          }
          if (f.severity === "error") existing.severity = "error";
          if (!existing.messages.includes(f.message))
            existing.messages.push(f.message);
        }
      }
    }
    return map as ReadonlyMap<string, BoardIssueDetail>;
  }, [issues.result]);

  const issueMap = useMemo(() => {
    const map = new Map<string, "error" | "warning">();
    for (const [id, info] of issueDetails) map.set(id, info.severity);
    return map;
  }, [issueDetails]);

  const openShifts = useMemo(
    () =>
      detail
        ? detail.rows.reduce((count, row) => count + Number(row.open_shift), 0)
        : initialOpenShifts,
    [detail, initialOpenShifts],
  );

  // Broadcast live open-shift & error counts so the sidebar Schedule link can show a subtle badge.
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("shifthappens:schedule-badge", {
        detail: {
          openShifts: openShifts ?? 0,
          errors: issues.result?.error_count ?? 0,
        },
      }),
    );
  }, [openShifts, issues.result?.error_count]);

  // A different plan can become current while this board is closed.
  useEffect(
    () => () => {
      window.dispatchEvent(
        new CustomEvent("shifthappens:schedule-badge", {
          detail: { openShifts: 0, errors: 0 },
        }),
      );
    },
    [],
  );

  function planChanged() {
    if (!params.has("id")) setParams({ id: scheduleId }, { replace: true });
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
    setPending(null);
    setFeedback(null);
    setRefresh((v) => v + 1);
  }

  const stepPool = useMemo(() => {
    if (!detail) return [];
    if (stepContext === "open") {
      const list = detail.rows.filter((r) => r.open_shift);
      if (list.length > 0 && row && list.some((r) => r.id === row.id))
        return list;
    }
    if (stepContext === "issue") {
      const list = detail.rows.filter((r) => issueMap.has(r.id));
      if (list.length > 0 && row && list.some((r) => r.id === row.id))
        return list;
    }
    return detail.rows;
  }, [detail, stepContext, row, issueMap]);

  const effectiveStepNoun: "open" | "issue" | "shift" =
    stepContext === "open" &&
    detail &&
    stepPool.length > 0 &&
    stepPool.every((r) => r.open_shift)
      ? "open"
      : stepContext === "issue" &&
          detail &&
          stepPool.length > 0 &&
          stepPool.every((r) => issueMap.has(r.id))
        ? "issue"
        : "shift";

  const stepIdx = row ? stepPool.findIndex((r) => r.id === row.id) : -1;

  function stepShift(delta: number) {
    if (stepPool.length === 0 || stepIdx < 0) return;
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
  function outcome(
    result: CommandResult<EditorOutcome>,
    request:
      | { kind: "edit"; payload: ActionRequest }
      | { kind: "swap"; payload: SwapRequest }
      | { kind: "replay"; payload: ReplayRequest },
  ) {
    switch (result.status) {
      case "success":
      case "no_change":
        setPending(null);
        setFeedback({
          message: [
            result.status === "success"
              ? request.kind === "swap"
                ? "Shifts swapped."
                : "Saved."
              : "No changes were needed.",
            ...(result.status === "success"
              ? (result.warnings ?? []).map((w) => w.message)
              : []),
          ].join(" "),
          stale: false,
          failed: false,
        });
        if (request.kind === "edit" && request.payload.action.kind === "note")
          updateDraft(result.data.assignment.id);
        clearCandidate();
        setSelectedId(result.data.assignment.id);
        if (inspectorMode === "shift") setSheetFor(result.data.assignment.id);
        // The transaction returns every changed slot, the schedule and its
        // history. Slot dates and ordering are immutable. Keep the weekday
        // label added by listAssignments and leave concurrent reloads intact.
        setLoaded((current) => {
          if (
            !current ||
            current.schedule.revision !==
              request.payload.expected_schedule_revision
          )
            return current;
          const { schedule, history, assignment, secondary_assignment } =
            result.data;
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
        return;
      case "canceled":
      case "requires_overwrite":
        setPending(null);
        setFeedback({
          message:
            result.status === "canceled"
              ? "Action canceled."
              : "Review the selected file before confirming replacement.",
          stale: false,
          failed: false,
        });
        return;
      case "requires_confirmation":
        setPending(
          request.kind === "edit"
            ? { kind: "edit", request: request.payload, outcome: result.data }
            : request.kind === "swap"
              ? { kind: "swap", request: request.payload, outcome: result.data }
              : {
                  kind: "replay",
                  request: request.payload,
                  outcome: result.data,
                },
        );
        return;
      case "stale_revision":
      case "blocked":
      case "validation_error":
      case "failure":
        setPending(null);
        setFeedback({
          message: result.error.message,
          stale: true,
          failed: true,
        });
        return;
      default:
        unreachableResult(result);
    }
  }

  async function submitEditOrReplay(
    request:
      | { kind: "edit"; payload: ActionRequest }
      | { kind: "swap"; payload: SwapRequest }
      | { kind: "replay"; payload: ReplayRequest },
    advance = false,
  ) {
    if (mutating.current) return;
    mutating.current = true;
    const serial = operation.current;
    setBusy(true);
    setFeedback(null);
    try {
      const result =
        request.kind === "edit"
          ? await editAssignment(request.payload)
          : request.kind === "swap"
            ? await swapAssignments(request.payload)
            : await replayAssignment(request.payload);
      if (operation.current === serial) {
        outcome(result, request);
        if (result.status === "success" && advance) {
          // A saved edit can resolve other findings, too. Only step to a remaining issue.
          if (effectiveStepNoun === "issue") {
            const updated = await issues.run();
            if (updated && operation.current === serial) {
              const remaining = new Set(
                updated.findings.flatMap((f) => [
                  f.assignment_id,
                  f.counterpart_assignment_id,
                ]),
              );
              const next = [
                ...stepPool.slice(stepIdx + 1),
                ...stepPool.slice(0, stepIdx),
              ].find((a) => remaining.has(a.id));
              if (next) selectStep(next);
            }
          } else stepShift(1);
        }
      } else if (result.status === "success") setRefresh((v) => v + 1);
    } catch (e) {
      if (operation.current === serial) {
        setPending(null);
        setFeedback({ message: errorText(e), stale: true, failed: true });
      }
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  function editFor(
    targetRow: Assignment,
    action: EditorAction,
    advance = false,
  ) {
    if (!detail) return;
    void submitEditOrReplay(
      {
        kind: "edit",
        payload: {
          schedule_id: detail.schedule.id,
          assignment_id: targetRow.id,
          expected_assignment_revision: targetRow.revision,
          expected_schedule_revision: detail.schedule.revision,
          action,
          acknowledged_warning_ids: null,
        },
      },
      advance,
    );
  }

  function edit(action: EditorAction) {
    if (!row) return;
    editFor(row, action);
  }

  function performSwap(first: Assignment, second: Assignment) {
    if (!detail || first.id === second.id) return;
    void submitEditOrReplay({
      kind: "swap",
      payload: {
        schedule_id: detail.schedule.id,
        first_assignment_id: first.id,
        second_assignment_id: second.id,
        expected_first_assignment_revision: first.revision,
        expected_second_assignment_revision: second.revision,
        expected_schedule_revision: detail.schedule.revision,
        acknowledged_warning_ids: null,
      },
    });
  }

  function replay(head: Head | null) {
    if (head && detail) {
      const { action: _action, summary: _summary, ...request } = head;
      void _action;
      void _summary;
      void submitEditOrReplay({
        kind: "replay",
        payload: {
          schedule_id: detail.schedule.id,
          ...request,
          acknowledged_warning_ids: null,
        },
      });
    }
  }

  function confirm() {
    if (
      !pending ||
      pending.request.schedule_id !== detail?.schedule.id ||
      pending.request.expected_schedule_revision !== detail.schedule.revision
    )
      return;
    const ids = pending.outcome.analysis.warnings.map((w) => w.warning_id);
    if (pending.kind === "edit") {
      void submitEditOrReplay({
        kind: "edit",
        payload: { ...pending.request, acknowledged_warning_ids: ids },
      });
    } else if (pending.kind === "swap") {
      void submitEditOrReplay({
        kind: "swap",
        payload: { ...pending.request, acknowledged_warning_ids: ids },
      });
    } else {
      void submitEditOrReplay({
        kind: "replay",
        payload: { ...pending.request, acknowledged_warning_ids: ids },
      });
    }
  }

  async function reopen() {
    if (lifecycle?.kind !== "reopen" || mutating.current) return;
    const captured = lifecycle.schedule;
    const serial = operation.current;
    mutating.current = true;
    setBusy(true);
    try {
      const result = await reopenSchedule(captured.id, captured.revision);
      if (operation.current !== serial) return;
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
      if (operation.current === serial) {
        setLifecycle(null);
        setFeedback({ message: errorText(e), stale: true, failed: true });
      }
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  async function mutatePlan<T>(
    run: () => Promise<CommandResult<T>>,
    message: string,
    focusTitle: boolean,
  ) {
    if (mutating.current) return;
    mutating.current = true;
    const serial = operation.current;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await run();
      if (operation.current !== serial) return;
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
      if (result.status !== "success" && result.status !== "no_change")
        setLifecycle(null);
    } catch (e) {
      if (operation.current === serial) {
        setLifecycle(null);
        setFeedback({ message: errorText(e), stale: false, failed: true });
      }
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  async function previewDelete(target: Schedule) {
    if (mutating.current) return;
    mutating.current = true;
    const serial = operation.current;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await deleteSchedule(target.id, target.revision, false);
      if (operation.current !== serial) return;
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
      if (operation.current === serial)
        setFeedback({ message: errorText(e), stale: false, failed: true });
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (lifecycle?.kind !== "delete" || mutating.current) return;
    const target = lifecycle.schedule;
    mutating.current = true;
    const serial = operation.current;
    setBusy(true);
    try {
      const result = await deleteSchedule(target.id, target.revision, true);
      if (operation.current !== serial) return;
      readCommandResult(result);
      setLifecycle(null);
      onDeleted(target);
    } catch (e) {
      if (operation.current === serial) {
        setLifecycle(null);
        setFeedback({ message: errorText(e), stale: true, failed: true });
      }
    } finally {
      mutating.current = false;
      setBusy(false);
    }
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
    (e) => e.employee_id === candidateId,
  );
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
  const issuesOpen = inspectorMode === "issues";

  // Modal fallback ONLY when viewport < 1080px (non-docked)
  useEffect(() => {
    const sheetModal = sheet.current;
    const issuesModal = issuesDialog.current;
    if (isDocked) {
      if (sheetModal?.open) sheetModal.close();
      if (issuesModal?.open) issuesModal.close();
      return;
    }
    if (!shiftOpen && sheetModal?.open) sheetModal.close();
    if (!issuesOpen && issuesModal?.open) issuesModal.close();
    if (shiftOpen && sheetModal && !sheetModal.open) sheetModal.showModal();
    if (issuesOpen && issuesModal && !issuesModal.open) {
      issuesModal.showModal();
      const target = issuesFocus
        ? issuesModal.querySelector<HTMLElement>(
            `[data-finding-id="${CSS.escape(issuesFocus)}"]`,
          )
        : null;
      (
        target ?? issuesModal.querySelector<HTMLElement>("#issues-title")
      )?.focus();
    }
  }, [isDocked, shiftOpen, issuesOpen, issuesFocus]);

  useEffect(() => {
    if (titleFocus > 0) title.current?.focus();
  }, [titleFocus]);

  const plan = detail?.schedule ?? initial;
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

  function showIssues() {
    clearCandidate();
    setReturnTo(null);
    setIssuesFocus(null);
    setInspectorMode((prev) =>
      prev === "issues" && isDocked ? null : "issues",
    );
    if (issues.status === "idle") issues.run();
  }

  function openShift(item: Assignment, fromIssuesKey: string | null = null) {
    clearCandidate();
    setReturnTo(fromIssuesKey);
    setStepContext(
      fromIssuesKey
        ? "issue"
        : item.open_shift
          ? "open"
          : issueMap.has(item.id)
            ? "issue"
            : "shift",
    );
    setSelectedId(item.id);
    setSheetFor(item.id);
    setInspectorMode("shift");
  }

  function openFromIssues(focusKey: string, assignmentId: string) {
    const target = detail?.rows.find((r) => r.id === assignmentId);
    if (!target) return;
    openShift(target, focusKey);
  }

  function jumpToIssue(kind: "error" | "warning" | "any" | "open") {
    if (!detail) return;
    const pool = detail.rows.filter((a) =>
      kind === "any"
        ? issueMap.has(a.id) || a.open_shift
        : kind === "open"
          ? a.open_shift
          : issueMap.get(a.id) === kind,
    );
    const current = shiftOpen ? pool.findIndex((a) => a.id === selectedId) : -1;
    const target = pool[current + 1] ?? pool[0];
    if (!target) {
      showIssues();
      return;
    }
    openShift(target);
    setStepContext(kind === "open" ? "open" : "issue");
  }
  function assignNext() {
    if (row && candidate?.status === "eligible" && stepPool.length > 1)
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
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest("input, textarea, select") !== null)
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "p" && !event.shiftKey) {
      event.preventDefault();
      if (plan && !disabled) setOutput("print");
    } else if (key === "z" && !event.shiftKey) {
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
  const issuesLabel =
    issues.status === "checking"
      ? "Issues: checking"
      : issues.status === "failed"
        ? "Issues: check failed"
        : issues.status === "idle"
          ? "Issues: not checked"
          : result && result.error_count + result.warning_count === 0
            ? "Issues: none found"
            : `Issues: ${plural(result?.error_count ?? 0, "error", "errors")}, ${plural(result?.warning_count ?? 0, "warning", "warnings")}`;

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
            </h1>
            <PlanPicker
              schedules={schedules}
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
            aria-pressed={isDocked ? issuesOpen : undefined}
            aria-haspopup={isDocked ? undefined : "dialog"}
            aria-label={issuesLabel}
            title={issuesLabel}
            onClick={showIssues}
          >
            Issues
            <span className="ws-issues-status" aria-hidden="true">
              {issues.status === "checking" && "…"}
              {issues.status === "failed" && "failed"}
              {issues.status === "idle" && "check"}
              {issues.status === "done" &&
                result &&
                (result.error_count + result.warning_count === 0 ? (
                  <span className="ws-issue is-ok">0</span>
                ) : (
                  <>
                    {result.error_count > 0 && (
                      <span className="ws-issue is-error">
                        {result.error_count}E
                      </span>
                    )}
                    {result.warning_count > 0 && (
                      <span className="ws-issue is-warn">
                        {result.warning_count}
                      </span>
                    )}
                  </>
                ))}
            </span>
          </button>
          <ScheduleOutputActions
            schedule={plan}
            weekStart={policy.workweekStart}
            disabled={disabled}
            open={output}
            onOpenChange={setOutput}
            compact={!final}
            primary={final ? "print" : undefined}
          />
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
            onChanges={() => setShowChanges(true)}
            onCallOff={() => {
              setFeedback(null);
              setInspectorMode(null);
              setCallOff("");
            }}
            onDetails={() => setLifecycle({ kind: "details", schedule: plan })}
            onArchive={() => setLifecycle({ kind: "archive", schedule: plan })}
            onDelete={() => void previewDelete(plan)}
          />
        </div>
      </header>
    );
  }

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
        setCandidateId(id);
      }}
      onPreview={setHoverId}
      candidate={candidate}
      employees={detail.employees}
      policy={policy}
      onAssignNext={stepPool.length > 1 ? assignNext : undefined}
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
      swapTargets={detail.rows}
      onSwap={(other) => performSwap(row, other)}
      onPrevShift={() => stepShift(-1)}
      onNextShift={() => stepShift(1)}
      shiftIndexLabel={
        stepIdx >= 0 ? `${stepIdx + 1}/${stepPool.length}` : undefined
      }
      stepNoun={effectiveStepNoun}
    />
  );
  const dockedOpen = isDocked && (shiftOpen || issuesOpen);
  useOutsideClick(
    dockedOpen && !busy && (!shiftOpen || notes === savedNotes),
    inspector,
    issuesButton,
    () => {
      // Dismiss the entire dock, even if the shift was opened from Issues.
      clearCandidate();
      setReturnTo(null);
      setSheetFor(null);
      setInspectorMode(null);
    },
  );
  useEffect(() => {
    if (!dockedOpen) return;
    const broadcast = (open: boolean) =>
      window.dispatchEvent(
        new CustomEvent("shifthappens:dock-state", { detail: open }),
      );
    broadcast(true);
    return () => {
      broadcast(false);
    };
  }, [dockedOpen]);

  return (
    <>
      {callOff !== null && detail && !detail.schedule.archived_at && (
        <Suspense fallback={<p role="status">Loading replacements…</p>}>
          <CallOff
            initialShift={callOff}
            schedule={detail.schedule}
            rows={detail.rows}
            policy={policy}
            busy={disabled}
            feedback={feedback}
            onEdit={editFor}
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
            schedule={detail.schedule}
            assignments={detail.rows}
            onClose={() => setShowChanges(false)}
          />
        </Suspense>
      )}
      {detail ? (
        <Finalization
          unsavedNotes={noteDrafts}
          policy={policy}
          schedules={schedules}
          schedule={detail.schedule}
          disabled={disabled}
          assignments={detail.rows}
          employeeNames={employeeNames}
          onOpenAssignment={(id) => {
            const item = detail.rows.find((a) => a.id === id);
            if (item) {
              openShift(item);
              setStepContext("issue");
            }
          }}
          onOpenPrintPreview={() => setOutput("print")}
          onValidation={issues.seed}
          onChanged={(schedule, historyUnavailable) => {
            setPending(null);
            setCandidateRead(null);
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
            {detail.rows.length > 0 ? (
              <ScheduleBoard
                scheduleId={detail.schedule.id}
                assignments={detail.rows}
                activeEmployees={detail.employees}
                startDate={detail.schedule.start_date}
                endDate={detail.schedule.end_date}
                weekStart={policy.workweekStart}
                policy={policy}
                selectedId={shiftOpen ? selectedId : ""}
                focusDate={shiftOpen ? (row?.schedule_date ?? null) : null}
                reassignmentPreview={reassignmentPreview}
                issueMap={issueMap}
                onJumpToNextIssue={jumpToIssue}
                issueDetails={issueDetails}
                coverageNotice={
                  issues.status === "checking"
                    ? "Checking rules… Coverage may change."
                    : !result?.complete || result.truncated
                      ? "Coverage is provisional. Open Issues to check for blocked assignments."
                      : undefined
                }
                readOnly={readOnly}
                disabled={disabled}
                label={`${detail.schedule.name} shifts`}
                onSelect={(item) => openShift(item, null)}
                onQuickAssign={(assignment, empId) =>
                  editFor(assignment, { kind: "assign", employee_id: empId })
                }
                onQuickOpen={(assignment) =>
                  editFor(assignment, { kind: "open" })
                }
                onQuickLockToggle={(assignment) =>
                  editFor(assignment, {
                    kind: assignment.locked ? "unlock" : "lock",
                  })
                }
                onSwapShifts={(a, b) => performSwap(a, b)}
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
              >
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={inspectorMode === "shift"}
                  disabled={!row}
                  onClick={() => {
                    if (row) {
                      setSheetFor(row.id);
                      setInspectorMode("shift");
                    }
                  }}
                >
                  Shift
                </button>
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={inspectorMode === "issues"}
                  onClick={() => {
                    clearCandidate();
                    setInspectorMode("issues");
                    if (issues.status === "idle") issues.run();
                  }}
                >
                  Issues
                  {result && result.findings.length > 0
                    ? ` (${result.findings.length})`
                    : ""}
                </button>
              </div>
              {shiftContent}
              {issuesOpen && (
                <IssuesPanel
                  docked
                  result={issues.result}
                  status={issues.status}
                  error={issues.error}
                  checkedAt={issues.checkedAt}
                  employeeNames={employeeNames}
                  onRun={issues.run}
                  onOpenAssignment={openFromIssues}
                  onClose={() => setInspectorMode(null)}
                />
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

      {!isDocked && (
        <IssuesPanel
          dialogRef={issuesDialog}
          result={issues.result}
          status={issues.status}
          error={issues.error}
          checkedAt={issues.checkedAt}
          employeeNames={employeeNames}
          onRun={issues.run}
          onOpenAssignment={openFromIssues}
          onClose={() => {
            if (!issuesOpen) return;
            setInspectorMode(null);
            if (
              !document.activeElement ||
              document.activeElement === document.body
            )
              issuesButton.current?.focus();
          }}
        />
      )}

      {pending && (
        <Confirmation
          title="Review warnings before saving"
          busy={busy}
          onConfirm={confirm}
          onCancel={() => setPending(null)}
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
                      ? `Assign ${employeeNames.get(pending.request.action.employee_id) ?? "employee"}`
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
