import { useEffect, useState } from "react";
import { localNow } from "../callOff/absence";
import type { AssignmentIndex } from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { readCommandResult } from "../lib/ipc";
import { getCandidates, type Candidates } from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { findDominoChains, type DominoChain } from "./dominoSwap";

/** A move of two people, with what the editor says about the second one. */
export interface TwoPersonMove extends DominoChain {
  /** Whoever takes over `shiftA`, checked for that shift. */
  readonly cover: RankedCandidate;
}

export interface TwoPersonMoves {
  readonly list: readonly TwoPersonMove[];
  /** The plan changed since, so these wait for the new check. */
  readonly isOld: boolean;
  /** Somebody could not be checked, so a move can be missing. */
  readonly hasFailed: boolean;
}

const noMoves: TwoPersonMoves = { list: [], isOld: false, hasFailed: false };
/** Each check asks the editor about one person. */
const MOST_CHECKS = 20;
/** With one of these, the move solves nothing. */
const TOO_MUCH: ReadonlySet<string> = new Set([
  "projected_overtime",
  "maximum_paid_minutes_exceeded",
  "requested_pto_overlap",
]);

async function checkCover(
  { shiftA, empBId }: DominoChain,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
): Promise<RankedCandidate | null> {
  const { candidates } = readCommandResult(
    await getCandidates(shiftA.schedule_id, shiftA.id, empBId),
  );
  const [person] = rankCandidates(candidates, shiftA, roster, policy);
  return person?.employeeId === empBId &&
    person.tone !== "off" &&
    !person.candidate.warnings.some((w) => TOO_MUCH.has(w.code))
    ? person
    : null;
}

/**
 * Moves of two people that fill `row` without overtime. The plan on screen
 * finds them, but time off, away times and holiday groups are only known to
 * the editor, so nobody is named as cover before it was asked about them.
 * Until a new answer is complete, the last one for the same shift stays.
 */
export function useTwoPersonMoves(
  row: Assignment | null,
  candidateRead: Candidates | null,
  roster: AssignmentIndex | undefined,
  policy: SchedulingPolicy | undefined,
): TwoPersonMoves {
  const [found, setFound] = useState<{
    readonly rowId: string;
    readonly read: Candidates;
    readonly list: readonly TwoPersonMove[];
    readonly hasFailed: boolean;
  } | null>(null);

  useEffect(() => {
    if (!row || !candidateRead || !roster || !policy) return;
    let isCurrent = true;
    async function check(
      target: Assignment,
      read: Candidates,
      index: AssignmentIndex,
      rules: SchedulingPolicy,
    ) {
      const covers = new Map<string, RankedCandidate>();
      const refused = new Set<string>();
      const now = localNow();
      let hasFailed = false;
      let chains = findDominoChains(target, read, index, rules, now);
      for (let checks = 0; checks < MOST_CHECKS; checks++) {
        const next = chains.find((chain) => !covers.has(chain.id));
        if (!next) break;
        let cover: RankedCandidate | null = null;
        try {
          cover = await checkCover(next, index, rules);
        } catch {
          hasFailed = true;
        }
        if (!isCurrent) return;
        if (cover) covers.set(next.id, cover);
        else {
          refused.add(next.id);
          chains = findDominoChains(target, read, index, rules, now, refused);
        }
      }
      setFound({
        rowId: target.id,
        read,
        hasFailed,
        list: chains.flatMap((chain) => {
          const cover = covers.get(chain.id);
          return cover ? [{ ...chain, cover }] : [];
        }),
      });
    }
    void check(row, candidateRead, roster, policy);
    return () => {
      isCurrent = false;
    };
  }, [row, candidateRead, roster, policy]);

  if (!row || found?.rowId !== row.id) return noMoves;
  const { list, hasFailed, read } = found;
  return { list, hasFailed, isOld: read !== candidateRead };
}
