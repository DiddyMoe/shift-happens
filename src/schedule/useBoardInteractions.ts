import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type { Assignment, Schedule } from "../lib/schedules";
import type { AssignmentIndex } from "../lib/board";
import type { Candidate, Candidates } from "../lib/scheduleEditor";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import type { BoardView } from "./useBoardPreferences";

type ShiftAction = (shift: Assignment) => void;

export function useBoardInteractions({
  wrapRef,
  roster,
  view,
  schedule,
  candidateRefresh,
  reviewedCandidates,
  readOnly,
  disabled,
  onSelect,
  onQuickOpen,
  onQuickLockToggle,
  onSwapShifts,
}: {
  wrapRef: RefObject<HTMLDivElement | null>;
  roster: AssignmentIndex;
  view: BoardView;
  schedule: Schedule;
  candidateRefresh: number | null;
  reviewedCandidates: () => Candidates | null;
  readOnly: boolean;
  disabled: boolean;
  onSelect: ShiftAction | undefined;
  onQuickOpen: ShiftAction | undefined;
  onQuickLockToggle: ShiftAction | undefined;
  onSwapShifts: ((first: Assignment, second: Assignment) => void) | undefined;
}) {
  // Drag-and-drop & keyboard swap state
  const [draggingShift, setDraggingShift] = useState<Assignment | null>(null);
  // Hover is purely visual. Moving across cells should not render the roster.
  const dragOverCell = useRef<HTMLTableCellElement | null>(null);
  const highlightDropCell = useCallback((cell: HTMLTableCellElement | null) => {
    if (dragOverCell.current === cell) return;
    dragOverCell.current?.removeAttribute("data-drag-over");
    dragOverCell.current = cell;
    cell?.setAttribute("data-drag-over", "");
  }, []);
  const [swapSelection, setKeyboardSwapSource] = useState<Assignment | null>(
    null,
  );

  const source =
    swapSelection && !readOnly ? roster.get(swapSelection.id) : null;
  const keyboardSwapSource =
    source && !source.locked && source.revision === swapSelection?.revision
      ? source
      : null;

  const cancelButton = useRef<HTMLButtonElement>(null);
  const cancelSwap = useCallback(() => {
    setKeyboardSwapSource(null);
    // Removing the focused banner button would strand focus on the body.
    if (
      cancelButton.current &&
      document.activeElement === cancelButton.current
    ) {
      const wrap = wrapRef.current;
      const stop = wrap?.querySelector<HTMLButtonElement>(
        'button[data-board-key][tabindex="0"]:enabled',
      );
      (stop ?? wrap)?.focus();
    }
  }, [wrapRef]);

  // A swap can span pages. Escape still cancels from the pager, filters,
  // and banner, before the workspace handles it as "close inspector".
  useEffect(() => {
    if (!keyboardSwapSource) return;
    function escape(event: KeyboardEvent) {
      // An Escape that already closed something (the card hover details, or
      // a brush or selection) stops there; the next one cancels the swap.
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      cancelSwap();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [keyboardSwapSource, cancelSwap]);

  // Position rows only support swaps. Eligibility shading is advisory while
  // dragging over employees. The editor checks again when committing a drop.
  const { data } = useAssignmentCandidates(
    schedule,
    !readOnly && view === "employees" ? draggingShift : null,
    candidateRefresh,
    reviewedCandidates,
  );
  const dragCandidates = useMemo(() => {
    if (!data) return null;
    const map = new Map<string, Candidate["status"]>();
    for (const c of data.candidates) map.set(c.employee_id, c.status);
    map.set("open", data.open.status);
    return map;
  }, [data]);

  const handleCardClick = useCallback(
    (a: Assignment) => {
      if (keyboardSwapSource) {
        setKeyboardSwapSource(null);
        if (keyboardSwapSource.id === a.id) return;
        if (!a.locked && onSwapShifts) {
          onSwapShifts(keyboardSwapSource, a);
          return;
        }
      }
      onSelect?.(a);
    },
    [keyboardSwapSource, onSelect, onSwapShifts],
  );

  const handleCardKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>, a: Assignment) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key.toLowerCase();
      if (e.repeat && ["r", "l", "o", "s"].includes(key)) return;
      if (!readOnly && !disabled) {
        if (key === "r") {
          e.preventDefault();
          setKeyboardSwapSource(null);
          onSelect?.(a);
          return;
        }
        if (key === "l" && onQuickLockToggle) {
          e.preventDefault();
          setKeyboardSwapSource(null);
          onQuickLockToggle(a);
          return;
        }
        if (key === "o" && !a.locked && !a.open_shift && onQuickOpen) {
          e.preventDefault();
          setKeyboardSwapSource(null);
          onQuickOpen(a);
          return;
        }
        if (key === "s" && !a.locked && onSwapShifts) {
          e.preventDefault();
          if (keyboardSwapSource) handleCardClick(a);
          else setKeyboardSwapSource(a);
        }
      }
    },
    [
      handleCardClick,
      keyboardSwapSource,
      readOnly,
      disabled,
      onSelect,
      onQuickLockToggle,
      onQuickOpen,
      onSwapShifts,
    ],
  );
  const startCardDrag = useCallback((shift: Assignment) => {
    setKeyboardSwapSource(null);
    setDraggingShift(shift);
  }, []);
  const endCardDrag = useCallback(() => {
    setDraggingShift(null);
    highlightDropCell(null);
  }, [highlightDropCell]);
  function dragOverTarget(event: DragEvent<HTMLTableCellElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    highlightDropCell(event.currentTarget);
  }
  function leaveTarget(event: DragEvent<HTMLTableCellElement>) {
    if (dragOverCell.current === event.currentTarget) highlightDropCell(null);
  }
  const dropOnCard = useCallback(
    (target: Assignment) => {
      if (!draggingShift || draggingShift.id === target.id || !onSwapShifts)
        return;
      endCardDrag();
      onSwapShifts(draggingShift, target);
    },
    [draggingShift, endCardDrag, onSwapShifts],
  );

  return {
    draggingShift,
    dragCandidates,
    keyboardSwapSource,
    startSwap: setKeyboardSwapSource,
    cancelButton,
    cancelSwap,
    handleCardClick,
    handleCardKeyDown,
    startCardDrag,
    endCardDrag,
    dragOverTarget,
    leaveTarget,
    dropOnCard,
  };
}
