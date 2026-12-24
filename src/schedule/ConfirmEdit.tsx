import { Confirmation } from "../RecordControls";
import type { Assignment } from "../lib/schedules";
import { Findings } from "./CandidateAnalysis";
import { describeShift, shiftPlace, type PlanBefore } from "./editSentence";
import type { PendingAdd, PendingAssign } from "./useAssignmentEdits";

/*
 * Undo cannot take back an added or a removed shift, so these two edits still
 * ask first. So does an edit that shows its warnings before the click, when it
 * turns out to have another one. Every other edit is saved at once and told in
 * the result bar.
 */

interface Props {
  plan: PlanBefore;
  /** Whether there are earlier changes that can be undone now. */
  hasUndo: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmAdd({
  pending,
  plan,
  hasUndo,
  ...dialog
}: Props & { pending: PendingAdd }) {
  const { outcome, request } = pending;
  const warnings = outcome.analysis.warnings;
  const shift = { ...outcome.assignment, operational_day_label: "" };
  // The answer that asks first has no one on the shift yet.
  const who = plan.roster.employeeNames.get(request.employee_id ?? "");
  return (
    <Confirmation
      title="Add this shift?"
      tone="warning"
      confirmLabel="Add shift"
      busyLabel="Adding…"
      {...dialog}
    >
      <div className="stack">
        <p>
          <strong>
            {who ? `${who}: ` : "Open shift: "}
            {shiftPlace(shift)}
          </strong>
        </p>
        {warnings.length > 0 ? (
          <Findings
            findings={warnings}
            tone="warning"
            employeeNames={plan.roster.employeeNames}
          />
        ) : (
          <p className="muted">The warnings no longer apply.</p>
        )}
        <p className="muted">
          Undo can’t take an added shift back
          {hasUndo ? ", and earlier changes can’t be undone any more." : "."}
        </p>
      </div>
    </Confirmation>
  );
}

const anyway = {
  edit: {
    title: "Assign this shift anyway?",
    why: "This change also brings:",
    confirmLabel: "Assign anyway",
    busyLabel: "Assigning…",
  },
  swap: {
    title: "Swap these shifts anyway?",
    why: "The list compares only hours, rest and days in a row. This swap also brings:",
    confirmLabel: "Swap anyway",
    busyLabel: "Swapping…",
  },
  pair: {
    title: "Move both people anyway?",
    why: "This move also brings:",
    confirmLabel: "Apply both anyway",
    busyLabel: "Applying…",
  },
} as const;

/** Who gets which shift, one line for each. */
function movesOf({ outcome, ...command }: PendingAssign, plan: PlanBefore) {
  const line = (employeeId: string | null | undefined, shiftId: string) => {
    const shift = plan.roster.get(shiftId);
    return shift
      ? `${plan.roster.employeeNames.get(employeeId ?? "") ?? "Open"}: ${shiftPlace(shift)}`
      : "";
  };
  if (command.kind === "swap") {
    const { first_assignment_id: first, second_assignment_id: second } =
      command.request;
    return [
      line(plan.roster.get(second)?.assigned_employee_id, first),
      line(plan.roster.get(first)?.assigned_employee_id, second),
    ];
  }
  if (command.kind === "pair")
    return [command.request.first, command.request.second].map((leg) =>
      line(leg.employee_id, leg.assignment_id),
    );
  const { action, assignment_id } = command.request;
  return action.kind === "assign"
    ? [line(action.employee_id, assignment_id)]
    : [shiftPlace({ ...outcome.assignment, operational_day_label: "" })];
}

export function ConfirmAssign({
  pending,
  plan,
  busy,
  onConfirm,
  onCancel,
}: Omit<Props, "hasUndo"> & { pending: PendingAssign }) {
  const { why, ...words } = anyway[pending.kind];
  return (
    <Confirmation
      {...words}
      tone="warning"
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="stack">
        <div>
          {movesOf(pending, plan).map((move) => (
            <p key={move}>
              <strong>{move}</strong>
            </p>
          ))}
        </div>
        <p>{why}</p>
        <Findings
          findings={pending.unseen}
          tone="warning"
          employeeNames={plan.roster.employeeNames}
        />
      </div>
    </Confirmation>
  );
}

export function ConfirmRemove({
  shift,
  plan,
  hasUndo,
  ...dialog
}: Props & { shift: Assignment }) {
  return (
    <Confirmation
      title="Remove this added shift?"
      danger
      confirmLabel="Remove shift"
      busyLabel="Removing…"
      {...dialog}
    >
      <div className="stack">
        <p>
          <strong>{describeShift(shift, plan)}</strong>
        </p>
        <p className="muted">
          Undo can’t bring it back
          {hasUndo ? ", and earlier changes can’t be undone any more." : "."}
        </p>
      </div>
    </Confirmation>
  );
}
