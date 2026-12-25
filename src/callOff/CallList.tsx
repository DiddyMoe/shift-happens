import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { hoursChange, type RankedCandidate } from "../lib/candidateRanking";
import type { Employee } from "../lib/employees";
import { capitalize, plural } from "../lib/text";
import type { Reply } from "./calls";

/** Surfaces an optional phone, pager, or extension line already in staff notes. */
function extractContactNote(notes: string | null | undefined): string | null {
  if (!notes) return null;
  for (const rawLine of notes.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      /^(?:tel|phone|cell|mobile|pager|ext|contact)\s*[:#-]/i.test(line) ||
      /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|(?:ext|x)\.?\s*\d{2,6}/i.test(
        line,
      )
    ) {
      return line.length > 56 ? `${line.slice(0, 55)}…` : line;
    }
  }
  return null;
}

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
  shiftWhen,
  employeesById,
  answers,
  busy,
  checking,
  findStaffIds,
  onReply,
  onYes,
}: {
  ranked: readonly RankedCandidate[];
  position: string;
  shiftWhen?: string | undefined;
  employeesById?: ReadonlyMap<string, Employee> | undefined;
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
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
  const [copiedBatch, setCopiedBatch] = useState<"ok" | "fail" | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const focusAfterRender = useFocusAfterRender();

  function copyOutreach(person: RankedCandidate) {
    const firstName = person.name.split(/\s+/)[0] || person.name;
    const whenPart = shiftWhen ? ` on ${shiftWhen.replace(/\.$/, "")}` : "";
    const msg = `Hi ${firstName}, could you cover ${position}${whenPart}? Please let me know if that works.`;
    if (!navigator.clipboard?.writeText) {
      setCopyFailedId(person.employeeId);
      announce("Clipboard is unavailable in this window.", "assertive");
      return;
    }
    void navigator.clipboard
      .writeText(msg)
      .then(() => {
        setCopyFailedId(null);
        setCopiedId(person.employeeId);
        announce(`Copied outreach message for ${person.name}.`);
        window.setTimeout(() => {
          setCopiedId((cur) => (cur === person.employeeId ? null : cur));
        }, 1800);
      })
      .catch(() => {
        setCopyFailedId(person.employeeId);
        announce("Could not copy message to clipboard.", "assertive");
        window.setTimeout(() => {
          setCopyFailedId((cur) => (cur === person.employeeId ? null : cur));
        }, 2400);
      });
  }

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
  const callable = open.filter((r) => r.assignable);
  let noAnswerCount = 0;
  let declinedCount = 0;
  for (const r of callable) {
    const a = answers.get(r.employeeId);
    if (a === "no_answer") noAnswerCount += 1;
    else if (a === "no") declinedCount += 1;
  }
  const calledCount = noAnswerCount + declinedCount;
  const topUncalled = callable
    .filter((r) => !answers.has(r.employeeId))
    .slice(0, 3);

  function copyTopThree() {
    if (!topUncalled.length) return;
    const whenPart = shiftWhen ? ` on ${shiftWhen.replace(/\.$/, "")}` : "";
    const names = topUncalled
      .map((p) => p.name.split(/\s+/)[0] || p.name)
      .join(", ");
    const msg = `Hi ${names} — we have an open ${position} shift${whenPart}. Reply if you are able to pick it up.`;
    if (!navigator.clipboard?.writeText) {
      setCopiedBatch("fail");
      announce("Clipboard is unavailable in this window.", "assertive");
      return;
    }
    void navigator.clipboard
      .writeText(msg)
      .then(() => {
        setCopiedBatch("ok");
        announce(`Copied outreach message for ${topUncalled.length} staff.`);
        window.setTimeout(() => setCopiedBatch(null), 2000);
      })
      .catch(() => {
        setCopiedBatch("fail");
        announce("Could not copy message to clipboard.", "assertive");
        window.setTimeout(() => setCopiedBatch(null), 2400);
      });
  }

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
      {callable.length > 0 && (
        <div
          className="co-progress-box"
          role="region"
          aria-label="Outreach progress"
        >
          <div className="co-progress-top">
            <span className="fine-print">
              <strong>
                {calledCount}/{callable.length} called
              </strong>
              {noAnswerCount > 0 ? ` · ${noAnswerCount} no answer` : ""}
              {declinedCount > 0 ? ` · ${declinedCount} declined` : ""}
            </span>
            {topUncalled.length > 1 && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={copyTopThree}
                title={`Copy one text message for ${topUncalled.map((p) => p.name).join(", ")}`}
              >
                {copiedBatch === "ok"
                  ? "Copied top 3"
                  : copiedBatch === "fail"
                    ? "Copy failed"
                    : `Copy top ${topUncalled.length} text`}
              </button>
            )}
          </div>
          <div className="co-progress-track" aria-hidden="true">
            <span
              style={{
                width: `${Math.round((calledCount / callable.length) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}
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
          const contact = extractContactNote(
            employeesById?.get(employeeId)?.notes,
          );
          return (
            <li
              key={employeeId}
              data-person={employeeId}
              className={
                isNext ? "is-next" : answer || !assignable ? "is-done" : ""
              }
            >
              <div>
                <div className="co-person-head">
                  <b>{name}</b>
                  {r.clash ? (
                    <span className="tag tag-danger">Double shift</span>
                  ) : r.tone === "ready" ? (
                    <span className="tag tag-ok">Clean</span>
                  ) : r.tone === "caution" ? (
                    r.reasons.slice(0, 2).map((reason) => (
                      <span
                        key={reason.tag}
                        className="tag tag-warn"
                        title={reason.text}
                      >
                        {reason.tag}
                      </span>
                    ))
                  ) : null}
                </div>
                <small>{capitalize(r.summary)}</small>
                {contact && <span className="co-contact">{contact}</span>}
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
                  <button
                    type="button"
                    className="btn btn-quiet co-copy-btn"
                    title={`Copy outreach text message for ${name}`}
                    onClick={() => copyOutreach(r)}
                  >
                    {copyFailedId === employeeId
                      ? "Copy failed"
                      : copiedId === employeeId
                        ? "Copied"
                        : "Copy text"}
                  </button>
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
