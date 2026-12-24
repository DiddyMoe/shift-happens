import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { hoursChange, type RankedCandidate } from "../lib/candidateRanking";
import { capitalize, plural } from "../lib/text";
import type { Reply } from "./calls";

const PAGE_SIZE = 50;
const replyLabel: Record<Reply, string> = {
  no_answer: "No answer",
  no: "No",
};
const replies: readonly Reply[] = ["no_answer", "no"];

type Answer = "yes" | Reply;

/** Everyone to call for one shift, best choice first. */
export function CallList({
  ranked,
  position,
  answers,
  busy,
  checking,
  findStaffIds,
  onReply,
  onYes,
}: {
  ranked: readonly RankedCandidate[];
  position: string;
  answers: ReadonlyMap<string, Reply>;
  /** A change is saving. */
  busy: boolean;
  /** The list is from before the last change and is being read again. */
  checking: boolean;
  findStaffIds: AssignmentIndex["findStaffIds"];
  onReply: (employeeId: string, reply: Reply | null) => void;
  onYes: (person: RankedCandidate) => void;
}) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [showsOff, setShowsOff] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const focusAfterRender = useFocusAfterRender();

  const [open, off] = useMemo(
    () => [
      ranked.filter((r) => r.tone !== "off"),
      ranked.filter((r) => r.tone === "off"),
    ],
    [ranked],
  );
  const matches = useMemo(() => findStaffIds(search), [findStaffIds, search]);
  const visible = useMemo(
    () =>
      (showsOff ? [...open, ...off] : open).filter(
        (r) => !matches || matches.has(r.employeeId),
      ),
    [open, off, showsOff, matches],
  );
  const shown = visible.slice(0, limit);
  const upNext = (without: string | null) =>
    shown.find(
      (r) =>
        r.assignable && r.employeeId !== without && !answers.has(r.employeeId),
    );
  const next = upNext(null);
  const waiting = busy || checking;

  const emptyText = !ranked.length
    ? "No other employees are available."
    : !open.length
      ? "Everyone else is blocked or already working then."
      : null;
  // Reads out once per list. The search is left silent, so it does not speak
  // over each keystroke.
  useAnnouncement(emptyText);
  // With the ones left out on the list, only a search can empty it.
  const emptyNote = showsOff && off.length > 0 ? null : emptyText;
  const showsEveryone = !search.trim() && shown.length === visible.length;
  const allCalled = !next && showsEveryone && !emptyText;

  function focusAnswer(employeeId: string, answer: Answer) {
    focusAfterRender(() => {
      const row = list.current?.querySelector(
        `[data-person="${CSS.escape(employeeId)}"]`,
      );
      row?.scrollIntoView({ block: "nearest" });
      return row?.querySelector<HTMLElement>(`[data-answer="${answer}"]`);
    });
  }
  function reply({ employeeId, name }: RankedCandidate, value: Reply) {
    if (answers.get(employeeId) === value) {
      onReply(employeeId, null);
      announce(`${name} is no longer marked ${replyLabel[value]}.`);
      return;
    }
    const first = !answers.has(employeeId);
    const following = upNext(employeeId);
    onReply(employeeId, value);
    announce(`${name} marked ${replyLabel[value]}.`);
    if (following) announce(`Next: ${following.name}.`);
    // A search or a long list can hide someone who is still to be called.
    else if (showsEveryone) announce("Nobody is left to call.");
    // Correcting an earlier answer keeps the place in the list.
    if (first && following) focusAnswer(following.employeeId, value);
  }
  // Holding Enter would answer for one person after another.
  function stopRepeat(event: KeyboardEvent) {
    if (event.repeat && event.key === "Enter") event.preventDefault();
  }

  return (
    <>
      <div className="co-find">
        <input
          ref={searchBox}
          type="search"
          placeholder="Find a name"
          aria-label="Find someone to call"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setLimit(PAGE_SIZE);
          }}
          onKeyDown={(e) => {
            // Escape clears the search first, and closes the view after that.
            if (e.key !== "Escape" || !search) return;
            e.preventDefault();
            setSearch("");
          }}
        />
      </div>
      <ol
        ref={list}
        className="co-list"
        aria-busy={checking || undefined}
        onKeyDown={stopRepeat}
      >
        {shown.map((r) => {
          const { employeeId, name, assignable } = r;
          const answer = answers.get(employeeId);
          const isNext = r === next;
          return (
            <li
              key={employeeId}
              data-person={employeeId}
              className={
                isNext ? "is-next" : answer || !assignable ? "is-done" : ""
              }
            >
              <div>
                <b>{name}</b>
                <small>{capitalize(r.summary)}</small>
              </div>
              <span
                className="co-hours"
                title="Paid hours that week, before and after"
              >
                {hoursChange(r)}
              </span>
              {assignable && (
                <div
                  className="co-answers"
                  role="group"
                  aria-label={`What did ${name} say?`}
                >
                  <button
                    type="button"
                    className={`btn${isNext ? " btn-primary" : ""}`}
                    data-answer="yes"
                    aria-label={`Yes, ${name} takes ${position}`}
                    aria-disabled={waiting || undefined}
                    title={
                      r.clash
                        ? `Give ${name} ${position} as well, as a double shift`
                        : undefined
                    }
                    onClick={(e) => {
                      if (!waiting && e.detail < 2) onYes(r);
                    }}
                  >
                    Yes
                  </button>
                  {replies.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="btn"
                      data-answer={value}
                      aria-pressed={answer === value}
                      aria-label={`${replyLabel[value]}, ${name}`}
                      title={
                        answer === value
                          ? `Take back ${replyLabel[value]}`
                          : undefined
                      }
                      onClick={(e) => {
                        // The second half of a double click would take it back.
                        if (e.detail < 2) reply(r, value);
                      }}
                    >
                      {replyLabel[value]}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {emptyNote && <p className="co-note">{emptyNote}</p>}
      {!emptyNote && !visible.length && (
        <p className="co-note">
          Nobody here matches this search.
          {!showsOff && off.length > 0 && " Look at the ones left out, below."}
        </p>
      )}
      {allCalled && (
        <p className="co-note">
          Nobody is left to call. Press an answer again to take it back.
        </p>
      )}
      {visible.length > shown.length && (
        <div className="co-more">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const first = visible[limit];
              setLimit(limit + PAGE_SIZE);
              if (first)
                focusAfterRender(
                  () =>
                    list.current?.querySelector<HTMLElement>(
                      `[data-person="${CSS.escape(first.employeeId)}"] button`,
                    ) ?? searchBox.current,
                  true,
                );
            }}
          >
            Show more ({shown.length} of {visible.length} shown)
          </button>
        </div>
      )}
      {off.length > 0 && (
        <div className="co-more">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-expanded={showsOff}
            onClick={() => setShowsOff(!showsOff)}
          >
            {showsOff
              ? "Hide who cannot take it"
              : `Show ${plural(off.length, "person", "people")} blocked or already working`}
          </button>
        </div>
      )}
    </>
  );
}
