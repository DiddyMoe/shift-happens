import { useLayoutEffect, useRef, useState } from "react";
import { unreachableResult, type CommandResult } from "../lib/ipc";

type Operation = "Backup" | "Export";
type WriteFile<T> = (
  path: string | null,
  token: string | null,
) => Promise<CommandResult<T>>;
type Destination = Extract<
  CommandResult<never>,
  { status: "requires_overwrite" }
>;
type SaveResult<T> =
  | Exclude<CommandResult<T>, Destination>
  | (Destination & { write: WriteFile<T> })
  | { status: "unavailable"; message: string };

function saveNotice<T>(operation: Operation, result: SaveResult<T> | null) {
  if (!result) return null;
  switch (result.status) {
    case "success":
      return operation === "Export" ? "Export saved and verified." : null;
    case "canceled":
      return `${operation} canceled. No file was written.`;
    case "unavailable":
      return result.message;
    case "no_change":
    case "requires_confirmation":
      return operation === "Backup"
        ? "Something unexpected happened. Check the file before trying again."
        : "Something unexpected happened. Check the destination folder before trying again.";
    case "requires_overwrite":
    case "failure":
    case "blocked":
    case "validation_error":
    case "stale_revision":
      return null;
    default:
      return unreachableResult(result);
  }
}

/** Retain the original write (including the reviewed export revision and
 * audience) alongside the exact destination and token returned by the desktop. */
export function useFileSave<T>(operation: Operation) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SaveResult<T> | null>(null);
  const confirmation = result?.status === "requires_overwrite" ? result : null;
  const active = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  async function run(
    write: WriteFile<T>,
    destination: (() => Promise<string | null>) | Destination | null,
  ) {
    if (active.current) return;
    active.current = true;
    const serial = generation.current;
    setBusy(true);
    // Keep the confirmation dialog mounted and disabled while it resolves.
    if (typeof destination === "function") setResult(null);
    try {
      const choosing = typeof destination === "function";
      const path = choosing
        ? await destination()
        : (destination?.destination_path ?? null);
      const token = choosing ? null : (destination?.overwrite_token ?? null);
      if (serial !== generation.current) return;
      const outcome = await write(path, token);
      if (serial !== generation.current) return;
      setResult(
        outcome.status === "requires_overwrite"
          ? { ...outcome, write }
          : outcome,
      );
      return outcome.status;
    } catch {
      if (serial !== generation.current) return;
      setResult({
        status: "unavailable",
        message:
          destination === null
            ? "Backup canceled. No backup attempt started."
            : `Shift Happens didn't get a response from the ${operation.toLowerCase()}. Check the destination folder before trying again.`,
      });
    } finally {
      active.current = false;
      if (serial === generation.current) setBusy(false);
    }
  }

  function cancel() {
    if (active.current || !confirmation) return;
    // Backups report cancellation through the desktop. Exports cancel locally.
    if (operation === "Backup") void run(confirmation.write, null);
    else setResult({ status: "canceled" });
  }

  return {
    busy,
    notice: saveNotice(operation, result),
    file: result?.status === "success" ? result.data : null,
    warnings: result?.status === "success" ? (result.warnings ?? []) : [],
    failure: result && "error" in result ? result.error : null,
    confirmation,
    clearResult: () => setResult(null),
    start: (choose: () => Promise<string | null>, write: WriteFile<T>) =>
      run(write, choose),
    confirm: () =>
      confirmation ? run(confirmation.write, confirmation) : undefined,
    cancel,
  };
}
