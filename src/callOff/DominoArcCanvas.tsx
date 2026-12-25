import { useMemo, useState } from "react";
import {
  boardShiftClock,
  positionLabel,
  positionWithSlot,
  shiftsForRest,
  type AssignmentIndex,
} from "../lib/board";
import type { RankedCandidate } from "../lib/candidateRanking";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import type {
  TwoPersonMove,
  TwoPersonMoves,
} from "../schedule/useTwoPersonMoves";

interface DominoArcCanvasProps {
  readonly target: Assignment;
  readonly roster: AssignmentIndex;
  readonly policy?: SchedulingPolicy | undefined;
  readonly ranked?: readonly RankedCandidate[] | null | undefined;
  readonly moves: TwoPersonMoves;
  readonly busy: boolean;
  readonly compact?: boolean | undefined;
  readonly onAssignSingle?: ((person: RankedCandidate) => void) | undefined;
  readonly onApplyDomino: (chain: TwoPersonMove) => void;
}

/**
 * Interactive Domino-Arc Swap Canvas & Algorithmic Recipe Cards (Surface 9 Bold).
 * - Deduplicates Apply 2-person move buttons (single authoritative CTA on the chain).
 * - Preserves full dates and before->after hours on both Cover and Bridge nodes.
 * - Renders a clean vertical card stack when compact={true} inside narrow SwapPicker docks.
 */
export function DominoArcCanvas({
  target,
  roster,
  policy,
  ranked,
  moves,
  busy,
  compact = false,
  onAssignSingle,
  onApplyDomino,
}: DominoArcCanvasProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const chains = moves.list;
  const activeChain =
    chains[Math.min(selectedIndex, Math.max(0, chains.length - 1))] ?? null;

  const recipes = useMemo(() => {
    if (compact || !ranked) return null;
    const clean = ranked.filter((p) => p.tone === "ready");
    const minimal = clean[0] ?? null;
    const restCalc = policy ? prepareRestCalculation(target, policy) : null;
    const minRestOf = (person: RankedCandidate) => {
      if (!restCalc) return 48 * 60;
      const ctx = computeCandidateRestContext(
        person.employeeId,
        shiftsForRest(roster, person.employeeId),
        restCalc,
      );
      const gaps = [ctx.restBeforeMinutes, ctx.restAfterMinutes].filter(
        (v): v is number => v !== null,
      );
      return gaps.length > 0 ? Math.min(...gaps) : 48 * 60;
    };
    const restScored = clean.map((person) => ({
      person,
      minRest: minRestOf(person),
    }));
    const bestRestEntry =
      restScored.length > 0
        ? ([...restScored].sort(
            (a, b) =>
              b.minRest - a.minRest ||
              a.person.hoursAfter - b.person.hoursAfter,
          )[0] ?? null)
        : null;
    const distinctBestRest =
      bestRestEntry && bestRestEntry.person.employeeId !== minimal?.employeeId
        ? bestRestEntry
        : null;
    if (!minimal && !distinctBestRest) return null;
    return { minimal, bestRest: distinctBestRest };
  }, [compact, ranked, policy, target, roster]);

  if (!recipes && !activeChain) return null;

  const targetTitle = positionWithSlot(target);
  const targetDay = dayTitle(target.schedule_date);

  return (
    <section
      className={`domino-canvas${compact ? " is-compact" : ""}`}
      aria-label="Smart coverage options and 2-person moves"
    >
      {recipes && (
        <div className="domino-recipes">
          {recipes.minimal && onAssignSingle && (
            <div className="domino-recipe">
              <div className="domino-recipe-head">
                <span className="tag tag-ok">Direct fill</span>
                <small>
                  {formatHours(recipes.minimal.hoursBefore)} →{" "}
                  {formatHours(recipes.minimal.hoursAfter)}
                </small>
              </div>
              <strong>{recipes.minimal.name}</strong>
              <span className="fine-print">
                Clean 1-person cover with no rule warnings.
              </span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onAssignSingle(recipes.minimal!);
                }}
              >
                Assign {recipes.minimal.name}
              </button>
            </div>
          )}

          {recipes.bestRest && onAssignSingle && (
            <div className="domino-recipe">
              <div className="domino-recipe-head">
                <span className="tag">Most rest</span>
                <small>
                  {recipes.bestRest.minRest >= 48 * 60
                    ? "Day off around"
                    : `${formatHours(recipes.bestRest.minRest)} rest`}
                </small>
              </div>
              <strong>{recipes.bestRest.person.name}</strong>
              <span className="fine-print">
                Lowest fatigue load ·{" "}
                {formatHours(recipes.bestRest.person.hoursAfter)} that week.
              </span>
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onAssignSingle(recipes.bestRest!.person);
                }}
              >
                Assign {recipes.bestRest.person.name}
              </button>
            </div>
          )}
        </div>
      )}

      {activeChain && (
        <div className="domino-arc-card">
          <div className="domino-arc-head">
            <div>
              <h4>2-person zero-overtime chain</h4>
              <p className="fine-print">
                Relieves {activeChain.empAName} of{" "}
                {positionLabel(activeChain.shiftA)} (
                {dayTitle(activeChain.shiftA.schedule_date)}) so neither person
                triggers overtime.
              </p>
            </div>
            {chains.length > 1 && (
              <div className="cluster" role="group" aria-label="Chain option">
                {chains.map((chain, idx) => (
                  <button
                    key={chain.id}
                    type="button"
                    className={`pill${idx === selectedIndex ? " is-selected" : ""}`}
                    aria-pressed={idx === selectedIndex}
                    onClick={() => setSelectedIndex(idx)}
                  >
                    Option {idx + 1}
                  </button>
                ))}
              </div>
            )}
          </div>

          {compact ? (
            <ol className="domino-vertical-steps">
              <li>
                <span className="tag">1. Cover</span>
                <strong>{activeChain.empBName}</strong> takes{" "}
                <b>{positionLabel(activeChain.shiftA)}</b> (
                {dayTitle(activeChain.shiftA.schedule_date)}{" "}
                {boardShiftClock(activeChain.shiftA)}) ·{" "}
                {formatHours(activeChain.cover.hoursBefore)} →{" "}
                {formatHours(activeChain.cover.hoursAfter)}
              </li>
              <li>
                <span className="tag">2. Move</span>
                <strong>{activeChain.empAName}</strong> moves to{" "}
                <b>{targetTitle}</b> ({targetDay}) ·{" "}
                {formatHours(activeChain.aWeeklyBefore)} →{" "}
                {formatHours(activeChain.aWeeklyAfter)}
              </li>
            </ol>
          ) : (
            <div className="domino-svg-wrap">
              <svg
                viewBox="0 0 690 132"
                className="domino-svg"
                role="img"
                aria-label={`${activeChain.empBName} takes ${positionLabel(activeChain.shiftA)} on ${dayTitle(activeChain.shiftA.schedule_date)}, freeing ${activeChain.empAName} to take ${targetTitle} on ${targetDay}`}
              >
                <defs>
                  <marker
                    id="domino-arrow"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--highlight)" />
                  </marker>
                </defs>

                {/* Arc 1: Emp B -> Shift A */}
                <path
                  d="M 188 58 C 214 16, 244 16, 262 46"
                  fill="none"
                  stroke="var(--highlight)"
                  strokeWidth="2.5"
                  strokeDasharray="5 3"
                  markerEnd="url(#domino-arrow)"
                />
                <text
                  x="224"
                  y="21"
                  textAnchor="middle"
                  className="domino-arc-lbl"
                >
                  1. Covers
                </text>

                {/* Arc 2: Shift A (Emp A) -> Open Target */}
                <path
                  d="M 436 58 C 462 16, 492 16, 510 46"
                  fill="none"
                  stroke="var(--highlight)"
                  strokeWidth="2.5"
                  markerEnd="url(#domino-arrow)"
                />
                <text
                  x="472"
                  y="21"
                  textAnchor="middle"
                  className="domino-arc-lbl"
                >
                  2. Moves to
                </text>

                {/* Node 1: Cover (Employee B) */}
                <g transform="translate(8, 36)">
                  <title>{`${activeChain.empBName}: ${formatHours(activeChain.cover.hoursBefore)} → ${formatHours(activeChain.cover.hoursAfter)}`}</title>
                  <rect
                    width="180"
                    height="84"
                    rx="10"
                    className="domino-node is-cover"
                  />
                  <text x="12" y="24" className="domino-node-kicker">
                    COVER STAFF
                  </text>
                  <text x="12" y="46" className="domino-node-title">
                    {activeChain.empBName.length > 20
                      ? `${activeChain.empBName.slice(0, 19)}…`
                      : activeChain.empBName}
                  </text>
                  <text x="12" y="68" className="domino-node-meta">
                    {formatHours(activeChain.cover.hoursBefore)} →{" "}
                    {formatHours(activeChain.cover.hoursAfter)} · 0h OT
                  </text>
                </g>

                {/* Node 2: Shift A (Bridge Shift) */}
                <g transform="translate(254, 36)">
                  <title>{`${positionLabel(activeChain.shiftA)} on ${dayTitle(activeChain.shiftA.schedule_date)} (${boardShiftClock(activeChain.shiftA)})`}</title>
                  <rect
                    width="182"
                    height="84"
                    rx="10"
                    className="domino-node is-bridge"
                  />
                  <text x="12" y="24" className="domino-node-kicker">
                    BRIDGE SHIFT
                  </text>
                  <text x="12" y="46" className="domino-node-title">
                    {positionLabel(activeChain.shiftA).length > 20
                      ? `${positionLabel(activeChain.shiftA).slice(0, 19)}…`
                      : positionLabel(activeChain.shiftA)}
                  </text>
                  <text x="12" y="68" className="domino-node-meta">
                    {dayTitle(activeChain.shiftA.schedule_date)} ·{" "}
                    {boardShiftClock(activeChain.shiftA)}
                  </text>
                </g>

                {/* Node 3: Open Target */}
                <g transform="translate(502, 36)">
                  <title>{`${targetTitle} (${targetDay}): ${activeChain.empAName} ${formatHours(activeChain.aWeeklyBefore)} → ${formatHours(activeChain.aWeeklyAfter)}`}</title>
                  <rect
                    width="180"
                    height="84"
                    rx="10"
                    className="domino-node is-target"
                  />
                  <text x="12" y="24" className="domino-node-kicker">
                    OPEN TARGET
                  </text>
                  <text x="12" y="46" className="domino-node-title">
                    {targetTitle.length > 20
                      ? `${targetTitle.slice(0, 19)}…`
                      : targetTitle}
                  </text>
                  <text x="12" y="68" className="domino-node-meta">
                    {activeChain.empAName.split(/\s+/)[0]} ·{" "}
                    {formatHours(activeChain.aWeeklyBefore)} →{" "}
                    {formatHours(activeChain.aWeeklyAfter)}
                  </text>
                </g>
              </svg>
            </div>
          )}

          <div className="domino-arc-foot">
            <span className="fine-print">
              Saves both reassignments as one atomic step (Ctrl+Z undoes both).
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              aria-disabled={busy || moves.isOld || undefined}
              onClick={() => {
                if (!busy && !moves.isOld) onApplyDomino(activeChain);
              }}
            >
              Apply 2-person move
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
