import { useRef, useState } from "react";
import { useAnnouncement } from "../lib/announce";
import {
  applyDatabaseRestore,
  chooseRestoreSource,
  stageDatabaseRestore,
  type RestorePreview,
} from "../lib/backup";
import { unreachableResult, type AppError } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";

/** Choosing, checking and confirming a backup to restore. The backend checks a
 * copy first, and the next startup installs that copy. */
export function useRestore() {
  const [phase, setPhase] = useState<
    "idle" | "checking" | "confirm" | "restoring" | "restarting"
  >("idle");
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [failure, setFailure] = useState<AppError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = useRef(false);
  useAnnouncement(failure?.message, "assertive", failure);
  useAnnouncement(notice);
  async function choose() {
    if (active.current) return;
    active.current = true;
    setFailure(null);
    setNotice(null);
    try {
      const path = await chooseRestoreSource();
      if (!path) return;
      setPhase("checking");
      const result = await stageDatabaseRestore(path);
      switch (result.status) {
        case "requires_confirmation":
          setPreview(result.data);
          setPhase("confirm");
          return;
        case "canceled":
          break;
        case "failure":
        case "blocked":
        case "validation_error":
        case "stale_revision":
          setFailure(result.error);
          break;
        case "success":
        case "no_change":
        case "requires_overwrite":
          setNotice(
            "Something unexpected happened while checking the backup. Nothing was changed.",
          );
          break;
        default:
          unreachableResult(result);
      }
      setPhase("idle");
    } catch (error) {
      setNotice(errorText(error));
      setPhase("idle");
    } finally {
      active.current = false;
    }
  }
  async function confirm() {
    if (!preview || active.current) return;
    active.current = true;
    setPhase("restoring");
    try {
      const result = await applyDatabaseRestore(preview.staged_id);
      // Success keeps the restoring state; the backend restarts the app.
      if (result.status === "success") return;
      setPreview(null);
      if ("error" in result) {
        setFailure(result.error);
        // The data is already closed, so the page stays blocked until the
        // backend restarts the app.
        if (result.error.context.stage === "restarting") {
          setPhase("restarting");
          return;
        }
      } else
        setNotice(
          "Something unexpected happened while restoring. Nothing was changed.",
        );
      setPhase("idle");
    } catch (error) {
      setPreview(null);
      setPhase("idle");
      setNotice(errorText(error));
    } finally {
      active.current = false;
    }
  }
  function cancel() {
    setPreview(null);
    setPhase("idle");
  }
  return { phase, preview, failure, notice, choose, confirm, cancel };
}
