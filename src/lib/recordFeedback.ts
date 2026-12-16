import { describeError, describeWarnings } from "./errors";
import { unreachableResult, type CommandResult } from "./ipc";

export const errorText = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Shift Happens couldn't finish that.";

export interface Feedback {
  message: string;
  stale: boolean;
  failed: boolean;
}
export function mutationFeedback<T>(
  result: CommandResult<T>,
  success: ((data: T) => void) | undefined,
  setFeedback: (value: Feedback) => void,
  message: string | null | ((data: T) => string),
) {
  const show = (text: string, failed = false, stale = false) =>
    setFeedback({ message: text, stale, failed });
  switch (result.status) {
    case "success":
      success?.(result.data);
      if (message === null) return;
      show(
        [
          typeof message === "function" ? message(result.data) : message,
          describeWarnings(result.warnings),
        ]
          .filter(Boolean)
          .join(" "),
      );
      break;
    case "no_change":
      success?.(result.data);
      if (message === null) return;
      show("No changes to save.");
      break;
    case "canceled":
      show("Canceled.");
      break;
    case "requires_overwrite":
    case "requires_confirmation":
      show("Review the warnings and confirm this change.");
      break;
    case "stale_revision":
      show(describeError(result.error), true, true);
      break;
    case "validation_error":
    case "blocked":
    case "failure":
      show(describeError(result.error), true);
      break;
    default:
      unreachableResult(result);
  }
}
