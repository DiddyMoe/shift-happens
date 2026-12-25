import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Link } from "react-router";
import { entryHours } from "./availability/intervalPreview";
import { LoadingLine } from "./components/LoadingLine";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { BackupCard } from "./inbox/BackupCard";
import { RequestCard } from "./inbox/RequestCard";
import { AwaitingPublication, DueSchedules } from "./inbox/ScheduleCards";
import { SetupCard } from "./inbox/SetupCard";
import { StoppedPanel } from "./inbox/StoppedPanel";
import {
  coworkersSentence,
  firstShiftHref,
  shiftsSentence,
} from "./inbox/requestText";
import { useRequestChecks } from "./inbox/useRequestChecks";
import {
  useRequestDecisions,
  type RequestRow,
} from "./inbox/useRequestDecisions";
import { daysBetween, longDay, monthDay, rangeText } from "./inbox/words";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { positionLabel, weekSpanLabel } from "./lib/board";
import { isTypingTarget } from "./lib/dialogFocus";
import { desktopInvoke, readCommandResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import { nextSetupItem } from "./lib/setup";
import { scheduleHref } from "./lib/schedules";
import { plural } from "./lib/text";
import { LoadError } from "./RecordControls";

const REQUEST_ROW = "request:";

/** Inbox with Contextual Live Decision Desk (Surface 3 Bold): triage items on
 * the left update the right-hand contextual inspection pane while keeping
 * "Where you stopped" one click away. */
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
  const { checkFor, checkNow, recheck } = useRequestChecks(
    summary,
    decisions.rows,
  );
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [deskTab, setDeskTab] = useState<"context" | "stopped">("stopped");
  const [deskPublishing, setDeskPublishing] = useState(false);
  const [deskPublishedIds, setDeskPublishedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [deskError, setDeskError] = useState("");

  useEffect(() => onRefresh(), [onRefresh]);

  const rowElements = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []),
  ];
  const rowElement = (id: string) =>
    rowElements().find((row) => row.dataset.inboxRow === REQUEST_ROW + id);

  function selectRow(key: string) {
    setSelectedRowKey(key);
    setDeskTab("context");
  }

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
      if (key.startsWith("arrow") && (event.shiftKey || !arrowsMove())) return;
      const next = rows[at < 0 ? 0 : at + (down || key === "j" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      if (next.dataset.inboxRow) selectRow(next.dataset.inboxRow);
      return;
    }
    if (event.repeat) return;
    if (key === "enter") {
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

  const loaded = summary !== EMPTY_ATTENTION;
  const hasRequests = decisions.rows.length > 0;
  const waiting =
    summary.dueDrafts.length > 0 ||
    summary.awaitingPublication.length > 0 ||
    summary.backupStale ||
    summary.setup !== null ||
    decisions.rows.some((row) => row.status === "requested");
  const failed = summary.incomplete && !loading;
  const overdueCount = summary.dueDrafts.filter((item) => item.overdue).length;

  // Resolve the currently focused item for the Contextual Live Decision Desk.
  const focusedRequest = selectedRowKey?.startsWith(REQUEST_ROW)
    ? decisions.rows.find((r) => REQUEST_ROW + r.entry.id === selectedRowKey)
    : undefined;
  const focusedDraft = selectedRowKey?.startsWith("draft:")
    ? summary.dueDrafts.find((d) => `draft:${d.schedule.id}` === selectedRowKey)
    : undefined;
  const focusedPublish = selectedRowKey?.startsWith("publish:")
    ? summary.awaitingPublication.find(
        (s) => `publish:${s.id}` === selectedRowKey,
      )
    : undefined;
  const focusedSetup = selectedRowKey === "setup" && summary.setup !== null;
  const focusedBackup = selectedRowKey === "backup" && summary.backupStale;
  const hasContext = Boolean(
    focusedRequest ||
    focusedDraft ||
    focusedPublish ||
    focusedBackup ||
    focusedSetup,
  );
  const showingContext = deskTab === "context" && hasContext;

  async function publishFromDesk(scheduleId: string) {
    if (deskPublishing) return;
    setDeskPublishing(true);
    setDeskError("");
    try {
      readCommandResult(
        await desktopInvoke<string | null>("update_roster_publication", {
          request: { schedule_id: scheduleId, published_on: today },
        }),
      );
      setDeskPublishedIds((prev) => new Set([...prev, scheduleId]));
      onRefresh();
    } catch (error: unknown) {
      setDeskError(errorText(error));
    } finally {
      setDeskPublishing(false);
    }
  }

  return (
    <section className="page inbox-page" aria-labelledby="page-title">
      <header className="view-head inbox-head">
        <div>
          <div className="inbox-head-title">
            <h1 id="page-title" ref={title} tabIndex={-1}>
              Inbox
            </h1>
            <span className="inbox-head-date">{longDay(today)}</span>
            {overdueCount > 0 && (
              <span className="tag tag-danger">{overdueCount} overdue</span>
            )}
          </div>
        </div>
        <div className="inbox-head-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={() => {
              recheck();
              onRefresh();
            }}
          >
            {loading ? "Checking…" : "Refresh"}
          </button>
          <Link className="btn btn-sm" to="/">
            Open Schedule →
          </Link>
        </div>
      </header>
      <div className="inbox-columns">
        <section
          ref={list}
          aria-labelledby="inbox-waiting"
          onFocusCapture={(event) => {
            lastFocused.current = event.target;
            const rowEl =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[data-inbox-row]")
                : null;
            if (rowEl?.dataset.inboxRow) selectRow(rowEl.dataset.inboxRow);
          }}
          onClickCapture={(event) => {
            const rowEl =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[data-inbox-row]")
                : null;
            if (rowEl?.dataset.inboxRow) selectRow(rowEl.dataset.inboxRow);
          }}
        >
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
                  : "All caught up. Nothing is waiting for you."}
              </p>
            ) : (
              <LoadingLine text="Checking what is waiting…" />
            ))}
          <SetupCard items={summary.setup} selectedKey={selectedRowKey} />
          <DueSchedules
            items={summary.dueDrafts}
            today={today}
            selectedKey={selectedRowKey}
          />
          <AwaitingPublication
            schedules={summary.awaitingPublication}
            today={today}
            selectedKey={selectedRowKey}
            onPublished={onRefresh}
          />
          <RequestCard
            decisions={decisions}
            checkFor={checkFor}
            onCheckNow={checkNow}
            names={summary.staff}
            selectedKey={selectedRowKey}
            onDecide={decide}
            onUndo={undo}
            onReload={reload}
          />
          <BackupCard summary={summary} selectedKey={selectedRowKey} />
          {waiting && (
            <p className="inbox-keys-bar" aria-label="Keyboard triage keys">
              <span>
                <kbd>J</kbd> / <kbd>K</kbd> move &amp; inspect
              </span>
              <span>
                <kbd>Enter</kbd> open
              </span>
              {hasRequests && (
                <>
                  <span>
                    <kbd>A</kbd> approve
                  </span>
                  <span>
                    <kbd>D</kbd> deny
                  </span>
                  <span>
                    <kbd>Z</kbd> undo
                  </span>
                </>
              )}
            </p>
          )}
        </section>

        {/* Contextual Live Decision Desk + Where you stopped */}
        <div className="inbox-desk-col">
          {hasContext && (
            <div
              className="segmented inbox-desk-switch"
              role="group"
              aria-label="Decision desk view"
            >
              <button
                type="button"
                aria-pressed={showingContext}
                onClick={() => setDeskTab("context")}
              >
                Decision preview
              </button>
              <button
                type="button"
                aria-pressed={!showingContext}
                onClick={() => setDeskTab("stopped")}
              >
                Where you stopped
              </button>
            </div>
          )}

          {showingContext && focusedRequest ? (
            <RequestDecisionDesk
              row={focusedRequest}
              check={checkFor(focusedRequest.entry)}
              onCheckNow={() => checkNow(focusedRequest.entry)}
              names={summary.staff}
              busy={decisions.busy}
              onDecide={decide}
              onUndo={undo}
            />
          ) : showingContext && focusedSetup && summary.setup ? (
            <section
              className="inbox-desk-card"
              aria-label="Getting started progress"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Department setup</span>
                  <h2>Getting started checklist</h2>
                </div>
                <span className="tag tag-warn">
                  {summary.setup.filter((item) => item.state === "ok").length}/
                  {summary.setup.length} ready
                </span>
              </div>
              <ul className="inbox-desk-shifts">
                {summary.setup.map((item) => (
                  <li key={item.key}>
                    <Link to={item.path}>
                      <strong>{item.title}</strong>
                      <span>{item.detail}</span>
                      <em>{item.state === "ok" ? "Review →" : "Set up →"}</em>
                    </Link>
                  </li>
                ))}
              </ul>
              {(() => {
                const next = nextSetupItem(summary.setup);
                return (
                  <div className="inbox-desk-actions">
                    <Link
                      className="btn btn-primary"
                      to={next ? next.path : "/?open=generate"}
                    >
                      {next ? `Open ${next.title} →` : "Build first draft →"}
                    </Link>
                  </div>
                );
              })()}
            </section>
          ) : showingContext && focusedDraft ? (
            <section
              className="inbox-desk-card"
              aria-label="Selected draft preview"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Draft schedule</span>
                  <h2>{focusedDraft.schedule.name}</h2>
                </div>
                <span
                  className={`tag ${focusedDraft.overdue ? "tag-danger" : "tag-warn"}`}
                >
                  {focusedDraft.overdue
                    ? `Overdue ${Math.max(1, -daysBetween(today, focusedDraft.deadline))}d`
                    : `Target ${monthDay(focusedDraft.deadline)}`}
                </span>
              </div>
              <p className="inbox-desk-copy">
                Period:{" "}
                <strong>
                  {weekSpanLabel(
                    focusedDraft.schedule.start_date,
                    focusedDraft.schedule.end_date,
                  )}
                </strong>
                . Publish target is {monthDay(focusedDraft.deadline)}.
              </p>
              <div className="inbox-desk-actions">
                <Link
                  className="btn btn-primary"
                  to={scheduleHref(focusedDraft.schedule.id)}
                >
                  Open board to fill →
                </Link>
                <Link
                  className="btn"
                  to={`${scheduleHref(focusedDraft.schedule.id)}&open=issues`}
                >
                  Review rules &amp; issues
                </Link>
              </div>
            </section>
          ) : showingContext && focusedPublish ? (
            <section
              className="inbox-desk-card"
              aria-label="Selected schedule awaiting publication"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Final schedule</span>
                  <h2>{focusedPublish.name}</h2>
                </div>
                <span
                  className={`tag ${deskPublishedIds.has(focusedPublish.id) ? "tag-ok" : "tag-warn"}`}
                >
                  {deskPublishedIds.has(focusedPublish.id)
                    ? "Published today"
                    : "Not yet published"}
                </span>
              </div>
              <p className="inbox-desk-copy">
                Covers{" "}
                <strong>
                  {weekSpanLabel(
                    focusedPublish.start_date,
                    focusedPublish.end_date,
                  )}
                </strong>
                . Recording the publish date tracks your breakroom posting lead
                time.
              </p>
              {deskError && <p className="notice notice-error">{deskError}</p>}
              <div className="inbox-desk-actions">
                {!deskPublishedIds.has(focusedPublish.id) && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={deskPublishing}
                    onClick={() => void publishFromDesk(focusedPublish.id)}
                  >
                    {deskPublishing ? "Saving…" : "Published today"}
                  </button>
                )}
                <Link className="btn" to={scheduleHref(focusedPublish.id)}>
                  Open &amp; print →
                </Link>
                <Link className="btn btn-quiet" to="/schedules?show=awaiting">
                  Other date…
                </Link>
              </div>
            </section>
          ) : showingContext && focusedBackup ? (
            <section
              className="inbox-desk-card"
              aria-label="Backup status preview"
            >
              <div className="inbox-desk-head">
                <div>
                  <span className="fine-print">Local safety copy</span>
                  <h2>Workspace backup</h2>
                </div>
                <span
                  className={`tag ${summary.backupLastFailed || summary.backupNeverSaved ? "tag-danger" : "tag-warn"}`}
                >
                  {summary.backupLastFailed
                    ? "Last backup failed"
                    : summary.backupNeverSaved
                      ? "Never backed up"
                      : `${plural(summary.backupAgeDays ?? 0, "day")} old`}
                </span>
              </div>
              <p className="inbox-desk-copy">
                Shift Happens stores schedules offline on this computer only.
                Saving a verified SQLite copy to a shared hospital drive or USB
                protects against hardware loss.
              </p>
              <div className="inbox-desk-actions">
                <Link className="btn btn-primary" to="/backup">
                  Open Backup &amp; restore →
                </Link>
              </div>
            </section>
          ) : (
            <StoppedPanel today={today} />
          )}
        </div>
      </div>
    </section>
  );
}

function RequestDecisionDesk({
  row,
  check,
  onCheckNow,
  names,
  busy,
  onDecide,
  onUndo,
}: {
  row: RequestRow;
  check: ReturnType<ReturnType<typeof useRequestChecks>["checkFor"]>;
  onCheckNow: () => void;
  names: AttentionSummary["staff"];
  busy: boolean;
  onDecide: (row: RequestRow, status: "approved" | "denied") => void;
  onUndo: (row: RequestRow) => void;
}) {
  const { entry, employeeName, status } = row;
  const dates = rangeText(entry.start_date, entry.end_date);
  const shifts = check && check !== "skipped" ? (check.shifts ?? []) : [];
  const [showAllShifts, setShowAllShifts] = useState(false);
  const visibleShifts = showAllShifts ? shifts : shifts.slice(0, 5);
  const hiddenShifts = shifts.length - visibleShifts.length;
  const coworkers =
    check && check !== "skipped"
      ? coworkersSentence(entry, check.approved, names)
      : "";
  const firstHref = firstShiftHref(shifts);
  const calendarHref = `/availability-pto?employee=${encodeURIComponent(entry.employee_id)}&start=${encodeURIComponent(entry.start_date)}`;

  return (
    <section
      className="inbox-desk-card"
      aria-label={`Time off preview for ${employeeName}`}
    >
      <div className="inbox-desk-head">
        <div>
          <span className="fine-print">Time off request</span>
          <h2>{employeeName}</h2>
          <p className="inbox-desk-sub">
            {dates}
            {entry.is_full_day ? " · Full day" : ` · ${entryHours(entry)}`}
          </p>
        </div>
        <span
          className={`tag ${
            status === "approved"
              ? "tag-ok"
              : status === "denied"
                ? "tag-archived"
                : shifts.length > 0
                  ? "tag-warn"
                  : "tag-ok"
          }`}
        >
          {status === "approved"
            ? "Approved"
            : status === "denied"
              ? "Denied"
              : shifts.length > 0
                ? `${plural(shifts.length, "shift")} affected`
                : "No shift conflicts"}
        </span>
      </div>

      {entry.notes?.trim() && (
        <p className="inbox-note">Staff note: {entry.notes.trim()}</p>
      )}

      <div className="inbox-desk-block">
        <h3>Coverage impact</h3>
        <p className="inbox-desk-copy">
          {!check
            ? "Checking scheduled shifts and coworkers off…"
            : check === "skipped"
              ? "Schedule impact was not checked yet (over 12 requests waiting)."
              : shiftsSentence(entry, check.shifts, status === "approved")}
        </p>
        {check === "skipped" && (
          <div>
            <button type="button" className="btn btn-sm" onClick={onCheckNow}>
              Check schedule impact now
            </button>
          </div>
        )}
        {coworkers && <p className="inbox-desk-copy">{coworkers}</p>}
      </div>

      {shifts.length > 0 && (
        <div className="inbox-desk-block">
          <h3>Affected shifts ({shifts.length})</h3>
          <ul className="inbox-desk-shifts">
            {visibleShifts.map((hit) => (
              <li key={hit.id}>
                <Link
                  to={`${scheduleHref(hit.schedule_id)}&assignment=${encodeURIComponent(hit.id)}`}
                >
                  <strong>
                    {monthDay(hit.actual_start_datetime.slice(0, 10))}
                  </strong>
                  <span>{positionLabel(hit)}</span>
                  <em>Cover on board →</em>
                </Link>
              </li>
            ))}
          </ul>
          {hiddenShifts > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => setShowAllShifts(true)}
            >
              Show {plural(hiddenShifts, "more affected shift")}
            </button>
          )}
        </div>
      )}

      <div className="inbox-desk-actions">
        {status === "requested" ? (
          <>
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onDecide(row, "approved");
              }}
            >
              {shifts.length > 0
                ? "Approve (review shifts)"
                : "Approve request"}
            </button>
            <button
              type="button"
              className="btn"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onDecide(row, "denied");
              }}
            >
              Deny
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onUndo(row);
            }}
          >
            Undo decision
          </button>
        )}
        {firstHref && (
          <Link className="btn btn-quiet" to={firstHref}>
            Inspect shift →
          </Link>
        )}
        <Link className="btn btn-quiet" to={calendarHref}>
          Time off calendar →
        </Link>
      </div>
    </section>
  );
}
