import type { ReactNode } from "react";
import type { AppError } from "../lib/ipc";

/** Each warning, with the file it is about. */
export function BackupWarnings({
  warnings,
}: {
  warnings: readonly AppError[];
}) {
  return warnings.map((warning, index) => (
    <p key={index}>
      {warning.message}{" "}
      <span className="literal">{warning.context.destination_path}</span>
    </p>
  ));
}

/** Why a backup failed, and where the files it left are. */
export function BackupFailure({
  failure,
  children,
}: {
  failure: AppError;
  children?: ReactNode;
}) {
  const { destination_path, recovery_path, cleanup_warnings } = failure.context;
  return (
    <div className="notice notice-error">
      <p>{failure.message}</p>
      {destination_path && <p className="literal">{destination_path}</p>}
      {recovery_path && (
        <p>
          Previous file saved at:{" "}
          <span className="literal">{recovery_path}</span>
        </p>
      )}
      <BackupWarnings warnings={cleanup_warnings ?? []} />
      {children}
    </div>
  );
}
