import {
  use,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  type RefObject,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { SearchIcon } from "../components/icons";
import { useLocalToday } from "../hooks/useLocalToday";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import type { BoardFocus } from "../schedule/boardFocus";
import type { useAssignmentEdits } from "../schedule/useAssignmentEdits";
import type { BoardView } from "../schedule/useBoardPreferences";
import type { RunOperation } from "../schedule/useWorkspaceOperation";
import { CommandActionsContext } from "./commandActions";
import { CommandOptions } from "./CommandOptions";
import {
  hasWord,
  readRecents,
  recordRecent,
  searchCommands,
  useCommandItems,
  type CommandItem,
} from "./commands";
import { examplesFor } from "./examples";
import { carriedText, carryText } from "./opener";
import { movesOf, outcomeOf, sameRequest, spoken } from "./outcome";
import { buildBook, parse } from "./parse";
import { previewKey, previewOf } from "./preview";
import { resolve, type ReadOnly } from "./resolve";
import { useChangeCheck } from "./useChangeCheck";
import { backText, useSaving, type OpenPlan } from "./useSaving";
import type { TypeItHandle } from "./useTypeIt";

/** The board follows once typing pauses, because it can be large. Every letter
 * starts this wait and the next one again, also one that changes nothing. */
const BOARD_DELAY_MS = 150;
/** Longer than between two letters, so that nothing is read out in between. */
const SPEAK_DELAY_MS = 700;

interface Option {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
}

const onBoard = (selector: string) =>
  document.querySelector<HTMLElement>(`.sb-wrap ${selector}`);
const nameOf = (employeeId: string) =>
  onBoard(`button[data-board-key="name-${CSS.escape(employeeId)}"]`);
/** The topmost thing on this day that can take the focus. */
const placeOn = (date: string, { openRows, rows }: AssignmentIndex) => {
  const shiftOf = (from: readonly Assignment[]) => {
    const row = from.find((one) => one.schedule_date === date);
    return row && onBoard(`button[data-board-key="shift-${row.id}"]`);
  };
  return (
    shiftOf(openRows) ??
    onBoard(`button[data-board-key$="${date}"]:not([data-board-key^="cov"])`) ??
    shiftOf(rows) ??
    document.querySelector<HTMLElement>(`[data-day="${date}"] button`) ??
    onBoard(`button[data-board-key="coverage-${date}"]`)
  );
};
/** A click on a choice leaves the caret in the field. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

function whyReadOnly({ status, archived_at }: Schedule): ReadOnly | null {
  if (archived_at)
    return {
      text: "This schedule is archived, so it can’t be changed.",
      callOff: false,
    };
  return status === "final"
    ? {
        text: "This schedule is final. Reopen it as a draft to change it.",
        callOff: true,
      }
    : null;
}

interface StagedCommand {
  readonly effect: string;
  readonly id: number;
  readonly text: string;
  readonly label: string;
}

const isStageableKind = (kind: string | undefined): boolean =>
  kind === "assign" || kind === "open" || kind === "swap" || kind === "off";

/**
 * The floating omni-composer at the bottom of the board. It shows color-coded
 * parsed tokens, previews changes live on the board, supports multi-action
 * batch staging (Shift+Enter or "+ Stage"), and saves sequentially with full
 * rule checks.
 */
export function TypeItBar({
  ref,
  plan,
  schedules,
  view,
  busy,
  refresh,
  field,
  edits,
  runOperation,
  setBoardFocus,
  setFeedback,
  onStep,
  onReload,
  onView,
  onCallOff,
  onFound,
  onClose,
}: {
  ref: Ref<TypeItHandle>;
  plan: OpenPlan;
  schedules: readonly Schedule[];
  view: BoardView;
  busy: boolean;
  /** Null while what decides who can work is being read again. */
  refresh: number | null;
  field: RefObject<HTMLInputElement | null>;
  edits: Pick<
    ReturnType<typeof useAssignmentEdits>,
    "editFor" | "batchEdit" | "performSwap" | "undoSteps"
  >;
  runOperation: RunOperation;
  setBoardFocus: Dispatch<SetStateAction<BoardFocus | null>>;
  setFeedback: Parameters<typeof useSaving>[0]["setFeedback"];
  onStep: (direction: "undo" | "redo") => void;
  onReload: () => void;
  onView: (view: BoardView) => void;
  onCallOff: (shift: string, absent: string) => void;
  /** Closes the field and goes on at this place of the board. */
  onFound: (find: () => HTMLElement | null) => void;
  /** Closes the field and goes back to where the focus was. */
  onClose: () => void;
}) {
  const { schedule, roster, policy } = plan;
  const actions = use(CommandActionsContext);
  if (!actions) throw new Error("The field needs the shell's actions.");
  const navigate = useNavigate();
  const id = useId();
  const today = useLocalToday();
  const [text, setText] = useState(() => carriedText(schedule.id) ?? "");
  /** Typed in since the field opened or the last change was saved. */
  const [isTouched, setTouched] = useState(false);
  /** The highlighted option. Null for the usual one, -1 for none. */
  const [cursor, setCursor] = useState<number | null>(null);
  /** "auto" lists pages and actions when the text is not a change. */
  const [list, setList] = useState<"auto" | "open" | "closed">("auto");
  const [recentIds] = useState(readRecents);
  const mainButton = useRef<HTMLButtonElement>(null);
  const isKeyboard = useRef(false);
  /** The view that a preview left. It comes back if nothing is saved. */
  const [leftView, setLeftView] = useState<BoardView | null>(null);
  /** Multi-action staged queue executed sequentially with fresh revisions. */
  const [staged, setStaged] = useState<readonly StagedCommand[]>([]);
  const [applyingBatch, setApplyingBatch] = useState(false);
  const [confirmDiscardStaged, setConfirmDiscardStaged] = useState(false);
  const attemptedBatchId = useRef<number | null>(null);
  const nextStageId = useRef(1);
  const typed = text.trim();

  useEffect(() => field.current?.focus(), [field]);

  // What the text means
  const readOnly = useMemo(() => whyReadOnly(schedule), [schedule]);
  const { start_date: first, end_date: last } = schedule;
  const book = useMemo(
    () => buildBook(roster, { first, last, today }),
    [roster, first, last, today],
  );
  const others = useMemo(
    () => schedules.filter((s) => s.id !== schedule.id && !s.archived_at),
    [schedules, schedule.id],
  );
  const reading = useMemo(
    () => resolve(parse(typed, book), book, others, readOnly),
    [typed, book, others, readOnly],
  );
  const check = useChangeCheck(reading, schedule, roster, policy, refresh);
  const outcome = outcomeOf(reading, check, book, readOnly === null);
  const examples = useMemo(
    () => examplesFor(book, readOnly === null),
    [book, readOnly],
  );

  const { save, forget, timeOff, withShifts, takeBack } = useSaving({
    plan,
    busy,
    runOperation,
    setFeedback,
    edits,
    onSaved: (saved) => {
      if (text !== saved) return;
      setLeftView(null);
      if (applyingBatch) {
        attemptedBatchId.current = null;
        const rest = staged.slice(1);
        const nextItem = rest[0];
        if (nextItem) {
          setText(nextItem.text);
        } else {
          setApplyingBatch(false);
          setText("");
          setTouched(false);
          setCursor(null);
        }
        setStaged(rest);
        return;
      }
      setText("");
      setTouched(false);
      setCursor(null);
    },
  });

  function write(next: string) {
    forget();
    if (applyingBatch) setApplyingBatch(false);
    if (confirmDiscardStaged) setConfirmDiscardStaged(false);
    setText(next);
    setTouched(true);
    setCursor(null);
    setList("auto");
  }

  // Resolve against the live schedule, but only apply what was reviewed.
  // An open slot can now have a holder, or a name can resolve to another ID.
  function stagedEffect() {
    const { action } = reading;
    if (
      !action ||
      !isStageableKind(action.kind) ||
      !outcome.isReady ||
      !outcome.byEnter
    )
      return null;
    const moves = movesOf(action, check).map(([id, to]) => [
      id,
      roster.get(id)?.assigned_employee_id,
      to,
    ]);
    const request =
      action.kind === "off" && check.timeOff
        ? sameRequest(check.timeOff, action)
        : null;
    const timeOff =
      action.kind === "off"
        ? [
            action.id,
            action.first,
            action.last,
            request?.id,
            request?.revision,
            check.timeOff?.locked.map((r) => r.id),
            check.timeOff?.elsewhere.map((r) => r.id),
          ]
        : null;
    const warnings = (
      check.swap ?? (check.person ? [check.person] : [])
    ).flatMap((person) => person.candidate.warnings.map((w) => w.warning_id));
    return JSON.stringify([
      schedule.id,
      action.kind,
      moves,
      timeOff,
      warnings,
      outcome.tone,
    ]);
  }
  const canStage =
    typed !== "" &&
    !busy &&
    !applyingBatch &&
    !check.isChecking &&
    stagedEffect() !== null;

  function stageCurrent() {
    const effect = stagedEffect();
    if (!canStage || !effect) return;
    const summaryLabel =
      [reading.who, reading.what, reading.when].filter(Boolean).join(" · ") ||
      typed;
    const entry: StagedCommand = {
      effect,
      id: nextStageId.current++,
      text: typed,
      label: summaryLabel,
    };
    setStaged((prev) => [...prev, entry]);
    forget();
    setText("");
    setTouched(false);
    setCursor(null);
    field.current?.focus();
  }

  function startBatchApply() {
    if (staged.length === 0 || busy) return;
    attemptedBatchId.current = null;
    setApplyingBatch(true);
    setText(staged[0]!.text);
    setCursor(null);
    setList("closed");
  }

  // Advance sequential batch apply once rules check completes for the active staged item.
  // Each staged item is attempted at most once so a save error or warning-gated confirmation
  // pauses cleanly instead of looping every 40ms.
  const runBatchStep = useEffectEvent(() => {
    if (!applyingBatch || busy || check.isChecking) return;
    const head = staged[0];
    if (!head || text !== head.text) return;
    if (attemptedBatchId.current === head.id) {
      setApplyingBatch(false);
      return;
    }
    const { action } = reading;
    if (!action || stagedEffect() !== head.effect) {
      // Leave the changed command in the field for explicit review.
      setApplyingBatch(false);
      setStaged(staged.slice(1));
      setFeedback({
        message:
          "Batch paused. The next change no longer matches its preview. Review it before saving.",
        failed: true,
        stale: false,
      });
      field.current?.focus();
      return;
    }
    attemptedBatchId.current = head.id;
    save(action, check, book, text);
  });
  useEffect(() => {
    if (!applyingBatch) return;
    const timer = window.setTimeout(() => runBatchStep(), 40);
    return () => window.clearTimeout(timer);
  }, [applyingBatch, busy, check.isChecking, text, outcome.isReady]);

  // The board shows it before it is saved
  const preview = typed ? previewOf(reading, check, book) : null;
  const key = previewKey(preview);
  const shownKey = useRef<string | null>(null);
  function present() {
    if (shownKey.current === key) return;
    shownKey.current = key;
    const [person] = preview?.litEmployees ?? [];
    const changesShifts = Boolean(preview?.moves ?? reading.rank);
    if (view !== "employees" && (changesShifts || preview?.timeOff)) {
      setLeftView(view);
      onView("employees");
    }
    flushSync(() => setBoardFocus(preview));
    if (person === undefined) return;
    // The open shifts are the top row, and a change often fills or adds one.
    const board = document.querySelector(".sb-wrap");
    if (changesShifts) board?.scrollTo({ top: 0 });
    // The board has moved to the day. The names stick to its left edge, so
    // scrolling to one would move it back to the first day.
    const left = board?.scrollLeft ?? 0;
    nameOf(person)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    board?.scrollTo({ left });
  }
  const presentLater = useEffectEvent(present);
  useEffect(() => {
    const timer = window.setTimeout(
      () => presentLater(),
      key === null ? 0 : BOARD_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [key, text]);
  useEffect(
    () => () =>
      setBoardFocus((shown) => (shown?.source === "type-it" ? null : shown)),
    [setBoardFocus],
  );

  // Pages and actions
  const { items, isLoading, hasFailed } = useCommandItems(true, actions);
  const found = useMemo(
    () => searchCommands(items, typed, recentIds),
    [items, typed, recentIds],
  );
  const usualItems = useMemo(
    () => searchCommands(items, "", recentIds),
    [items, recentIds],
  );
  // The button always has something to list, also beside a typed change.
  const isUsual = list === "open" && found.length === 0;
  const matches = isUsual ? usualItems : found;
  const [best] = found;
  const startsPage =
    best?.label.toLowerCase().startsWith(typed.toLowerCase()) ?? false;
  const isPlainQuestion =
    typed !== "" &&
    !reading.action &&
    !reading.rank &&
    // A page called "Weekly needs" is a better guess than the word "weekday",
    // and a light theme than "night".
    (outcome.choices.length === 0 ||
      (reading.isUnknown &&
        (startsPage ||
          (reading.isOther && best !== undefined && hasWord(best, typed)))));
  const isCommand = isPlainQuestion && (reading.isOther || reading.isUnknown);
  const isAuto =
    list === "auto" && (isCommand || (isPlainQuestion && startsPage));
  const isListOpen =
    (list === "open" || isAuto) &&
    (matches.length > 0 || isLoading || hasFailed);

  // The line under the field: choices, or a few lines to try
  const person = reading.action?.kind === "person" ? reading.action.id : null;
  const page = person && items.find((item) => item.id === `emp-${person}`);
  const choices: readonly Option[] = typed
    ? [
        ...(page
          ? [
              {
                id: page.id,
                label: `Open ${book.person(person).short}’s page`,
                run: () => choose(page),
              },
            ]
          : []),
        ...(isCommand ? [] : outcome.choices).map((choice, index) => ({
          id: String(index),
          label: choice.label,
          run: () => {
            if ("text" in choice) {
              write(choice.text);
              return;
            }
            carryText(choice.scheduleId, text);
            void navigate(scheduleHref(choice.scheduleId));
          },
        })),
      ]
    : [];
  const hasChoices = choices.length > 0;
  const options = hasChoices
    ? choices
    : examples.map((example, index): Option => ({
        id: String(index),
        label: example,
        run: () => write(example),
      }));

  const count = isListOpen ? matches.length : options.length;
  const usual = isAuto ? 0 : -1;
  const at = Math.min(cursor ?? usual, count - 1);
  const activeId =
    at < 0
      ? undefined
      : isListOpen
        ? `${id}-pages-${matches[at]!.id}`
        : `${id}-option-${options[at]!.id}`;

  function leave() {
    if (leftView && view === "employees") onView(leftView);
    onClose();
  }
  useImperativeHandle(ref, () => ({ leave }));

  function choose(item: CommandItem) {
    recordRecent(item.id);
    // Closing first gives the focus back, so that a dialog the command opens
    // returns it there.
    flushSync(leave);
    item.run();
  }

  function act() {
    const { action } = reading;
    if (!action || !outcome.isReady || busy || applyingBatch) return;
    switch (action.kind) {
      case "go": {
        // The fairness view has no days.
        if (view === "fairness") onView("employees");
        present();
        onFound(() => placeOn(action.date, roster));
        return;
      }
      case "person":
        onView("employees");
        present();
        onFound(() => nameOf(action.id));
        return;
      case "sick":
        onCallOff(action.row.id, action.id);
        return;
      default:
        save(action, check, book, text);
    }
  }

  function move(step: 1 | -1) {
    isKeyboard.current = true;
    const next = at + step;
    if (next >= count && !isListOpen && matches.length > 0) {
      setList("open");
      setCursor(0);
    } else setCursor(next < -1 ? count - 1 : next >= count ? -1 : next);
  }

  function onFieldKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat || applyingBatch) return;
      if (event.shiftKey && canStage) {
        stageCurrent();
        return;
      }
      if (at >= 0) {
        if (isListOpen) choose(matches[at]!);
        else options[at]!.run();
      } else if (typed === "" && staged.length > 0 && !applyingBatch) {
        startBatchApply();
      } else if (outcome.isReady && !outcome.byEnter)
        mainButton.current?.focus();
      else act();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    const letter = event.key.toLowerCase();
    if (
      event.ctrlKey &&
      !event.altKey &&
      (letter === "z" || letter === "y") &&
      !text &&
      !isTouched
    ) {
      event.preventDefault();
      if (!event.repeat)
        onStep(letter === "z" && !event.shiftKey ? "undo" : "redo");
    }
  }

  // The sentence beside the field
  const isEmpty = typed === "";
  const lastOff = isEmpty ? timeOff : null;
  const activeCommandItem = isListOpen && at >= 0 ? matches[at] : undefined;
  const command =
    isListOpen && (isAuto || isCommand) && at >= 0 ? matches[at] : null;
  const isWaiting = !isEmpty && (busy || check.isChecking);
  let sentence = outcome.text;
  if (confirmDiscardStaged && staged.length > 0)
    sentence = `Press Esc again to close and discard ${plural(staged.length, "staged change")}, or Enter to apply.`;
  else if (isEmpty && staged.length > 0 && !applyingBatch)
    sentence = `${plural(staged.length, "change")} staged. Press Enter to apply all, or keep typing to add another.`;
  else if (isEmpty)
    sentence = readOnly
      ? `${readOnly.text} You can still find people, days and pages.`
      : "Names, shifts and dates work in any order. Pages and actions work too.";
  if (lastOff)
    sentence = lastOff.isBack
      ? backText(lastOff)
      : `${lastOff.name} is off ${lastOff.days}. Undo doesn’t cover time off.`;
  if (lastOff && !lastOff.isBack && lastOff.steps > 0 && !busy)
    sentence +=
      lastOff.revision === null
        ? " The shifts on those days didn’t open."
        : withShifts
          ? " Taking it back returns the shifts too."
          : " Taking it back leaves the shifts as they are now.";
  if (command) sentence = `Press Enter for “${command.label}”.`;

  const said = isEmpty
    ? ""
    : isWaiting
      ? ""
      : isListOpen && matches.length > 0 && (isAuto || isCommand)
        ? `${plural(matches.length, "page or action", "pages and actions")} found. ${sentence}`
        : spoken(reading, outcome);
  const [told, setTold] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTold(said), SPEAK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [said, text]);
  useAnnouncement(said && told === said ? said : null);

  // Above a page to open, the words were not a change to the schedule.
  const tokenChips: readonly {
    kind: "who" | "what" | "when";
    label: string;
  }[] =
    isEmpty || (isListOpen && isAuto)
      ? []
      : [
          ...(reading.who
            ? [{ kind: "who" as const, label: reading.who }]
            : []),
          ...(reading.what
            ? [{ kind: "what" as const, label: reading.what }]
            : []),
          ...(reading.when
            ? [{ kind: "when" as const, label: reading.when }]
            : []),
        ];
  const tone = isEmpty || isListOpen ? "plain" : outcome.tone;

  return (
    <section
      className="type-it"
      aria-label="Type the change"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (isListOpen) {
          field.current?.focus();
          setList("closed");
          setCursor(null);
        } else if (text.trim() !== "") {
          write("");
          field.current?.focus();
        } else if (staged.length > 0 && !confirmDiscardStaged) {
          setConfirmDiscardStaged(true);
        } else leave();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setList("closed");
      }}
    >
      <div className="type-it-main">
        <div className="type-it-find">
          <label className="type-it-field">
            <SearchIcon />
            <input
              ref={field}
              type="text"
              role="combobox"
              aria-label="Find or type a change"
              aria-autocomplete="list"
              aria-expanded={isListOpen || options.length > 0}
              aria-controls={isListOpen ? `${id}-pages` : `${id}-options`}
              aria-activedescendant={activeId}
              aria-describedby={`${id}-result`}
              autoComplete="off"
              spellCheck={false}
              placeholder="Find, or type a change"
              value={text}
              onChange={(event) => write(event.target.value)}
              onKeyDown={onFieldKey}
            />
          </label>
          <button
            type="button"
            className="type-it-more"
            aria-label="Pages and actions"
            title="Pages and actions"
            aria-expanded={isListOpen}
            aria-controls={`${id}-pages`}
            onMouseDown={keepFocus}
            onClick={() => {
              field.current?.focus();
              setCursor(null);
              setList(isListOpen ? "closed" : "open");
            }}
          >
            <span aria-hidden="true">▾</span>
          </button>
          {isListOpen && (
            <div className="type-it-pages" onMouseDown={keepFocus}>
              <CommandOptions
                id={`${id}-pages`}
                items={matches}
                query={isUsual ? "" : typed}
                activeIndex={at}
                onActivate={setCursor}
                onChoose={choose}
                keyboardNavRef={isKeyboard}
              />
              {activeCommandItem?.group === "Help answers" &&
                activeCommandItem.detail && (
                  <div
                    className="cmdk-help-preview"
                    aria-label="Help answer preview"
                  >
                    <strong>{activeCommandItem.label}</strong>
                    <p>{activeCommandItem.detail}</p>
                  </div>
                )}
              {(isLoading || hasFailed) && (
                <p>
                  {isLoading
                    ? "Reading people and schedules…"
                    : "Some people or schedules couldn’t load."}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="type-it-result">
          {tokenChips.length > 0 && (
            <p className="type-it-chips">
              {tokenChips.map((chip) => (
                <b
                  key={`${chip.kind}-${chip.label}`}
                  className={`chip-${chip.kind}`}
                >
                  {chip.label}
                </b>
              ))}
            </p>
          )}
          <p
            id={`${id}-result`}
            className={`type-it-text${tone === "plain" ? "" : ` is-${tone}`}`}
          >
            {sentence}
          </p>
        </div>
        {lastOff && !lastOff.isBack && (
          <button
            type="button"
            className="btn"
            aria-disabled={busy}
            onClick={() => {
              field.current?.focus();
              takeBack();
            }}
          >
            Take the time off back
          </button>
        )}
        {!isEmpty && check.error && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              field.current?.focus();
              onReload();
            }}
          >
            Try again
          </button>
        )}
        {canStage && (
          <button
            type="button"
            className="btn type-it-stage-btn"
            title="Queue this change and keep typing more (Shift+Enter)"
            onClick={stageCurrent}
          >
            + Stage <kbd aria-hidden="true">Shift+Enter</kbd>
          </button>
        )}
        {!isEmpty && !command && outcome.button && (
          <button
            ref={mainButton}
            type="button"
            className="btn btn-primary"
            aria-disabled={busy || applyingBatch || !outcome.isReady}
            onClick={() => {
              field.current?.focus();
              act();
            }}
          >
            {busy ? "Saving…" : outcome.button}
            {outcome.byEnter && at < 0 && !busy && (
              <kbd aria-hidden="true">Enter</kbd>
            )}
          </button>
        )}
      </div>
      {staged.length > 0 && (
        <div
          className="type-it-staged"
          role="region"
          aria-label="Staged changes"
        >
          <div className="type-it-staged-pills">
            <span className="type-it-staged-label">
              Staged ({staged.length}):
            </span>
            {staged.map((item, idx) => (
              <span key={item.id} className="type-it-staged-pill">
                <span>
                  {idx + 1}. {item.label}
                </span>
                {!applyingBatch && (
                  <button
                    type="button"
                    aria-label={`Remove staged change ${item.label}`}
                    onClick={() =>
                      setStaged((prev) => prev.filter((s) => s.id !== item.id))
                    }
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
          <div className="cluster" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={applyingBatch}
              onClick={() => setStaged([])}
            >
              Clear
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy || applyingBatch}
              onClick={startBatchApply}
            >
              {applyingBatch
                ? `Applying (${staged.length} left)…`
                : `Apply all ${staged.length} ${staged.length === 1 ? "change" : "changes"}`}
            </button>
          </div>
        </div>
      )}
      <div className="type-it-try">
        {options.length > 0 && (
          <>
            {!hasChoices && <span id={`${id}-try`}>Also try</span>}
            <div
              id={`${id}-options`}
              role="listbox"
              aria-labelledby={hasChoices ? `${id}-result` : `${id}-try`}
              onMouseDown={keepFocus}
            >
              {options.map((option, index) => (
                <button
                  key={option.id}
                  id={`${id}-option-${option.id}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={!isListOpen && index === at}
                  onClick={option.run}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </>
        )}
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          title="Close (Esc)"
          onClick={leave}
        >
          Close
        </button>
      </div>
    </section>
  );
}
