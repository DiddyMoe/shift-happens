import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoadError } from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import { type AssignmentIndex, positionLabel } from "../lib/board";
import {
  type CandidateReason,
  hoursChange,
  type RankedCandidate,
  WEEKEND_OFF,
  whyNot,
} from "../lib/candidateRanking";
import { hoursText } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { plural } from "../lib/text";
import type { TwoPersonMove, TwoPersonMoves } from "./useTwoPersonMoves";

/** Shown at once. The others wait under "4 more". */
const FIRST_NAMES = 5;
const PAGE_SIZE = 50;
/** From here on, finding a name takes a search field. */
const SEARCH_FROM = 21;
/** A longer list of who cannot starts closed. */
const NAMES_OFF = 12;

function leadText(ready: number, caution: number, hasMoves: boolean) {
  if (ready) {
    const who =
      ready === 1
        ? "1 person is ready to take it."
        : `${ready} people are ready to take it.`;
    return caution
      ? `${who} The rest come with a trade-off, smallest first.`
      : who;
  }
  if (caution)
    return `Nobody is free without a trade-off.${caution > 1 ? " Smallest one first." : ""}`;
  return hasMoves
    ? "Nobody can take it without moving another shift."
    : "Nobody can take it.";
}

/** "4 more, all with overtime or short rest" */
function moreText(people: readonly RankedCandidate[]) {
  const ready = people.filter((person) => person.tone === "ready").length;
  const caution = people.length - ready;
  if (!caution) return `${people.length} more, all ready`;
  if (ready)
    return `${people.length} more, ${ready} ready and ${caution} with a trade-off`;
  const kinds = [...new Set(people.map((p) => p.reasons[0]?.kind ?? ""))];
  const last = kinds.at(-1) ?? "";
  return `${people.length} more, all with ${
    kinds.length > 3 || !last
      ? "a bigger trade-off"
      : kinds.length === 1
        ? last
        : `${kinds.slice(0, -1).join(", ")} or ${last}`
  }`;
}

/** "No overtime. Hana goes from 24 to 32 h and works a weekend off." */
function coverText(name: string, cover: RankedCandidate) {
  const isWeekend = (reason: CandidateReason) => reason.kind === WEEKEND_OFF;
  const other = cover.reasons
    .filter((reason) => !isWeekend(reason))
    .map((reason) => reason.text)
    .join(", ");
  return `No overtime. ${name} goes from ${hoursText(cover.hoursBefore)} to ${hoursText(cover.hoursAfter)}\u00a0h${cover.reasons.some(isWeekend) ? " and works a weekend off" : ""}.${other && ` ${other.charAt(0).toUpperCase()}${other.slice(1)}.`}`;
}

function Row({
  name,
  hours,
  reason,
  isOn,
  action,
  label,
  waiting,
  onPick,
  onPreview,
  onAction,
}: {
  name: string;
  hours?: string;
  reason: string;
  isOn: boolean;
  /** Left out when the shift cannot be given to them. */
  action?: string;
  label?: string;
  waiting: boolean;
  onPick: () => void;
  onPreview: (isShown: boolean) => void;
  onAction?: () => void;
}) {
  return (
    <li
      className={`as-row${isOn ? " is-on" : ""}`}
      // Not on enter: after an edit the list can move under a pointer that
      // stays still.
      onMouseMove={() => onPreview(true)}
      onMouseLeave={() => onPreview(false)}
      onFocus={() => onPreview(true)}
      onBlur={() => onPreview(false)}
    >
      <button
        type="button"
        className="as-pick"
        aria-pressed={isOn}
        onClick={onPick}
      >
        <b>{name}</b>
        {hours && <span className="as-hours">{hours}</span>}
        <small>{reason}</small>
      </button>
      {isOn && action && (
        <button
          type="button"
          className="btn btn-primary btn-sm as-go"
          aria-label={label}
          aria-disabled={waiting || undefined}
          onClick={(event) => {
            // The second click of a double click would answer the next question.
            if (!waiting && event.detail <= 1) onAction?.();
          }}
        >
          {action}
        </button>
      )}
    </li>
  );
}

/** Everyone for the shift in the panel, best choice first, then a move of two
 * people, then who cannot and why. */
export function AssignNames({
  row,
  ranked,
  moves,
  pick,
  chain,
  isChosen,
  roster,
  waiting,
  onReload,
  onPick,
  onPreview,
  onAssign,
  onApplyDomino,
}: {
  row: Assignment;
  ranked: readonly RankedCandidate[];
  moves: TwoPersonMoves;
  pick: RankedCandidate | null;
  chain: TwoPersonMove | null;
  isChosen: boolean;
  roster: AssignmentIndex;
  waiting: boolean;
  onReload: () => void;
  onPick: (id: string) => void;
  onPreview: (id: string) => void;
  onAssign: (person: RankedCandidate) => void;
  onApplyDomino: (chain: TwoPersonMove) => void;
}) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const list = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const { employeesById, findStaffIds } = roster;
  const short = useMemo(
    () => shortNames([...employeesById.values()]),
    [employeesById],
  );

  const { able, off } = useMemo(() => {
    const matches = findStaffIds(search);
    const found = matches
      ? ranked.filter((person) => matches.has(person.employeeId))
      : ranked;
    return {
      able: found.filter((person) => person.tone !== "off"),
      off: found.filter((person) => person.tone === "off"),
    };
  }, [ranked, search, findStaffIds]);
  const isSearching = search.trim() !== "";
  // One name takes no more room than the line that would hide it.
  const split =
    isSearching || able.length <= FIRST_NAMES + 1 ? able.length : FIRST_NAMES;
  const more = able.slice(split);
  const pickId = pick?.employeeId ?? "";

  // Someone chosen in Issues or Free staff can be further down.
  const foldedId = more.some((p) => p.employeeId === pickId) ? pickId : "";
  const [seenId, setSeenId] = useState("");
  const [isMoreOpen, setMoreOpen] = useState(false);
  if (foldedId !== seenId) {
    setSeenId(foldedId);
    if (foldedId) setMoreOpen(true);
  }
  const [isOffOpen, setOffOpen] = useState(false);

  const chosenId = isChosen ? (chain?.id ?? pickId) : "";
  useEffect(() => {
    if (!chosenId) return;
    const button = list.current?.querySelector<HTMLButtonElement>(
      ".as-row.is-on .as-pick",
    );
    if (!button || button === document.activeElement) return;
    button.scrollIntoView({ block: "nearest" });
    // The button that opened this shift is gone by now.
    if (!document.activeElement || document.activeElement === document.body)
      button.focus({ preventScroll: true });
  }, [chosenId]);

  const ready = ranked.filter((person) => person.tone === "ready").length;
  const caution = ranked.filter((person) => person.tone === "caution").length;
  const lead = leadText(ready, caution, moves.list.length > 0);
  useAnnouncement(lead, "polite", ranked);

  const nameOf = (id: string, name: string) => short.get(id) ?? name;
  const renderPerson = (person: RankedCandidate) => {
    const isOn = person.employeeId === pickId;
    const hours = hoursChange(person);
    const action = person.tone === "off" ? "Assign anyway" : "Assign";
    return (
      <Row
        key={person.employeeId}
        name={person.name}
        {...(person.assignable && {
          hours,
          action,
          label: `${action === "Assign" ? "Assign" : "Assign anyway:"} ${person.name}, ${hours}, ${person.summary}`,
        })}
        reason={person.summary}
        isOn={isOn}
        waiting={waiting}
        // An open shift always has a choice ready, so a click never takes it.
        onPick={() => onPick(isOn && !row.open_shift ? "" : person.employeeId)}
        onPreview={(isShown) => onPreview(isShown ? person.employeeId : "")}
        onAction={() => onAssign(person)}
      />
    );
  };
  const renderPage = (people: readonly RankedCandidate[]) => {
    const page = people.slice(0, limit);
    if (pick && people.length > limit && people.indexOf(pick) >= limit)
      page.push(pick);
    return (
      <>
        <ol className="as-list">{page.map(renderPerson)}</ol>
        {people.length > page.length && (
          <button
            type="button"
            className="btn btn-sm as-more"
            onClick={(event) => {
              const names = event.currentTarget.previousElementSibling;
              setLimit(limit + PAGE_SIZE);
              // The button goes with the last page, so the first name that page
              // adds takes the focus.
              focusAfterRender(
                () => names?.children[limit]?.querySelector("button"),
                true,
              );
            }}
          >
            Show more names ({page.length} of {people.length} shown)
          </button>
        )}
      </>
    );
  };

  const sentence = (people: readonly RankedCandidate[]): ReactNode =>
    people.map((person, i) => (
      <span key={person.employeeId}>
        <button
          type="button"
          className="as-name"
          aria-pressed={person.employeeId === pickId}
          onClick={() =>
            onPick(person.employeeId === pickId ? "" : person.employeeId)
          }
        >
          {nameOf(person.employeeId, person.name)}
        </button>{" "}
        {whyNot(person)}
        {i < people.length - 1 ? ", " : ". "}
      </span>
    ));
  const working = off.filter((person) => person.clash);
  const blocked = off.filter((person) => !person.clash);
  const isLongOff = off.length > NAMES_OFF && !isSearching;
  const offPick = pick?.tone === "off" ? pick : null;
  const offText = (
    <p className="as-no">
      {sentence(working)}
      {sentence(blocked)}
    </p>
  );

  return (
    <div ref={list}>
      <p className="as-lead">{lead}</p>
      {(ranked.length >= SEARCH_FROM || isSearching) && (
        <div className="as-search">
          <input
            type="search"
            placeholder="Find a name…"
            aria-label="Find a name"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setLimit(PAGE_SIZE);
            }}
            onKeyDown={(event) => {
              // Escape clears the search first, and closes the panel after that.
              if (event.key !== "Escape" || !search) return;
              event.preventDefault();
              setSearch("");
              setLimit(PAGE_SIZE);
            }}
          />
        </div>
      )}
      {split > 0 && renderPage(able.slice(0, split))}
      {more.length > 0 && (
        <details
          className="as-fold"
          open={isMoreOpen}
          onToggle={(event) => setMoreOpen(event.currentTarget.open)}
        >
          <summary>{moreText(more)}</summary>
          {isMoreOpen && renderPage(more)}
        </details>
      )}
      {isSearching && !able.length && !off.length && (
        <p className="as-no">Nobody has that name.</p>
      )}

      {moves.list.length > 0 && !isSearching && (
        <>
          <h3>Or move two people</h3>
          <ol className="as-list">
            {moves.list.map((c) => {
              const a = nameOf(c.empAId, c.empAName);
              const b = nameOf(c.empBId, c.empBName);
              const day = c.shiftA.schedule_date;
              const name = `${a} takes ${positionLabel(row)}, ${b} covers ${a}’s ${positionLabel(c.shiftA)}${
                day === row.schedule_date ? "" : ` on ${dayTitle(day)}`
              }`;
              const isOn = c.id === chain?.id;
              return (
                <Row
                  key={c.id}
                  name={name}
                  reason={coverText(b, c.cover)}
                  isOn={isOn}
                  action="Apply both"
                  label={`Apply both: ${name}`}
                  waiting={waiting || moves.isOld}
                  onPick={() => onPick(isOn ? "" : c.id)}
                  onPreview={(isShown) => onPreview(isShown ? c.id : "")}
                  onAction={() => onApplyDomino(c)}
                />
              );
            })}
          </ol>
        </>
      )}
      {moves.hasFailed && !moves.isOld && (
        <LoadError
          message="Some moves of two people could not be checked."
          onRetry={onReload}
        />
      )}

      {off.length > 0 && (
        <>
          <h3>Not available</h3>
          {isLongOff ? (
            <details
              className="as-fold"
              open={isOffOpen}
              onToggle={(event) => setOffOpen(event.currentTarget.open)}
            >
              <summary>{plural(off.length, "person", "people")}</summary>
              {isOffOpen && offText}
            </details>
          ) : (
            offText
          )}
          {offPick && off.includes(offPick) && (
            <ol className="as-list">{renderPerson(offPick)}</ol>
          )}
        </>
      )}
    </div>
  );
}
