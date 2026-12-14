import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { Assignment, Schedule } from "../lib/schedules";
import type { Candidate } from "../lib/scheduleEditor";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import type { BoardView } from "./useBoardPreferences";

type ShiftAction = (shift: Assignment) => void;

export function useBoardInteractions({
  assignments,
  view,
  schedule,
  candidateRefresh,
  readOnly,
  disabled,
  onSelect,
  onQuickOpen,
  onQuickLockToggle,
  onSwapShifts,
}: {
  assignments: readonly Assignment[];
  view: BoardView;
  schedule: Schedule;
  candidateRefresh: number | null;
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

  const keyboardSwapSource = useMemo(() => {
    if (!swapSelection || readOnly) return null;
    return (
      assignments.find(
        (item) =>
          item.id === swapSelection.id &&
          item.revision === swapSelection.revision &&
          !item.locked,
      ) ?? null
    );
  }, [swapSelection, assignments, readOnly]);

  // Position rows only support swaps. Eligibility shading is advisory while
  // dragging over employees. The editor checks again when committing a drop.
  const { data } = useAssignmentCandidates(
    schedule,
    !readOnly && view === "employees" ? draggingShift : null,
    candidateRefresh,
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
        if (keyboardSwapSource.id === a.id) {
          setKeyboardSwapSource(null);
          return;
        }
        if (!a.locked && onSwapShifts) {
          const src = keyboardSwapSource;
          setKeyboardSwapSource(null);
          onSwapShifts(src, a);
          return;
        }
        setKeyboardSwapSource(null);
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
          onSelect?.(a);
          return;
        }
        if (key === "l" && onQuickLockToggle) {
          e.preventDefault();
          onQuickLockToggle(a);
          return;
        }
        if (key === "o" && !a.locked && !a.open_shift && onQuickOpen) {
          e.preventDefault();
          onQuickOpen(a);
          return;
        }
        if (key === "s" && !a.locked && onSwapShifts) {
          e.preventDefault();
          if (!keyboardSwapSource) {
            setKeyboardSwapSource(a);
          } else if (keyboardSwapSource.id === a.id) {
            setKeyboardSwapSource(null);
          } else {
            const src = keyboardSwapSource;
            setKeyboardSwapSource(null);
            onSwapShifts(src, a);
          }
          return;
        }
      }
    },
    [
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
    cancelSwap: () => setKeyboardSwapSource(null),
    handleCardClick,
    handleCardKeyDown,
    startCardDrag,
    endCardDrag,
    dragOverTarget,
    leaveTarget,
    dropOnCard,
  };
}
