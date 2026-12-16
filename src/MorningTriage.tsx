import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ModalDialog } from "./components/ModalDialog";
import type { AttentionSummary } from "./lib/attentionSignals";
import { entryData, updatePto, type PtoEntry } from "./lib/availabilityPto";
import { displayLocalDate, displayLocalDateWithWeekday } from "./lib/localDate";
import { useRecordMutation } from "./hooks/useRecordMutation";
import { RecordFeedback } from "./RecordControls";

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
  const navigate = useNavigate();
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const [lastDecision, setLastDecision] = useState<{
    entry: PtoEntry;
    employeeName: string;
    action: "approved" | "denied";
  } | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // A decided card and a used Undo row both leave the sheet, which would
  // drop keyboard focus.
  useEffect(() => {
    if (busy) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && !focused.matches("dialog"))
      return;
    (lastDecision ? undoButton : title).current?.focus();
  }, [lastDecision, busy]);

  function jumpTo(path: string) {
    onClose();
    void navigate(path);
  }

  function decidePto(
    entry: PtoEntry,
    employeeName: string,
    status: "approved" | "denied",
  ) {
    const updated = { ...entryData(entry), status };
    void run(() => updatePto(entry, updated), {
      // The Undo row below says what was decided.
      success: null,
      onSuccess: (saved) => {
        setLastDecision({ entry: saved, employeeName, action: status });
        onRefresh();
      },
    });
  }

  function undoDecision() {
    if (!lastDecision || busy) return;
    const restored = {
      ...entryData(lastDecision.entry),
      status: "requested" as const,
    };
    void run(() => updatePto(lastDecision.entry, restored), {
      success: `Restored PTO request for ${lastDecision.employeeName}.`,
      onSuccess: () => {
        setLastDecision(null);
        onRefresh();
      },
      onFailure: () => setLastDecision(null),
    });
  }

  if (!open) return null;
  return (
    <ModalDialog
      className="sheet triage-sheet"
      aria-labelledby="triage-title"
      busy={busy}
      onClose={onClose}
    >
      <header className="sheet-header">
        <div>
          <h2 id="triage-title" ref={title} tabIndex={-1}>
            Attention &amp; Morning Triage
          </h2>
          <p className="field-help" style={{ margin: "2px 0 0" }}>
            Cross-app actionables across PTO, schedules, and backups.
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
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </header>

      <div className="sheet-body triage-body">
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
          <div className="notice notice-info triage-undo-row" role="status">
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
                onClick={undoDecision}
              >
                Undo
              </button>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setLastDecision(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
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
              {summary.pendingPto.map(({ entry, employeeName }) => (
                <li key={entry.id} className="triage-card">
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
                  </div>
                  <div className="triage-card-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() => decidePto(entry, employeeName, "approved")}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => decidePto(entry, employeeName, "denied")}
                    >
                      Deny
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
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
              ))}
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
              {summary.dueDrafts.map(({ schedule, deadline, overdue }) => (
                <li key={schedule.id} className="triage-card">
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
                      Target publish · {displayLocalDateWithWeekday(deadline)} (
                      {displayLocalDate(schedule.start_date)} –{" "}
                      {displayLocalDate(schedule.end_date)})
                    </p>
                  </div>
                  <div className="triage-card-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() =>
                        jumpTo(`/?id=${encodeURIComponent(schedule.id)}`)
                      }
                    >
                      Open draft
                    </button>
                  </div>
                </li>
              ))}
              {summary.awaitingPublication.map((schedule) => (
                <li key={schedule.id} className="triage-card">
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
              ))}
            </ul>
          </section>
        )}

        {summary.backupStale && (
          <section className="triage-section" aria-label="Backup health">
            <div className="triage-section-head">
              <h3>Workspace backup</h3>
            </div>
            <div className="triage-card">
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
    </ModalDialog>
  );
}
