import { useState } from "react";
import { formatHours } from "../lib/duration";
import type { HistoryState } from "../lib/scheduleEditor";
import { historySummary } from "./editSentence";

export interface EditCheckpoint {
  readonly id: string;
  readonly label: string;
  readonly pos: number;
  readonly openCount: number;
  readonly otMinutes: number;
}

/**
 * Floating non-shifting Visual Edit Time Machine (Surface 6 Bold Proposal).
 * Supports exact sequential multi-step undo & redo plus persisted named
 * session checkpoints stamped with live open-shift and overtime counts.
 */
export function TimeMachineScrubber({
  history,
  recentLog,
  checkpoints,
  openCount,
  otMinutes,
  disabled,
  onAddCheckpoint,
  onStep,
  onRedoSteps,
  onUndo,
  onRedo,
  onClose,
}: {
  history: HistoryState;
  recentLog: readonly { action: string; time: string }[];
  checkpoints: readonly EditCheckpoint[];
  openCount: number;
  otMinutes: number;
  disabled: boolean;
  onAddCheckpoint: (checkpoint: EditCheckpoint) => void;
  onStep: (steps: number) => void;
  onRedoSteps: (steps: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClose: () => void;
}) {
  const undoCount = history.undo_count;
  const redoCount = history.redo_count;
  const total = undoCount + redoCount;
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [checkpointName, setCheckpointName] = useState("");
  const currentPos = undoCount;
  const previewPos = previewId ? history.step_ids.indexOf(previewId) : -1;
  const shownPos = previewPos < 0 ? currentPos : previewPos;
  const delta = shownPos - currentPos;

  const currentLabel = history.undo?.summary
    ? historySummary(history.undo.summary)
    : "Earliest retained state";
  const nextRedoLabel = history.redo?.summary
    ? historySummary(history.redo.summary)
    : null;

  function jumpTo(targetPos: number) {
    const diff = targetPos - currentPos;
    if (diff < 0) onStep(-diff);
    else if (diff > 0) onRedoSteps(diff);
    setPreviewId(null);
  }

  function addCheckpoint() {
    const id = history.step_ids[currentPos];
    if (disabled || !id) return;
    const label =
      checkpointName.trim() || `Checkpoint ${checkpoints.length + 1}`;
    onAddCheckpoint({
      id,
      label,
      pos: currentPos,
      openCount,
      otMinutes,
    });
    setCheckpointName("");
  }

  return (
    <section
      className="tm-scrubber"
      role="region"
      aria-label="Schedule edit timeline"
    >
      <div className="tm-head">
        <div className="tm-title">
          <strong>Edit timeline</strong>
          <span className="fine-print">
            Step {currentPos} of {total} · Latest: {currentLabel}
          </span>
        </div>
        <div className="cluster" style={{ gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled || undoCount === 0}
            onClick={onUndo}
          >
            ‹ Undo
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled || redoCount === 0}
            onClick={onRedo}
          >
            Redo ›
          </button>
          {delta !== 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={disabled}
              onClick={() => jumpTo(shownPos)}
            >
              {delta < 0
                ? `Jump back ${-delta} ${-delta === 1 ? "step" : "steps"}`
                : `Jump forward ${delta} ${delta === 1 ? "step" : "steps"}`}
            </button>
          )}
          <div className="tm-pin-form">
            <input
              type="text"
              className="tm-pin-input"
              value={checkpointName}
              placeholder="Checkpoint label…"
              aria-label="Checkpoint label"
              onChange={(e) => setCheckpointName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCheckpoint();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={addCheckpoint}
              title="Pin this exact edit step so you can return to it later"
            >
              Pin step {currentPos}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={onClose}
            aria-label="Close edit timeline"
            title="Close edit timeline (Esc)"
          >
            ✕
          </button>
        </div>
      </div>

      {total > 0 && (
        <div className="tm-track-row">
          <span className="fine-print">Start (0)</span>
          <input
            type="range"
            className="tm-range"
            min={0}
            max={total}
            step={1}
            value={shownPos}
            disabled={disabled}
            aria-label="Scrub edit history position"
            onChange={(e) =>
              setPreviewId(history.step_ids[Number(e.target.value)] ?? null)
            }
          />
          <span className="fine-print">Latest ({total})</span>
        </div>
      )}

      {(checkpoints.length > 0 || history.undo?.summary || nextRedoLabel) && (
        <div className="tm-pills">
          {checkpoints.map((cp) => (
            <button
              key={cp.id}
              type="button"
              className={`tm-pill is-checkpoint${cp.pos === currentPos ? " is-current" : ""}`}
              disabled={disabled || cp.pos === currentPos || cp.pos > total}
              onClick={() => jumpTo(cp.pos)}
              title={`Jump to checkpoint "${cp.label}" (step ${cp.pos} · ${cp.openCount} open · ${formatHours(cp.otMinutes)} OT)`}
            >
              <span>⚑ {cp.label}</span>
              <small>
                Step {cp.pos} · {cp.openCount} open ·{" "}
                {formatHours(cp.otMinutes)} OT
              </small>
            </button>
          ))}
          {history.undo?.summary && (
            <button
              type="button"
              className="tm-pill is-current"
              disabled={disabled}
              onClick={onUndo}
              title="Undo the latest change"
            >
              <span>Undo: {historySummary(history.undo.summary)}</span>
              <small>Step {currentPos}</small>
            </button>
          )}
          {nextRedoLabel && (
            <button
              type="button"
              className="tm-pill is-redo"
              disabled={disabled}
              onClick={onRedo}
            >
              <span>Redo: {nextRedoLabel}</span>
              <small>Step {currentPos + 1}</small>
            </button>
          )}
        </div>
      )}

      {recentLog.length > 0 && (
        <div className="tm-log-strip" aria-label="Recent session activity">
          <span className="tm-log-label">Session log</span>
          {recentLog.slice(0, 3).map((entry, idx) => (
            <span key={`${entry.time}-${idx}`} className="tm-log-entry">
              {entry.action} <small>{entry.time}</small>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
