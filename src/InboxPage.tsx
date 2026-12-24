import { useEffect, useEffectEvent, useRef } from "react";
import { LoadingLine } from "./components/LoadingLine";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { BackupCard } from "./inbox/BackupCard";
import { RequestCard } from "./inbox/RequestCard";
import { AwaitingPublication, DueSchedules } from "./inbox/ScheduleCards";
import { SetupCard } from "./inbox/SetupCard";
import { StoppedPanel } from "./inbox/StoppedPanel";
import { useRequestChecks } from "./inbox/useRequestChecks";
import {
  useRequestDecisions,
  type RequestRow,
} from "./inbox/useRequestDecisions";
import { longDay } from "./inbox/words";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { isTypingTarget } from "./lib/dialogFocus";
import { LoadError } from "./RecordControls";

const REQUEST_ROW = "request:";

/** The page the new layout opens on: what waits for a decision, and the place
 * in the schedule where work stopped. */
export function InboxPage({
  summary,
  loading,
  onRefresh,
}: {
  summary: AttentionSummary;
  loading: boolean;
  onRefresh: () => void;
}) {
  const today = useLocalToday();
  const list = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const focusAfter = useFocusAfterRender();
  const decisions = useRequestDecisions(summary.pendingPto);
  const { checkFor, recheck } = useRequestChecks(summary, decisions.rows);

  useEffect(() => onRefresh(), [onRefresh]);

  const rowElements = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []),
  ];
  const rowElement = (id: string) =>
    rowElements().find((row) => row.dataset.inboxRow === REQUEST_ROW + id);

  /** Whether the focus is in the list or on nothing in particular: the page,
   * its title, or the frame that takes the focus when a page opens. */
  function arrowsMove() {
    const active = document.activeElement;
    return (
      !active ||
      active.contains(list.current) ||
      active === title.current ||
      list.current?.contains(active)
    );
  }

  function decide(row: RequestRow, status: "approved" | "denied") {
    decisions.change(row, status, () => {
      // Deny and Approve make way for Undo. Focus that moved on stays put.
      focusAfter(
        () =>
          rowElement(row.entry.id)?.querySelector<HTMLElement>(
            "[data-inbox-undo]",
          ) ?? title.current,
        true,
      );
    });
  }
  function undo(row: RequestRow) {
    decisions.change(row, "requested", () => {
      focusAfter(() => rowElement(row.entry.id) ?? title.current, true);
    });
  }
  function reload() {
    decisions.forget();
    recheck();
    onRefresh();
    title.current?.focus();
  }

  // A refresh can take away the item that had the focus. Keyboard users then
  // continue from the heading.
  const lastFocused = useRef<Element>(null);
  useEffect(() => {
    if (!lastFocused.current || lastFocused.current.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement === document.body) title.current?.focus();
  }, [summary]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      isTypingTarget(event.target)
    )
      return;
    const rows = rowElements();
    const at = rows.findIndex((row) => row.contains(document.activeElement));
    const key = event.key.toLowerCase();
    const down = key === "arrowdown";
    if (down || key === "arrowup" || key === "j" || key === "k") {
      // The arrows also scroll the page. They keep doing that past either end
      // of the list and while something beside the list has the focus.
      if (key.startsWith("arrow") && (event.shiftKey || !arrowsMove())) return;
      const next = rows[at < 0 ? 0 : at + (down || key === "j" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.repeat) return;
    if (key === "enter") {
      // Enter on a control inside the row is that control's own.
      if (rows[at] === document.activeElement)
        rows[at]?.querySelector<HTMLElement>("[data-inbox-open]")?.click();
      return;
    }
    if (decisions.busy) return;
    if (key === "z") {
      if (decisions.lastDecided) undo(decisions.lastDecided);
      return;
    }
    if (key !== "a" && key !== "d") return;
    const id = rows[at]?.dataset.inboxRow;
    const row = decisions.rows.find(
      ({ entry }) => REQUEST_ROW + entry.id === id,
    );
    if (row?.status === "requested")
      decide(row, key === "a" ? "approved" : "denied");
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  // App keeps the last summary while it loads the next one.
  const loaded = summary !== EMPTY_ATTENTION;
  const waiting =
    summary.dueDrafts.length > 0 ||
    summary.awaitingPublication.length > 0 ||
    summary.backupStale ||
    summary.setup !== null ||
    decisions.rows.some((row) => row.status === "requested");
  const failed = summary.incomplete && !loading;
  return (
    <section className="page inbox-page" aria-labelledby="page-title">
      <header className="view-head">
        <h1 id="page-title" ref={title} tabIndex={-1}>
          {longDay(today)}
        </h1>
      </header>
      <div className="inbox-columns">
        <section
          ref={list}
          aria-labelledby="inbox-waiting"
          onFocus={(event) => {
            lastFocused.current = event.target;
          }}
        >
          {/* "Try again" goes away and leaves the focus here. */}
          <h2 id="inbox-waiting" tabIndex={-1}>
            Waiting for you
          </h2>
          {failed && (
            <LoadError
              message="Some checks couldn't load. This list may be incomplete or out of date."
              onRetry={() => {
                recheck();
                onRefresh();
              }}
            />
          )}
          {!waiting &&
            !failed &&
            (loaded && !loading ? (
              <p className="inbox-line">
                {decisions.rows.length > 0
                  ? "Nothing else is waiting."
                  : "Nothing is waiting for you."}
              </p>
            ) : (
              <LoadingLine text="Checking what is waiting…" />
            ))}
          <SetupCard items={summary.setup} />
          <DueSchedules items={summary.dueDrafts} today={today} />
          <AwaitingPublication
            schedules={summary.awaitingPublication}
            today={today}
          />
          <RequestCard
            decisions={decisions}
            checkFor={checkFor}
            names={summary.staff}
            onDecide={decide}
            onUndo={undo}
            onReload={reload}
          />
          <BackupCard summary={summary} />
        </section>
        <StoppedPanel today={today} />
      </div>
    </section>
  );
}
