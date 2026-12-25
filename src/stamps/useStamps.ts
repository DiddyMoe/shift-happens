import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { useLocalToday } from "../hooks/useLocalToday";
import { announce, useAnnouncement } from "../lib/announce";
import { isOpen, type AssignmentIndex } from "../lib/board";
import {
  hoursChange,
  rankCandidates,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { isTypingTarget } from "../lib/dialogFocus";
import { formatHours, hoursText } from "../lib/duration";
import type { TimeOfDay } from "../lib/employees";
import type { EditorOutcome } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { timeOfDayOf } from "../lib/timeOfDay";
import {
  boardCellKey,
  type BoardCellMark,
  type BoardFocus,
} from "../schedule/boardFocus";
import { shiftPlace } from "../schedule/editSentence";
import { useAssignmentCandidates } from "../schedule/useAssignmentCandidates";
import type { EditCommand, EditFeedback } from "../schedule/useAssignmentEdits";
import { useStableHandler } from "../schedule/useStableHandler";

interface Session {
  /** The board it was started on. It ends on any other. */
  readonly board: string;
  /** The shift picked up last. Once it is filled, the next open one is up. */
  readonly picked: string | null;
  /** Filled since the start. They stay in the bar, checked off. */
  readonly placed: readonly string[];
}

/** Only the first nine have a number key. */
const NUMBERED = 9;
const canPlace = (row: Assignment) => isOpen(row) && !row.locked;
const matchesBand = (row: Assignment, band: "all" | TimeOfDay) =>
  band === "all" || timeOfDayOf(row) === band;

/** The open shift that follows this one in the active time-of-day filter, going round at the end. */
function openAfter(
  { openRows, indexOf }: AssignmentIndex,
  id: string,
  band: "all" | TimeOfDay = "all",
) {
  const open = openRows.filter(
    (row) => canPlace(row) && row.id !== id && matchesBand(row, band),
  );
  const at = indexOf(id);
  return open.find((row) => indexOf(row.id) > at) ?? open[0] ?? null;
}

/** How many people could take the shift, and how many of them cleanly. */
function countSentence(people: readonly RankedCandidate[]) {
  const all = `${plural(people.length, "person", "people")} could take it`;
  const clean = people.filter((person) => person.tone === "ready").length;
  if (clean === people.length) return `${all}.`;
  if (clean) return `${all}, ${clean} without a warning.`;
  return people.length === 1
    ? `${all}, with a warning.`
    : `${all}, each with a warning.`;
}

function lockedSentence(locked: readonly Assignment[]) {
  const [first] = locked;
  if (!first) return null;
  return locked.length === 1
    ? `${shiftPlace(first)} is locked. Unlock it to fill it.`
    : `${locked.length} open shifts are locked. Unlock them to fill them.`;
}

function markOf(
  person: RankedCandidate,
  place: string,
  ready: boolean,
  onPlace: (person: RankedCandidate) => void,
): BoardCellMark {
  const { name, tone, reasons, summary, hoursAfter } = person;
  const hours = hoursChange(person);
  return {
    label: formatHours(hoursAfter),
    // To a tenth of an hour, so that it fits a day at six weeks.
    short: hoursText(Math.round(hoursAfter / 6) * 6),
    note: reasons[0]?.tag ?? "ready",
    title: `${name}: ${hours}, ${summary}`,
    tone,
    action: {
      label: `Assign ${place} to ${name}, ${hours}, ${summary}`,
      onSelect: () => onPlace(person),
      disabled: !ready,
    },
  };
}

/** Up and Down go from one lit cell to the next, past everyone who is dimmed. */
function stepsToMark(event: KeyboardEvent) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  const { target } = event;
  if (
    !step ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !(target instanceof Element)
  )
    return false;
  const marks = [...document.querySelectorAll<HTMLElement>("button.sb-mark")];
  const at = marks.findIndex((mark) => mark === target);
  if (at < 0) return false;
  event.preventDefault();
  event.stopPropagation();
  marks[at + step]?.focus();
  return true;
}

/**
 * The mode that fills open shifts one after another. One is picked up in the
 * bar, the board keeps only the people lit who could take it, and a click on
 * one of them places it. Then the next one is up.
 */
export function useStamps({
  plan,
  board,
  interrupted,
  busy,
  refresh,
  boardFocus,
  setBoardFocus,
  setFeedback,
  focusAfterRender,
  title,
  onStart,
  onShowDay,
  onPlace,
}: {
  plan: {
    readonly schedule: Schedule;
    readonly roster: AssignmentIndex;
    readonly policy: SchedulingPolicy;
  } | null;
  /** The staff board on screen. Null where shifts cannot be stamped. */
  board: string | null;
  /** Another tool is open now, which ends this one. */
  interrupted: boolean;
  busy: boolean;
  /** Null while what decides who can work is being read again. */
  refresh: number | null;
  boardFocus: BoardFocus | null;
  setBoardFocus: Dispatch<SetStateAction<BoardFocus | null>>;
  setFeedback: Dispatch<SetStateAction<EditFeedback | null>>;
  focusAfterRender: (
    target: () => HTMLElement | null | undefined,
    onlyIfLost?: boolean,
  ) => void;
  title: RefObject<HTMLElement | null>;
  /** Closes the other tools and clears what they put on the board. */
  onStart: () => void;
  /** Moves the board to the picked shift's day. */
  onShowDay: () => void;
  /** Saves it. Any warning that is not in `shown` asks first. */
  onPlace: (
    shift: Assignment,
    employeeId: string,
    shown: readonly string[],
  ) => void;
}) {
  const today = useLocalToday();
  const [session, setSession] = useState<Session | null>(null);
  const [bandFilter, setBandFilterRaw] = useState<"all" | TimeOfDay>("all");
  const isOn =
    session !== null &&
    session.board === board &&
    !interrupted &&
    (boardFocus === null || boardFocus.source === "stamps");
  if (session && !isOn) {
    setSession(null);
    if (bandFilter !== "all") setBandFilterRaw("all");
  }

  const roster = plan?.roster;
  const picked = isOn && session.picked ? roster?.get(session.picked) : null;
  const shift =
    !isOn || !roster
      ? null
      : picked && canPlace(picked) && matchesBand(picked, bandFilter)
        ? picked
        : (openAfter(roster, session.picked ?? "", bandFilter) ??
          (picked && canPlace(picked) ? picked : null));
  const list = useMemo(
    () =>
      isOn && roster
        ? roster.rows.filter(
            (row) =>
              canPlace(row) ||
              (!isOpen(row) && session.placed.includes(row.id)),
          )
        : [],
    [isOn, roster, session],
  );
  const visibleList = useMemo(
    () =>
      bandFilter === "all"
        ? list
        : list.filter((row) => row === shift || matchesBand(row, bandFilter)),
    [list, bandFilter, shift],
  );
  function setBandFilter(nextBand: "all" | TimeOfDay) {
    setBandFilterRaw(nextBand);
    if (isOn && roster && session) {
      const current = session.picked ? roster.get(session.picked) : null;
      if (!current || !canPlace(current) || !matchesBand(current, nextBand)) {
        const firstInBand = roster.openRows.find(
          (row) => canPlace(row) && matchesBand(row, nextBand),
        );
        if (firstInBand) {
          setSession({ ...session, picked: firstInBand.id });
          onShowDay();
        }
      }
    }
  }

  const { data, previous, error } = useAssignmentCandidates(
    plan?.schedule,
    shift,
    refresh,
  );
  // An unrelated save checks everyone again. The last answer stays up
  // meanwhile, but nothing in it can be clicked.
  const read = data ?? previous;
  const ready = data !== null;
  const policy = plan?.policy;
  const lit = useMemo(
    () =>
      read && shift && roster && policy
        ? rankCandidates(read.candidates, shift, roster, policy).filter(
            (person) => person.tone !== "off",
          )
        : null,
    [read, shift, roster, policy],
  );

  const place = useStableHandler((person: RankedCandidate) => {
    if (!shift || !ready || busy) return;
    onPlace(
      shift,
      person.employeeId,
      person.candidate.warnings.map((warning) => warning.warning_id),
    );
  });
  // Until the check is back nobody is lit, so nobody looks like a choice.
  const view = useMemo<BoardFocus | null>(() => {
    if (!shift) return null;
    const date = shift.schedule_date;
    const people = lit ?? [];
    return {
      source: "stamps",
      date,
      period: timeOfDayOf(shift),
      litEmployees: new Set(people.map((person) => person.employeeId)),
      marks: new Map(
        people.map((person) => [
          boardCellKey(person.employeeId, date),
          markOf(person, shiftPlace(shift), ready, place),
        ]),
      ),
    };
  }, [shift, lit, ready, place]);
  useEffect(() => {
    if (!view) return;
    setBoardFocus(view);
    return () => setBoardFocus((shown) => (shown === view ? null : shown));
  }, [view, setBoardFocus]);

  const locked = lockedSentence(
    isOn && roster ? roster.openRows.filter((row) => row.locked) : [],
  );
  const nobody = shift && ready && lit?.length === 0;
  let message: string | null = null;
  if (!isOn || !roster) message = null;
  else if (roster.rows.length === 0)
    message = "This schedule has no shifts yet. Add one first.";
  else if (shift && error)
    message = `Couldn’t check who can take ${shiftPlace(shift)}. ${error}`;
  else if (nobody) message = `Nobody is free to take ${shiftPlace(shift)}.`;
  else if (shift)
    message =
      ready && lit
        ? [countSentence(lit), locked].filter(Boolean).join(" ")
        : null;
  else if (locked) message = locked;
  else
    message = session.placed.length
      ? "Every shift is filled."
      : "This schedule has no open shifts.";
  useAnnouncement(message, "polite", shift?.id);

  const bar = useRef<HTMLDivElement>(null);
  /** The last input was a key, so focus goes along with the work. */
  const byKeys = useRef(false);
  /** The best choice still has to come into view, or also take the focus. */
  const seekBest = useRef<"show" | "focus" | null>(null);
  const inBar = () =>
    bar.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
    bar.current?.querySelector<HTMLElement>("[data-stamps-done]");
  /** Go on at the shift that is up now, then at the best choice for it. */
  function goOn() {
    seekBest.current = byKeys.current ? "focus" : "show";
    focusAfterRender(inBar, !byKeys.current);
  }
  useEffect(() => {
    if (!seekBest.current || !view || boardFocus !== view || !ready) return;
    const takesFocus = seekBest.current === "focus";
    seekBest.current = null;
    const [best] = lit ?? [];
    const cell = best && view.date && boardCellKey(best.employeeId, view.date);
    const button = cell
      ? document.querySelector<HTMLElement>(
          `button[data-board-key="${CSS.escape(`mark-${cell}`)}"]`,
        )
      : null;
    if (takesFocus && bar.current?.contains(document.activeElement))
      button?.focus();
    else button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  function start(wanted?: string) {
    if (!board || !roster || busy) return;
    const open = roster.openRows.filter(canPlace);
    const first =
      open.find((row) => row.id === wanted) ??
      open.find((row) => row.schedule_date >= today) ??
      open[0];
    onStart();
    setSession({ board, picked: first?.id ?? null, placed: [] });
    onShowDay();
    seekBest.current = "show";
    focusAfterRender(inBar);
  }
  function finish() {
    if (!session) return;
    const active = document.activeElement;
    setSession(null);
    setBoardFocus(null);
    announce("Stopped stamping open shifts.");
    focusAfterRender(
      () =>
        document.querySelector<HTMLElement>("[data-stamps-start]") ??
        title.current,
      !active?.closest(".stamp-bar, .sb-mark"),
    );
  }
  function toggle(wanted?: string) {
    if (isOn) finish();
    else start(wanted);
  }
  /** Picks up another open shift. False when it cannot be, or the mode is off. */
  function pick(id: string) {
    const row = roster?.get(id);
    if (!isOn || !row || !canPlace(row)) return false;
    setSession({ ...session, picked: id });
    onShowDay();
    goOn();
    return true;
  }
  const next =
    isOn && roster && shift ? openAfter(roster, shift.id, bandFilter) : null;

  /** Takes over after a save that filled an open shift, or undid that. */
  const saved = useStableHandler(
    (command: EditCommand, { assignment }: EditorOutcome) => {
      const before = roster?.get(assignment.id);
      if (!isOn || !roster || !before) return false;
      const { id } = assignment;
      const opened = assignment.open_shift;
      if (opened === before.open_shift) return false;
      if (opened && command.kind !== "replay") return false;
      const others = session.placed.filter((other) => other !== id);
      setSession({
        ...session,
        picked: id,
        placed: opened ? others : [...others, id],
      });
      const following = opened ? null : openAfter(roster, id, bandFilter);
      if (following)
        setFeedback(
          (current) =>
            current && { ...current, then: `Next: ${shiftPlace(following)}.` },
        );
      if (opened) onShowDay();
      goOn();
      return true;
    },
  );

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      isTypingTarget(event.target) ||
      document.querySelector("dialog[open], :popover-open")
    )
      return;
    if (event.key.toLowerCase() === "b") {
      event.preventDefault();
      toggle();
      return;
    }
    const unfilled = visibleList.filter((item) => item.open_shift);
    const row = /^[1-9]$/.test(event.key)
      ? unfilled[Number(event.key) - 1]
      : null;
    if (row && pick(row.id)) event.preventDefault();
  });
  const offered = board !== null;
  useEffect(() => {
    if (!offered) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [offered]);
  useEffect(() => {
    if (!isOn) return;
    function onKeyDown(event: KeyboardEvent) {
      byKeys.current = true;
      if (stepsToMark(event)) return;
      // Focus moves on by itself, so a held Enter would place shift after shift.
      if (
        event.repeat &&
        event.key === "Enter" &&
        event.target instanceof Element &&
        event.target.closest(".stamp-bar, .sb-mark")
      )
        event.preventDefault();
    }
    const onPointerDown = () => {
      byKeys.current = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [isOn]);

  const bestClean = lit?.find((person) => person.tone === "ready") ?? null;

  return {
    isOn,
    bar,
    /** The open shifts in schedule order, with the ones filled meanwhile. */
    list,
    /** The subset matching the active Day/Eve/Night band filter. */
    visibleList,
    bandFilter,
    setBandFilter,
    numbered: NUMBERED,
    /** The one that is picked up. */
    shift,
    /** Top zero-warning candidate for the active stamp, when ready. */
    bestClean: ready && !busy ? bestClean : null,
    placeBestClean: () => {
      if (bestClean) place(bestClean);
    },
    message,
    /** What a click on each lit cell would do. */
    marks: view?.marks,
    /** What the bar offers beside its message. */
    problem: shift && error ? "error" : nobody ? "nobody" : null,
    isChecking: shift !== null && !read && !error,
    skip: next && (() => pick(next.id)),
    toggle,
    finish,
    pick,
    saved,
  } as const;
}
