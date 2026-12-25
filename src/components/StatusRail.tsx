import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { useDraftSave, usePendingDrafts } from "../hooks/useWindowDraft";
import type { AttentionSummary } from "../lib/attentionSignals";
import { managerRoutes, routeByKey } from "../lib/appManifest";
import { useShellStatus } from "../lib/shellStatus";
import { getThemeDefinition, type ThemePreference } from "../lib/themes";

function currentShiftPhase(now: Date): {
  readonly label: string;
  readonly clock: string;
} {
  const hour = now.getHours();
  const hh = String(hour).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const label =
    hour >= 7 && hour < 15
      ? "Day shift"
      : hour >= 15 && hour < 23
        ? "Evening shift"
        : "Night shift";
  return { label, clock: `${hh}${mm}` };
}

/**
 * Permanent 30px Clinical Telemetry Rail.
 * Owns live operational context (shift phase, active route/schedule metrics,
 * save/toast feedback, and backup freshness) without duplicating AppRail chrome.
 */
export function StatusRail({
  attention,
  theme,
  circadianAuto,
}: {
  attention: AttentionSummary;
  theme: ThemePreference;
  circadianAuto: boolean;
}) {
  const { pathname, search } = useLocation();
  const { context, toast } = useShellStatus();
  const [phase, setPhase] = useState(() => currentShiftPhase(new Date()));
  const unsavedSubject = usePendingDrafts(() => {});

  useEffect(() => {
    const sync = () => setPhase(currentShiftPhase(new Date()));
    const timer = window.setInterval(sync, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const route = managerRoutes.find((r) => r.path === pathname);
  const routeLabel =
    pathname === routeByKey.settings.path
      ? new URLSearchParams(search).get("tab") === "appearance"
        ? "Appearance"
        : "Rules"
      : (route?.label ?? "Shift Happens");

  const activeTheme = getThemeDefinition(theme);
  const backupWarn =
    attention.backupStale ||
    attention.backupNeverSaved ||
    attention.backupLastFailed;
  const backupTitle = attention.backupLastFailed
    ? "Backup failed"
    : attention.backupNeverSaved
      ? "No backup yet"
      : attention.backupStale
        ? `Backup ${attention.backupAgeDays ?? ""}d old`
        : attention.backupAgeDays !== null
          ? attention.backupAgeDays === 0
            ? "Backed up today"
            : `Backed up ${attention.backupAgeDays}d ago`
          : "Local SQLite";
  const backupTooltip = attention.backupLastFailed
    ? "The last backup failed — open Backup to save a fresh copy"
    : attention.backupNeverSaved
      ? "No backup saved yet — open Backup to protect your workspace"
      : attention.backupStale
        ? `Last backup was ${attention.backupAgeDays ?? "many"} days ago — open Backup`
        : "Local SQLite workspace — open Backup";

  const { save, saving } = useDraftSave();
  const canQuickSave = save && !saving;

  return (
    <footer className="status-rail" aria-label="Workspace telemetry">
      <div className="status-rail-group">
        <span
          className="status-rail-phase"
          title={`Local hospital clock: ${phase.clock}`}
        >
          {phase.label} · {phase.clock}
        </span>
        <span className="status-rail-sep" aria-hidden="true" />
        <span className="status-rail-crumb">
          <strong>{context?.label ?? routeLabel}</strong>
          {context?.detail && (
            <span className="status-rail-detail">{context.detail}</span>
          )}
          {context?.badge && (
            <span
              className={`status-rail-pill is-${context.tone ?? "neutral"}`}
            >
              {context.badge}
            </span>
          )}
        </span>
      </div>

      <div className="status-rail-center" role="status" aria-live="polite">
        {toast ? (
          <span className={`status-rail-toast is-${toast.tone ?? "ok"}`}>
            {toast.text}
          </span>
        ) : unsavedSubject ? (
          canQuickSave ? (
            <button
              type="button"
              className="status-rail-dirty"
              onClick={save}
              title={`Save unsaved edits to ${unsavedSubject} (Ctrl+S)`}
            >
              <span className="dirty-dot" aria-hidden="true" />
              <span>Unsaved: {unsavedSubject}</span>
              <kbd>Ctrl+S</kbd>
            </button>
          ) : (
            <span className="status-rail-toast is-warn">
              Unsaved: {unsavedSubject}
            </span>
          )
        ) : (
          <span className="status-rail-quiet">Local SQLite workspace</span>
        )}
      </div>

      <div className="status-rail-group is-right">
        <Link
          to={routeByKey.backup.path}
          className={`status-rail-link${backupWarn ? " is-warn" : ""}`}
          title={backupTooltip}
        >
          <span
            className={`status-rail-dot${backupWarn ? " is-warn" : " is-ok"}`}
            aria-hidden="true"
          />
          <span>{backupTitle}</span>
        </Link>
        {circadianAuto && (
          <>
            <span className="status-rail-sep" aria-hidden="true" />
            <span
              className="status-rail-quiet"
              title={`Auto shift lighting active (${activeTheme.name})`}
            >
              Auto · {activeTheme.name}
            </span>
          </>
        )}
      </div>
    </footer>
  );
}
