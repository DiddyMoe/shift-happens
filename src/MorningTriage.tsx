import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ModalDialog } from "./components/ModalDialog";
import { isFieldTarget } from "./lib/dialogFocus";
import { useAnnouncement } from "./lib/announce";
import type { AttentionSummary } from "./lib/attentionSignals";
import { usePtoDecision } from "./availability/useEntryEditor";
import { listPto, type PtoData, type PtoEntry } from "./lib/availabilityPto";
import { desktopInvoke, readCommandResult } from "./lib/ipc";
import { displayLocalDate, displayLocalDateWithWeekday } from "./lib/localDate";
import { scheduleHref } from "./lib/schedules";
import { useRecordMutation } from "./hooks/useRecordMutation";
import { RecordFeedback } from "./RecordControls";
import { plural } from "./lib/text";

interface PtoImpactSummary {
  readonly shifts: number;
  readonly coworkers: number;
}

interface ImpactReviewResponse {
  readonly shifts: readonly { id: string }[];
}

const EMPTY_IMPACT: ReadonlyMap<string, PtoImpactSummary> = new Map();

function usePendingPtoImpact(pendingPto: AttentionSummary["pendingPto"]) {
  const [resolved, setResolved] = useState<{
    readonly signature: string;
    readonly impactById: ReadonlyMap<string, PtoImpactSummary>;
  }>({ signature: "", impactById: EMPTY_IMPACT });

  const signature = useMemo(
    () =>
      pendingPto
        .map(
          ({ entry }) =>
            `${entry.id}:${entry.revision}:${entry.start_date}:${entry.end_date}`,
        )
        .join("|"),
    [pendingPto],
  );

  useEffect(() => {
    if (pendingPto.length === 0) return;
    let cancelled = false;

    async function load() {
      let minStart = pendingPto[0]!.entry.start_date;
      let maxEnd = pendingPto[0]!.entry.end_date;
      for (const { entry } of pendingPto) {
        if (entry.start_date < minStart) minStart = entry.start_date;
        if (entry.end_date > maxEnd) maxEnd = entry.end_date;
      }

      const approvedPromise = listPto(
        {
          omit_notes: true,
          employee_id: null,
          filter: "active",
          start_date: minStart,
          end_date: maxEnd,
        },
        "approved",
      )
        .then(readCommandResult)
        .catch(() => [] as PtoEntry[]);

      const slice = pendingPto.slice(0, 12);
      const shiftCountsPromise = Promise.all(
        slice.map(async ({ entry }) => {
          const request: PtoData = {
            employee_id: entry.employee_id,
            start_date: entry.start_date,
            end_date: entry.end_date,
            is_full_day: entry.is_full_day,
            start_time: entry.start_time,
            end_time: entry.end_time,
            status: entry.status,
            notes: null,
            active_status: entry.active_status,
          };
          try {
            const res = await desktopInvoke<ImpactReviewResponse>(
              "get_pto_impact",
              { request, editedId: entry.id },
            );
            const data = readCommandResult(res);
            return [entry.id, data.shifts.length] as const;
          } catch {
            return [entry.id, 0] as const;
          }
        }),
      );

      const [approved, shiftPairs] = await Promise.all([
        approvedPromise,
        shiftCountsPromise,
      ]);
      if (cancelled) return;

      const shiftMap = new Map(shiftPairs);
      const next = new Map<string, PtoImpactSummary>();
      for (const { entry } of slice) {
        const coworkerIds = new Set<string>();
        for (const other of approved) {
          if (other.employee_id === entry.employee_id) continue;
          if (
            other.start_date <= entry.end_date &&
            other.end_date >= entry.start_date
          ) {
            coworkerIds.add(other.employee_id);
          }
        }
        next.set(entry.id, {
          shifts: shiftMap.get(entry.id) ?? 0,
          coworkers: coworkerIds.size,
        });
      }
      setResolved({ signature, impactById: next });
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [signature, pendingPto]);

  const matched = pendingPto.length > 0 && resolved.signature === signature;
  return {
    impactById: matched ? resolved.impactById : EMPTY_IMPACT,
    checking: pendingPto.length > 0 && !matched,
  };
}

type TriageItem =
  | {
      readonly kind: "pto";
      readonly key: string;
      readonly entry: PtoEntry;
      readonly employeeName: string;
    }
  | {
      readonly kind: "draft";
      readonly key: string;
      readonly scheduleId: string;
    }
  | {
      readonly kind: "publish";
      readonly key: string;
    }
  | {
      readonly kind: "backup";
      readonly key: string;
    };

export function MorningTriage({
  open,
  summary,
  loading,
  onRefresh,
  onClose,
}: {
  open: boolean;
  summary: AttentionSummary;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <MorningTriageSheet
      summary={summary}
      loading={loading}
      onRefresh={onRefresh}
      onClose={onClose}
    />
  );
}

function MorningTriageSheet({
  summary,
  loading,
  onRefresh,
  onClose,
}: {
  summary: AttentionSummary;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  // No success message: the Undo row says what was decided.
  const decision = usePtoDecision(run, onRefresh);
  const lastDecision = decision.last;
  useAnnouncement(
    lastDecision
      ? `${lastDecision.action === "approved" ? "Approved" : "Denied"} PTO for ${lastDecision.employeeName}.`
      : "",
    "polite",
    lastDecision,
  );
  const undoButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { impactById, checking: checkingImpact } = usePendingPtoImpact(
    summary.pendingPto,
  );

  const items = useMemo<readonly TriageItem[]>(() => {
    const list: TriageItem[] = [];
    for (const p of summary.pendingPto) {
      list.push({
        kind: "pto",
        key: `pto:${p.entry.id}`,
        entry: p.entry,
        employeeName: p.employeeName,
      });
    }
    for (const d of summary.dueDrafts) {
      list.push({
        kind: "draft",
        key: `draft:${d.schedule.id}`,
        scheduleId: d.schedule.id,
      });
    }
    for (const s of summary.awaitingPublication) {
      list.push({
        kind: "publish",
        key: `publish:${s.id}`,
      });
    }
    if (summary.backupStale) {
      list.push({ kind: "backup", key: "backup" });
    }
    return list;
  }, [summary]);

  const [focusIdx, setFocusIdx] = useState(0);
  const clampedIdx =
    items.length > 0 ? Math.min(focusIdx, items.length - 1) : -1;
  const focusedItem = clampedIdx >= 0 ? items[clampedIdx] : undefined;
  const focusedKey = focusedItem?.key ?? null;

  // A decided card and a used Undo row both leave the sheet, which would
  // drop keyboard focus.
  useEffect(() => {
    if (busy) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && !focused.matches("dialog"))
      return;
    (lastDecision ? undoButton : title).current?.focus();
  }, [lastDecision, busy]);

  // Keep the highlighted card scrolled into view during J/K triage.
  useEffect(() => {
    if (!focusedKey) return;
    const card = bodyRef.current?.querySelector<HTMLElement>(
      `[data-triage-key="${CSS.escape(focusedKey)}"]`,
    );
    card?.scrollIntoView({ block: "nearest" });
  }, [focusedKey]);

  function jumpTo(path: string) {
    onClose();
    void navigate(path);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDialogElement>) {
    // Every key press here comes from inside this open dialog, so the
    // app-wide isTypingTarget check would turn these shortcuts off. Skip only
    // fields and any dialog opened on top of this sheet.
    const target = e.target;
    if (
      e.defaultPrevented ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      !(target instanceof Element) ||
      target.closest("dialog") !== e.currentTarget ||
      isFieldTarget(target)
    )
      return;
    const k = e.key.toLowerCase();
    if (k === "j" || e.key === "ArrowDown") {
      if (items.length === 0) return;
      e.preventDefault();
      setFocusIdx((i) => Math.min(items.length - 1, Math.max(0, i) + 1));
      return;
    }
    if (k === "k" || e.key === "ArrowUp") {
      if (items.length === 0) return;
      e.preventDefault();
      setFocusIdx((i) => Math.max(0, Math.min(items.length - 1, i) - 1));
      return;
    }
    if (k === "z" && lastDecision && !busy) {
      e.preventDefault();
      decision.undo();
      return;
    }
    if (!focusedItem || busy) return;
    if (k === "a" && focusedItem.kind === "pto") {
      e.preventDefault();
      decision.decide(
        focusedItem.entry,
        "approved",
        focusedItem.employeeName,
        null,
      );
      return;
    }
    if (k === "d" && focusedItem.kind === "pto") {
      e.preventDefault();
      decision.decide(
        focusedItem.entry,
        "denied",
        focusedItem.employeeName,
        null,
      );
      return;
    }
    if (
      e.key === "Enter" &&
      !(e.target instanceof HTMLElement && e.target.closest("button, a"))
    ) {
      e.preventDefault();
      if (focusedItem.kind === "pto") {
        jumpTo(
          `/availability-pto?employee=${encodeURIComponent(focusedItem.entry.employee_id)}`,
        );
      } else if (focusedItem.kind === "draft") {
        jumpTo(scheduleHref(focusedItem.scheduleId));
      } else if (focusedItem.kind === "publish") {
        jumpTo("/schedules?show=awaiting");
      } else {
        jumpTo("/backup");
      }
    }
  }

  const indexOfKey = (key: string) => items.findIndex((i) => i.key === key);

  return (
    <ModalDialog
      className="sheet triage-sheet"
      aria-labelledby="triage-title"
      busy={busy}
      onClose={onClose}
      onKeyDown={handleKeyDown}
    >
      <header className="sheet-header">
        <div>
          <h2 id="triage-title" ref={title} tabIndex={-1}>
            Inbox
          </h2>
          <p className="field-help" style={{ margin: "2px 0 0" }}>
            Pending PTO requests, schedule deadlines, and backup reminders.
          </p>
        </div>
        <div className="cluster">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={loading || busy}
            onClick={onRefresh}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </header>

      <div ref={bodyRef} className="sheet-body triage-body">
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => {
            setFeedback(null);
            onRefresh();
          }}
          reloadLabel="Reload"
        />

        {lastDecision && (
          <div className="notice notice-info triage-undo-row">
            <span>
              {lastDecision.action === "approved" ? "Approved" : "Denied"} PTO
              for <strong>{lastDecision.employeeName}</strong>.
            </span>
            <div className="cluster" style={{ gap: 6 }}>
              <button
                ref={undoButton}
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={decision.undo}
              >
                Undo <kbd>Z</kbd>
              </button>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={decision.dismiss}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {summary.totalCount === 0 && loading && (
          <p className="status-line" role="status">
            Checking items…
          </p>
        )}

        {summary.totalCount === 0 && !loading && (
          <div className="triage-clear">
            <span className="tag tag-ok">✓ All caught up</span>
            <h3>Nothing needs your attention</h3>
            <p className="field-help">
              No pending PTO requests, overdue drafts, unpublished finals, or
              stale backups.
            </p>
          </div>
        )}

        {summary.pendingPto.length > 0 && (
          <section className="triage-section" aria-label="Pending PTO">
            <div className="triage-section-head">
              <h3>Pending PTO requests ({summary.pendingPto.length})</h3>
              <button
                type="button"
                className="btn-link"
                onClick={() => jumpTo("/availability-pto")}
              >
                Open timeline →
              </button>
            </div>
            <ul className="triage-list">
              {summary.pendingPto.map(({ entry, employeeName }) => {
                const key = `pto:${entry.id}`;
                const active = focusedKey === key;
                const impact = impactById.get(entry.id);
                return (
                  <li
                    key={entry.id}
                    data-triage-key={key}
                    className={`triage-card${active ? " is-focused" : ""}`}
                    onMouseEnter={() => {
                      const idx = indexOfKey(key);
                      if (idx >= 0) setFocusIdx(idx);
                    }}
                  >
                    <div className="triage-card-main">
                      <div className="triage-card-top">
                        <span className="tag tag-warn">Requested</span>
                        <strong>{employeeName}</strong>
                      </div>
                      <p className="triage-card-sub">
                        {displayLocalDate(entry.start_date)}
                        {entry.end_date !== entry.start_date
                          ? ` – ${displayLocalDate(entry.end_date)}`
                          : ""}
                        {entry.is_full_day
                          ? " · Full day"
                          : entry.start_time && entry.end_time
                            ? ` · ${entry.start_time}–${entry.end_time}`
                            : ""}
                      </p>
                      <div className="triage-impact-row">
                        {impact ? (
                          impact.shifts === 0 && impact.coworkers === 0 ? (
                            <span className="tag tag-ok">✓ 0 clashes</span>
                          ) : (
                            <>
                              {impact.shifts > 0 && (
                                <span className="tag tag-danger">
                                  ▲ {impact.shifts}{" "}
                                  {impact.shifts === 1 ? "shift" : "shifts"}{" "}
                                  affected
                                </span>
                              )}
                              {impact.coworkers > 0 && (
                                <span className="tag tag-warn">
                                  {impact.coworkers}{" "}
                                  {impact.coworkers === 1
                                    ? "coworker"
                                    : "coworkers"}{" "}
                                  off
                                </span>
                              )}
                            </>
                          )
                        ) : checkingImpact ? (
                          <span className="fine-print">
                            Checking schedule impact…
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="triage-card-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        title="Approve PTO request (A)"
                        onClick={() =>
                          decision.decide(entry, "approved", employeeName, null)
                        }
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        title="Deny PTO request (D)"
                        onClick={() =>
                          decision.decide(entry, "denied", employeeName, null)
                        }
                      >
                        Deny
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        title="Review on timeline (Enter)"
                        onClick={() =>
                          jumpTo(
                            `/availability-pto?employee=${encodeURIComponent(entry.employee_id)}`,
                          )
                        }
                      >
                        Review
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {(summary.dueDrafts.length > 0 ||
          summary.awaitingPublication.length > 0) && (
          <section
            className="triage-section"
            aria-label="Schedules needing action"
          >
            <div className="triage-section-head">
              <h3>
                Schedules needing action (
                {summary.dueDrafts.length + summary.awaitingPublication.length})
              </h3>
              <button
                type="button"
                className="btn-link"
                onClick={() => jumpTo("/schedules")}
              >
                All schedules →
              </button>
            </div>
            <ul className="triage-list">
              {summary.dueDrafts.map(({ schedule, deadline, overdue }) => {
                const key = `draft:${schedule.id}`;
                const active = focusedKey === key;
                return (
                  <li
                    key={schedule.id}
                    data-triage-key={key}
                    className={`triage-card${active ? " is-focused" : ""}`}
                    onMouseEnter={() => {
                      const idx = indexOfKey(key);
                      if (idx >= 0) setFocusIdx(idx);
                    }}
                  >
                    <div className="triage-card-main">
                      <div className="triage-card-top">
                        <span
                          className={`tag ${overdue ? "tag-danger" : "tag-warn"}`}
                        >
                          {overdue ? "Overdue draft" : "Due soon"}
                        </span>
                        <strong>{schedule.name}</strong>
                      </div>
                      <p className="triage-card-sub">
                        Target publish · {displayLocalDateWithWeekday(deadline)}{" "}
                        ({displayLocalDate(schedule.start_date)} –{" "}
                        {displayLocalDate(schedule.end_date)})
                      </p>
                    </div>
                    <div className="triage-card-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => jumpTo(scheduleHref(schedule.id))}
                      >
                        Open draft
                      </button>
                    </div>
                  </li>
                );
              })}
              {summary.awaitingPublication.map((schedule) => {
                const key = `publish:${schedule.id}`;
                const active = focusedKey === key;
                return (
                  <li
                    key={schedule.id}
                    data-triage-key={key}
                    className={`triage-card${active ? " is-focused" : ""}`}
                    onMouseEnter={() => {
                      const idx = indexOfKey(key);
                      if (idx >= 0) setFocusIdx(idx);
                    }}
                  >
                    <div className="triage-card-main">
                      <div className="triage-card-top">
                        <span className="tag tag-final">
                          Awaiting publication
                        </span>
                        <strong>{schedule.name}</strong>
                      </div>
                      <p className="triage-card-sub">
                        Finalized · {displayLocalDate(schedule.start_date)} –{" "}
                        {displayLocalDate(schedule.end_date)} · Not yet recorded
                        as shared with staff
                      </p>
                    </div>
                    <div className="triage-card-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => jumpTo("/schedules?show=awaiting")}
                      >
                        Record publication…
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {summary.backupStale && (
          <section className="triage-section" aria-label="Backup health">
            <div className="triage-section-head">
              <h3>Workspace backup</h3>
            </div>
            <div
              data-triage-key="backup"
              className={`triage-card${focusedKey === "backup" ? " is-focused" : ""}`}
              onMouseEnter={() => {
                const idx = indexOfKey("backup");
                if (idx >= 0) setFocusIdx(idx);
              }}
            >
              <div className="triage-card-main">
                <div className="triage-card-top">
                  <span className="tag tag-warn">
                    {summary.backupLastFailed
                      ? "Last backup failed"
                      : summary.backupNeverSaved
                        ? "No backup yet"
                        : `${summary.backupAgeDays} days ago`}
                  </span>
                  <strong>Save a verified local backup</strong>
                </div>
                <p className="triage-card-sub">
                  {summary.backupLastFailed && summary.backupAgeDays !== null
                    ? `Last saved ${summary.backupAgeDays === 0 ? "today" : `${plural(summary.backupAgeDays, "day")} ago`}. `
                    : ""}
                  Recommended every two weeks or after finalizing a schedule.
                </p>
              </div>
              <div className="triage-card-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => jumpTo("/backup")}
                >
                  Back up now…
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      {items.length > 0 && (
        <footer
          className="triage-footer"
          aria-label="Triage keyboard shortcuts"
        >
          <span>
            <kbd>J</kbd> <kbd>K</kbd> Move
          </span>
          {summary.pendingPto.length > 0 && (
            <>
              <span>
                <kbd>A</kbd> Approve
              </span>
              <span>
                <kbd>D</kbd> Deny
              </span>
            </>
          )}
          <span>
            <kbd>Enter</kbd> Open
          </span>
          {lastDecision && (
            <span>
              <kbd>Z</kbd> Undo
            </span>
          )}
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </footer>
      )}
    </ModalDialog>
  );
}
