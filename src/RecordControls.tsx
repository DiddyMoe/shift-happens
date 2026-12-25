import { type RecordFilter } from "./lib/records";
import {
  useDraftSave,
  pendingDrafts,
  usePendingDrafts,
  useWindowDraft,
} from "./hooks/useWindowDraft";
import { useBlocker, type BlockerFunction } from "react-router";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ModalDialog } from "./components/ModalDialog";
import type { Feedback } from "./lib/recordFeedback";
import { scrollIntoViewGently } from "./lib/reveal";
import { announceFeedback, useAnnouncement } from "./lib/announce";
import { focusNearestHeading } from "./lib/focusNearestHeading";

export function RecordFeedback({
  feedback,
  busy,
  onReload,
  reloadLabel = "Reload latest record and discard edits",
  errorsOnly = false,
}: {
  feedback: Feedback | null;
  busy: boolean;
  onReload: () => void;
  reloadLabel?: string;
  /** When true, only errors and stale-revision notices render as banners (routine saves appear inline without layout shift). */
  errorsOnly?: boolean;
}) {
  if (!feedback) return null;
  if (errorsOnly && !feedback.failed && !feedback.stale) return null;
  return (
    <FeedbackNotice
      feedback={feedback}
      busy={busy}
      onReload={onReload}
      reloadLabel={reloadLabel}
    />
  );
}

/** Zero-layout-shift inline status tag for detail headers. */
export function SaveStatusPill({
  dirty,
  feedback,
}: {
  dirty: boolean;
  feedback: Feedback | null;
}) {
  const saved = feedback && !feedback.failed && !feedback.stale;
  useAnnouncement(
    saved && !dirty ? feedback.message : null,
    "polite",
    feedback,
  );
  if (dirty) {
    return (
      <span className="tag tag-warn">
        <span className="dirty-dot" aria-hidden="true" />
        Unsaved
      </span>
    );
  }
  if (saved) {
    return (
      <span className="tag tag-ok" title={feedback.message}>
        ✓ {feedback.message}
      </span>
    );
  }
  return null;
}

/** Tabs keep their editors mounted. Leaving the page would lose the draft. */
export function DirtyPageGuard({
  dirty,
  subject,
  guardSearch = false,
}: {
  dirty: boolean;
  subject: string;
  guardSearch?: boolean;
}) {
  useWindowDraft(dirty, subject);
  return <DraftNavigationGuard guardSearch={guardSearch} />;
}

/** Guards the edits of the page and of any dialog open over it when
 * navigating with Back, Help or Find. */
export function DraftNavigationGuard({
  guardSearch = false,
}: {
  guardSearch?: boolean | ((next: URLSearchParams) => boolean);
}) {
  return (
    <NavigationGuard
      losesEdits={({ currentLocation, nextLocation }) => {
        if (!pendingDrafts()) return false;
        if (currentLocation.pathname !== nextLocation.pathname) return true;
        if (currentLocation.search === nextLocation.search) return false;
        return typeof guardSearch === "function"
          ? guardSearch(new URLSearchParams(nextLocation.search))
          : guardSearch;
      }}
    />
  );
}

/**
 * Asks before a navigation that loses edits. React Router supports one blocker
 * per page, so a page renders only one of these.
 */
export function NavigationGuard({
  losesEdits,
  onLeave,
  onStay,
}: {
  losesEdits: BlockerFunction;
  onLeave?: () => void;
  onStay?: () => void;
}) {
  // The router asks about every navigation, and each one replaces the one it
  // was holding. It throws when told to continue one that was already answered
  // or replaced, and `blocker` can still show that one until the next render.
  // For example, a draft can finish generating while the prompt is open.
  const awaitingAnswer = useRef(false);
  const blocker = useBlocker((navigation) => {
    awaitingAnswer.current = losesEdits(navigation);
    return awaitingAnswer.current;
  });
  if (blocker.state !== "blocked") return null;
  function answer(action: () => void) {
    if (!awaitingAnswer.current) return;
    awaitingAnswer.current = false;
    action();
  }
  return (
    <LeavePrompt
      onCancel={() =>
        answer(() => {
          onStay?.();
          blocker.reset();
        })
      }
      onLeave={() =>
        answer(() => {
          onLeave?.();
          blocker.proceed();
        })
      }
    />
  );
}

/** Mounted while the router holds back a navigation. */
function LeavePrompt({
  onLeave,
  onCancel,
}: {
  onLeave: () => void;
  onCancel: () => void;
}) {
  const subject = usePendingDrafts(onLeave);
  const { saving, save, error } = useDraftSave();
  return subject ? (
    <DirtySwitchDialog
      subject={subject}
      busy={saving}
      error={error}
      onSaveAndContinue={save}
      onCancel={onCancel}
      onDiscard={onLeave}
    />
  ) : null;
}

/** Shared 3-way unsaved-changes guard for master-detail screens. */
export function DirtySwitchDialog({
  subject,
  busy = false,
  closingWindow = false,
  error,
  onSaveAndContinue,
  onDiscard,
  onCancel,
}: {
  subject: string;
  busy?: boolean;
  closingWindow?: boolean;
  error?: string;
  onSaveAndContinue?: (() => void) | undefined;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  useAnnouncement(error, "assertive");
  return (
    <ModalDialog
      isolateKeys
      aria-labelledby={titleId}
      busy={busy}
      onClose={onCancel}
    >
      <h2 id={titleId}>
        {closingWindow ? "Close Shift Happens?" : "Unsaved changes"}
      </h2>
      {closingWindow ? (
        <>
          <p>Closing now will discard unsaved changes.</p>
          <p>
            <strong>{subject}</strong>
          </p>
        </>
      ) : (
        <p>
          You have unsaved edits to <strong>{subject}</strong>. What would you
          like to do before leaving?
        </p>
      )}
      {error && <p className="notice notice-error">{error}</p>}
      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={onDiscard}
        >
          {closingWindow ? "Discard and close" : "Discard changes"}
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={onCancel}
        >
          Keep editing
        </button>
        {onSaveAndContinue && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={onSaveAndContinue}
          >
            {busy
              ? "Saving…"
              : closingWindow
                ? "Save & close"
                : "Save & continue"}
          </button>
        )}
      </div>
    </ModalDialog>
  );
}

/** A result message that scrolls into view when it appears, so the outcome
 * of a Save or Archive at the bottom of a long form is never off-screen. */
function FeedbackNotice({
  feedback,
  busy,
  onReload,
  reloadLabel,
}: {
  feedback: Feedback;
  busy: boolean;
  onReload: () => void;
  reloadLabel: string;
}) {
  const notice = useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = useState<Feedback | null>(null);
  useEffect(() => {
    scrollIntoViewGently(notice.current);
    announceFeedback(feedback);
  }, [feedback]);
  const dismissible = !feedback.failed && !feedback.stale;
  if (dismissible && dismissed === feedback) return null;
  return (
    <div
      ref={notice}
      className={`notice ${feedback.failed ? "notice-error" : "notice-success"}${dismissible ? " is-dismissible" : ""}`}
    >
      <p>{feedback.message}</p>
      {feedback.stale && (
        <button
          className="btn btn-sm"
          type="button"
          disabled={busy}
          onClick={(event) => {
            focusNearestHeading(event);
            onReload();
          }}
        >
          {reloadLabel}
        </button>
      )}
      {dismissible && (
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          aria-label="Dismiss notice"
          onClick={(event) => {
            focusNearestHeading(event);
            setDismissed(feedback);
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

export function RecordNameField({
  value,
  onChange,
  label = "Name",
  ...inputProps
}: {
  label?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  value: string;
  onChange: (name: string) => void;
}) {
  const [touched, setTouched] = useState(false);
  const name = value.trim();
  const count = Array.from(name).length;
  const error = !name
    ? "Enter a name."
    : count > 120
      ? "Use at most 120 characters for the name."
      : "";
  useAnnouncement(touched ? error : "");
  return (
    <label>
      <span className="field-label-row">
        <span>{label}</span>
        {count >= 100 && (
          <span
            className={count > 120 ? "field-count is-error" : "field-count"}
          >
            {count}/120
          </span>
        )}
      </span>
      <input
        {...inputProps}
        required
        maxLength={240}
        aria-invalid={touched && error ? true : undefined}
        value={value}
        ref={(input) => {
          input?.setCustomValidity(error);
          // React focuses the field but never writes the attribute, which
          // useModalDialog needs because the dialog isn't open yet.
          input?.toggleAttribute("autofocus", !!inputProps.autoFocus);
        }}
        onBlur={() => setTouched(true)}
        onChange={(event) => onChange(event.target.value)}
      />
      {touched && error && <span className="field-error">{error}</span>}
    </label>
  );
}

const FILTER_OPTIONS: readonly (readonly [RecordFilter, string, string])[] = [
  ["current", "Current", "Active and inactive records"],
  ["active", "Active", "Active records only"],
  ["inactive", "Inactive", "Inactive records only"],
  ["archived", "Archived", "Archived records only"],
  ["all", "All", "All records including archived"],
];

export function RecordFilterSelect({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: RecordFilter;
  onChange: (v: RecordFilter) => void;
  label: string;
  disabled?: boolean;
}) {
  const labelId = useId();
  return (
    <div className="filter-segmented">
      <span className="field-label" id={labelId}>
        {label}
      </span>
      <div className="segmented" role="group" aria-labelledby={labelId}>
        {FILTER_OPTIONS.map(([option, text, title]) => (
          <button
            key={option}
            type="button"
            disabled={disabled}
            title={title}
            aria-pressed={value === option}
            onClick={() => onChange(option)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
export function Confirmation({
  title,
  children,
  busy,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  confirmLabel = "Confirm",
  busyLabel = "Working…",
  danger = false,
  tone,
}: {
  title: string;
  children: ReactNode;
  busy: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Names the action, for example "Archive employee". */
  confirmLabel?: string;
  /** Shown on the confirm button while the action runs, e.g. "Archiving…". */
  busyLabel?: string;
  /** Styles the confirm action as destructive. */
  danger?: boolean;
  /** Optional header tone icon ("warning" or "danger"). Defaults to "danger" when `danger` is true. */
  tone?: "default" | "warning" | "danger";
}) {
  const titleId = useId();
  const effectiveTone = tone ?? (danger ? "danger" : "default");
  return (
    <ModalDialog aria-labelledby={titleId} busy={busy} onClose={onCancel}>
      <div className="dialog-head">
        {effectiveTone !== "default" && (
          <span
            className={`dialog-tone-icon is-${effectiveTone}`}
            aria-hidden="true"
          >
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
              <path
                d="M9.13 3.4a1 1 0 0 1 1.74 0l6.9 12.1A1 1 0 0 1 16.9 17H3.1a1 1 0 0 1-.87-1.5l6.9-12.1Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path
                d="M10 7.75v4"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
              <circle cx="10" cy="14.2" r="1" fill="currentColor" />
            </svg>
          </span>
        )}
        <h2 id={titleId}>{title}</h2>
      </div>
      {children}
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
          disabled={busy || confirmDisabled}
          onClick={onConfirm}
        >
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </ModalDialog>
  );
}

/** A failed read, with the one action that helps: trying it again. */
export function LoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  useAnnouncement(message, "assertive");
  return (
    <div className="notice notice-error">
      <p>{message}</p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={(event) => {
          focusNearestHeading(event);
          onRetry();
        }}
      >
        Try again
      </button>
    </div>
  );
}

/** Background rules for a section, available on request instead of always
 * filling the screen. */
export function HowItWorks({
  children,
  label = "How this works",
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <details className="how-it-works">
      <summary>{label}</summary>
      <div className="how-it-works-body">{children}</div>
    </details>
  );
}

/** The caller describes dependencies and the effect on existing records. */
export function RecordStatusConfirmation({
  kind,
  subject,
  dirty = false,
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  kind: "archive" | "inactive";
  subject: string;
  dirty?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const archive = kind === "archive";
  return (
    <Confirmation
      title={archive ? `Archive ${subject}?` : `Make ${subject} inactive?`}
      confirmLabel={archive ? `Archive ${subject}` : "Make inactive"}
      busyLabel={archive ? "Archiving…" : "Saving…"}
      danger={archive}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {archive && dirty && (
        <p>Archiving will discard unsaved changes to this {subject}.</p>
      )}
      {children}
    </Confirmation>
  );
}
