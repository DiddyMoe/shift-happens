import { useMemo } from "react";
import type { ReassignmentPreview } from "../ScheduleBoard";
import type { AssignmentIndex } from "../lib/board";
import type { RankedCandidate } from "../lib/candidateRanking";
import type { Candidates } from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { timeOfDayOf } from "../lib/timeOfDay";
import type { BoardFocus } from "./boardFocus";
import { useTwoPersonMoves } from "./useTwoPersonMoves";

/**
 * Who is chosen in the assign panel, and how the board shows it before
 * anything is saved. A choice is a person's id, or the id of a move of two
 * people. An open shift starts on the best choice; one that somebody has
 * starts on nobody.
 */
export function useAssignFocus({
  row,
  ranked,
  candidateRead,
  roster,
  policy,
  chosenId,
  hoverId,
  swapPreviewTarget,
  isSwapping,
  changed,
}: {
  /** The shift in the panel. */
  row: Assignment | null | undefined;
  /** Null for a shift that cannot be changed, and until the check is back. */
  ranked: readonly RankedCandidate[] | null;
  candidateRead: Candidates | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  chosenId: string;
  hoverId: string;
  /** Live shift hovered/focused in SwapPicker for dual board preview. */
  swapPreviewTarget?: Assignment | null | undefined;
  /** The panel lists shifts to trade with, so nobody is about to take it. */
  isSwapping: boolean;
  /** What the last edit changed stays outlined. */
  changed: ReadonlySet<string> | undefined;
}) {
  const isHardToFill =
    !!ranked && ranked.filter((person) => person.tone === "ready").length <= 1;
  const moves = useTwoPersonMoves(
    row && isHardToFill ? row : null,
    candidateRead,
    roster,
    policy,
  );
  const chain = moves.list.find((c) => c.id === chosenId) ?? null;
  const chosen = ranked?.find((p) => p.employeeId === chosenId) ?? null;
  const first = row?.open_shift
    ? ranked?.find((person) => person.tone !== "off")
    : undefined;
  const pick = chain ? null : (chosen ?? first ?? null);

  const hoverChain = moves.list.find((c) => c.id === hoverId);
  const hoverPerson = ranked?.find(
    (p) => p.employeeId === hoverId && p.assignable,
  );
  const chainOnBoard = hoverChain ?? (hoverPerson ? null : chain);
  const personOnBoard = chainOnBoard
    ? null
    : (hoverPerson ?? (pick?.assignable ? pick : null));

  const preview = useMemo<ReassignmentPreview | null>(() => {
    if (!row || isSwapping || !(chainOnBoard || personOnBoard)) return null;
    const moved = {
      assignment: row,
      sourceEmployeeId: row.open_shift ? null : row.assigned_employee_id,
    };
    if (chainOnBoard)
      return {
        ...moved,
        targetEmployeeId: chainOnBoard.empAId,
        targetDisplayName: chainOnBoard.empAName,
        targetWeeklyMinutesBefore: chainOnBoard.aWeeklyBefore,
        targetWeeklyMinutesAfter: chainOnBoard.aWeeklyAfter,
        targetStatus: "eligible",
      };
    if (!personOnBoard) return null;
    return {
      ...moved,
      targetEmployeeId: personOnBoard.employeeId,
      targetDisplayName: personOnBoard.name,
      targetWeeklyMinutesBefore: personOnBoard.hoursBefore,
      targetWeeklyMinutesAfter: personOnBoard.hoursAfter,
      targetStatus:
        personOnBoard.tone === "ready" ? "eligible" : "requires_confirmation",
    };
  }, [row, isSwapping, chainOnBoard, personOnBoard]);

  const assignFocus = useMemo<BoardFocus | null>(() => {
    if (!row) return null;
    if (isSwapping && swapPreviewTarget) {
      const swapMoves = new Map<string, string | null>();
      swapMoves.set(
        row.id,
        swapPreviewTarget.open_shift
          ? null
          : swapPreviewTarget.assigned_employee_id,
      );
      swapMoves.set(
        swapPreviewTarget.id,
        row.open_shift ? null : row.assigned_employee_id,
      );
      return {
        source: "assign",
        date: swapPreviewTarget.schedule_date,
        period: timeOfDayOf(swapPreviewTarget),
        moves: swapMoves,
        changed: new Set([row.id, swapPreviewTarget.id]),
      };
    }
    return {
      source: "assign",
      date: row.schedule_date,
      period: timeOfDayOf(row),
      ...(chainOnBoard &&
        !isSwapping && {
          moves: new Map([[chainOnBoard.shiftA.id, chainOnBoard.empBId]]),
        }),
      ...(changed && { changed }),
    };
  }, [row, isSwapping, swapPreviewTarget, chainOnBoard, changed]);

  return {
    moves,
    /** The person whose row is marked. */
    pick,
    /** Or the move of two people that is. */
    chain,
    /** The manager, or the link that opened the panel, chose it. */
    isChosen: chosen !== null || chain !== null,
    preview,
    assignFocus,
  };
}
