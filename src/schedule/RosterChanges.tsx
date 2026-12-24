import { displayLocalDate } from "../lib/localDate";
import { displayShiftInterval } from "../lib/localDateTime";
import { useMemo, useState } from "react";
import { useLocalToday } from "../hooks/useLocalToday";
import { Publication } from "./Publication";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { staffNameKey } from "../lib/staffLabels";
import { desktopInvoke } from "../lib/ipc";
import type { Schedule } from "../lib/schedules";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { DirtySwitchDialog, LoadError } from "../RecordControls";
import { ModalDialog } from "../components/ModalDialog";
import { useAnnouncement } from "../lib/announce";
import { CopyButton } from "../components/CopyPath";
import { readPreference, writePreference } from "../lib/preferences";

/** The changes each employee was marked as told about, by employee id. */
function readNotified(key: string): Map<string, string> {
  try {
    return new Map(
      JSON.parse(readPreference(key) ?? "[]") as [string, string][],
    );
  } catch {
    return new Map();
  }
}

interface ShiftChange {
  assignment_id: string;
  slot_group?: [string, string];
  employee_id: string | null;
  employee_name: string | null;
  current_name: string | null;
  current_id: string | null;
  actual_start_datetime: string;
  actual_end_datetime: string;
  position: string;
  /** A shift added to, or removed from, the schedule since the baseline. */
  change?: "added" | "removed";
}

interface RosterReport {
  current_date: string | null;
  published_on: string | null;
  final_revision: number | null;
  changes: ShiftChange[];
  label_changes: { before: string; after: string; employee_id: string }[];
}

/** What a group's message lists, without ids that change when a shift moves
    between numbered slots or is removed and added back. */
function shiftList(rows: ShiftChange[]) {
  return rows
    .map((row) =>
      JSON.stringify([
        row.actual_start_datetime,
        row.actual_end_datetime,
        row.position,
      ]),
    )
    .sort();
}

function summarize({ changes, label_changes, final_revision }: RosterReport) {
  // A person (or an opening) can move between numbered slots without
  // changing the staff roster, and an extra shift that is removed and added
  // back gets a new id. Match each previous slot at most once.
  const previousSlots = new Map<string, ShiftChange[]>();
  const retainedBefore = new Set<ShiftChange>();
  const retainedAfter = new Set<ShiftChange>();
  function labelKey({
    employee_id,
    before,
    after,
  }: RosterReport["label_changes"][number]) {
    return JSON.stringify([employee_id, before, after]);
  }
  const labels = new Map(
    label_changes.map((change) => [labelKey(change), change]),
  );
  function slotKey(row: ShiftChange, id: string | null) {
    return JSON.stringify([
      row.slot_group,
      row.actual_start_datetime,
      row.actual_end_datetime,
      row.position,
      id,
    ]);
  }
  let readded = 0;
  for (const row of changes) {
    if (!row.slot_group && row.change !== "removed") continue;
    const key = slotKey(row, row.employee_id);
    const slots = previousSlots.get(key);
    if (slots) slots.push(row);
    else previousSlots.set(key, [row]);
  }
  for (const row of changes) {
    if (!row.slot_group && row.change !== "added") continue;
    const previous = previousSlots.get(slotKey(row, row.current_id))?.pop();
    if (!previous) continue;
    retainedBefore.add(previous);
    retainedAfter.add(row);
    // The removed and the added shift are two rows for one unchanged shift.
    if (row.change === "added") readded++;
    const before = previous.employee_name;
    const after = row.current_name;
    if (row.current_id && before && after && before !== after) {
      const change = { before, after, employee_id: row.current_id };
      labels.set(labelKey(change), change);
    }
  }
  // Assignments retain their display names when a profile is renamed.
  // Keep every printed name on each side, grouped by the same identity.
  interface Changes {
    previous: Set<string>;
    current: Set<string>;
    removed: ShiftChange[];
    added: ShiftChange[];
  }
  const groups = new Map<string | null, Changes>();
  function person(id: string | null): Changes {
    let group = groups.get(id);
    if (!group) {
      group = {
        previous: new Set(),
        current: new Set(),
        removed: [],
        added: [],
      };
      groups.set(id, group);
    }
    return group;
  }
  let newlyOpen = 0,
    filled = 0;
  for (const row of changes) {
    // An added shift had no one before; a removed one has no one now.
    if (!retainedBefore.has(row) && row.change !== "added") {
      if (row.employee_id) {
        const group = person(row.employee_id);
        if (row.employee_name) group.previous.add(row.employee_name);
        group.removed.push(row);
      } else if (row.change === "removed") person(null).removed.push(row);
      else filled++;
    }
    if (retainedAfter.has(row) || row.change === "removed") continue;
    if (row.current_id) {
      const name = row.current_name;
      const group = person(row.current_id);
      if (name) group.current.add(name);
      group.added.push(row);
    } else {
      newlyOpen++;
      person(null).added.push(row);
    }
  }
  // The same printed name can move between people across two rosters, even
  // when it only occurs once in each. Never merge those rows by name.
  const owners = new Map<string, string>();
  let reusedName = false;
  function recordOwner(name: string, id: string) {
    const key = staffNameKey(name);
    if (owners.has(key) && owners.get(key) !== id) reusedName = true;
    owners.set(key, id);
  }
  // A retained employee can inherit another person's printed number even
  // if none of their shifts changed hands.
  for (const { before, after, employee_id } of labels.values()) {
    recordOwner(before, employee_id);
    recordOwner(after, employee_id);
  }
  const report = Array.from(groups, ([id, group]) => {
    const { previous, current, removed, added } = group;
    if (id)
      for (const name of new Set([...previous, ...current]))
        recordOwner(name, id);
    const previousLabel = [...previous].sort().join(" / ");
    const label = id
      ? [...current].sort().join(" / ") || previousLabel || "Employee"
      : removed.length
        ? "Open shifts"
        : "Newly open shifts";
    const told = JSON.stringify([
      final_revision,
      shiftList(removed),
      shiftList(added),
    ]);
    return { id, label, previousLabel, removed, added, told };
  });
  return {
    changed: changes.length - retainedBefore.size - readded,
    labelChanges: [...labels.values()],
    reusedName,
    newlyOpen,
    filled,
    groups: report.sort((x, y) =>
      x.id === null ? -1 : y.id === null ? 1 : x.label.localeCompare(y.label),
    ),
  };
}
function shifts(rows: ShiftChange[], kind: "removed" | "added") {
  return rows.length
    ? rows.map((row) => (
        <div key={row.assignment_id} className={`change-pill is-${kind}`}>
          <span className="change-pill-sign" aria-hidden="true">
            {kind === "removed" ? "−" : "+"}
          </span>
          <span>
            {displayShiftInterval(row)} · <strong>{row.position}</strong>
            {row.change === "added"
              ? " · added shift"
              : row.change === "removed"
                ? " · shift removed"
                : ""}
          </span>
        </div>
      ))
    : "—";
}

export function RosterChanges({
  source,
  schedule,
  detail,
  onRecorded,
  onClose,
}: {
  source: "published" | "final";
  schedule: Schedule;
  detail: string | undefined;
  onRecorded?: () => void;
  onClose: () => void;
}) {
  const today = useLocalToday();
  const [busy, setBusy] = useState(false);
  const notifiedKey = `shifthappens.notified.${source}.${schedule.id}`;
  const [notified, setNotified] = useState(() => readNotified(notifiedKey));
  const dateEdit = useDraftSwitch();
  useWindowDraft(dateEdit.dirty, "publication date");
  const close = () => dateEdit.change(onClose);
  const published = source === "published";
  const result = useCommandQuery(
    JSON.stringify([source, schedule.id, schedule.revision]),
    () =>
      desktopInvoke<RosterReport>(
        published ? "get_published_changes" : "get_reopened_roster",
        { request: { id: schedule.id, expected_revision: schedule.revision } },
      ),
  );
  const data = result.currentData;
  // Keep the date form, and its focus, mounted while it reloads after a save.
  const recorded = result.stale ? null : result.data;
  const revision = data?.final_revision;
  const report = useMemo(
    () => (data && revision ? summarize(data) : null),
    [data, revision],
  );
  const ready = !!report;
  const staffGroups = report?.groups.filter((g) => g.id !== null) ?? [];
  const notifiedCount = staffGroups.filter(
    (g) => g.id !== null && notified.get(g.id) === g.told,
  ).length;

  // A mark holds only while the person's changes are the ones they were told
  // about. Keep the preference write out of the state updater, which must
  // stay pure.
  function toggleNotified(id: string, told: string) {
    const next = new Map(notified);
    if (next.get(id) === told) next.delete(id);
    else next.set(id, told);
    writePreference(notifiedKey, JSON.stringify([...next]));
    setNotified(next);
  }

  function staffMessage(group: {
    label: string;
    removed: ShiftChange[];
    added: ShiftChange[];
  }) {
    return [
      `Hi ${group.label} — schedule update for ${schedule.name}:`,
      ...group.removed.map(
        (r) => `  Removed: ${displayShiftInterval(r)} (${r.position})`,
      ),
      ...group.added.map(
        (a) => `  Added: ${displayShiftInterval(a)} (${a.position})`,
      ),
      "Please reply to confirm you received this update.",
    ].join("\n");
  }

  const baseline = published ? "publication" : "last final";
  const canRecord =
    published && schedule.status === "final" && !schedule.archived_at;
  const compactRecordOnly =
    Boolean(onRecorded) && !revision && !result.loading && !result.error;
  useAnnouncement(result.loading ? "Comparing assignments…" : null);
  return (
    <ModalDialog
      portal
      className={
        compactRecordOnly ? "dialog record-pub-dialog" : "print-dialog"
      }
      aria-labelledby="change-title"
      busy={busy}
      onClose={close}
    >
      {dateEdit.pending && (
        <DirtySwitchDialog
          subject="the publication date"
          onCancel={dateEdit.cancel}
          onDiscard={dateEdit.discard}
        />
      )}
      <div className="print-dialog-bar">
        <h2 id="change-title">
          {onRecorded ? "Record publication" : "Changes since " + baseline}
        </h2>
        <div className="cluster">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={close}
          >
            Close
          </button>
          {(!onRecorded || !!revision) && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!ready || busy}
              onClick={() => window.print()}
            >
              Print changes…
            </button>
          )}
        </div>
      </div>
      <div className="print-dialog-body">
        {canRecord && recorded && (
          <section className="publication-controls">
            <p>
              {recorded.current_date
                ? "Staff received this final on the recorded date."
                : "Record the date staff received this final."}
              {recorded.published_on &&
                !recorded.current_date &&
                " Print any changes first. Recording publication replaces the previous comparison."}
            </p>
            <Publication
              plan={schedule}
              detail={detail}
              today={today}
              initial={recorded.current_date}
              onSaved={onRecorded ?? result.reload}
              onBusy={setBusy}
              onDirty={dateEdit.setDirty}
            />
          </section>
        )}
        {result.loading ? (
          <p className="status-line">Comparing assignments…</p>
        ) : result.error ? (
          <LoadError message={result.error} onRetry={result.reload} />
        ) : !report ? (
          // A settled read without a recorded revision has nothing to compare.
          onRecorded ? null : (
            <p className="notice notice-info">
              {published
                ? "No staff publication was recorded for this schedule. A publication can be recorded on an active final."
                : "No earlier final roster was captured. Reopening a final schedule saves its assignments for comparison."}
            </p>
          )
        ) : (
          <>
            {report.changed > 0 && (
              <div className="kpi-strip change-kpi-strip export-controls">
                <div className="kpi-tile">
                  <span className="kpi-label">Staff affected</span>
                  <span className="kpi-value">{staffGroups.length}</span>
                </div>
                <div className="kpi-tile">
                  <span className="kpi-label">Changed slots</span>
                  <span className="kpi-value">{report.changed}</span>
                </div>
                <div
                  className={`kpi-tile${report.newlyOpen > 0 ? " is-warn" : ""}`}
                >
                  <span className="kpi-label">Newly open</span>
                  <span className="kpi-value">{report.newlyOpen}</span>
                </div>
                <div className={`kpi-tile${report.filled > 0 ? " is-ok" : ""}`}>
                  <span className="kpi-label">Open slots filled</span>
                  <span className="kpi-value">{report.filled}</span>
                </div>
                {staffGroups.length > 0 && (
                  <div
                    className={`kpi-tile${notifiedCount === staffGroups.length ? " is-ok" : ""}`}
                  >
                    <span className="kpi-label">Staff notified</span>
                    <span className="kpi-value">
                      {notifiedCount}/{staffGroups.length}
                    </span>
                  </div>
                )}
              </div>
            )}
            <article className="schedule-print-preview">
              <header className="schedule-print-header">
                <h2>
                  {schedule.name} · Changes since {baseline}
                </h2>
                <p>
                  {displayLocalDate(schedule.start_date)} –{" "}
                  {displayLocalDate(schedule.end_date)} ·{" "}
                  {published && data?.published_on && (
                    <>Published {displayLocalDate(data.published_on)} · </>
                  )}
                  {report.changed} changed{" "}
                  {report.changed === 1 ? "slot" : "slots"}
                </p>
                {report.reusedName && (
                  <p>
                    Different people share a name across these rosters. Confirm
                    each change with the staff involved before sharing.
                  </p>
                )}
                {(report.newlyOpen > 0 || report.filled > 0) && (
                  <p>
                    {report.newlyOpen} newly open · {report.filled} previously
                    open {report.filled === 1 ? "shift" : "shifts"} filled
                  </p>
                )}
              </header>
              {!!report.labelChanges.length && (
                <section>
                  <h3>Printed names on shifts kept by the same person</h3>
                  {report.labelChanges.map(({ before, after, employee_id }) => (
                    <p key={JSON.stringify([employee_id, before, after])}>
                      {before} → {after}
                    </p>
                  ))}
                </section>
              )}
              {report.changed === 0 ? (
                <p>
                  Assignments match the{" "}
                  {published ? "published roster" : "earlier final roster"}.
                </p>
              ) : (
                <div
                  className="print-table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label="Changes by staff member"
                >
                  <table className="schedule-print-table change-sheet">
                    <thead>
                      <tr>
                        <th scope="col">Staff</th>
                        <th scope="col">Removed since {baseline}</th>
                        <th scope="col">Added to current roster</th>
                        <th scope="col" className="export-controls">
                          Dispatch
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.groups.map((g) => {
                        const key = g.id ?? "open";
                        const isNotified =
                          g.id !== null && notified.get(g.id) === g.told;
                        return (
                          <tr
                            key={key}
                            style={isNotified ? { opacity: 0.72 } : undefined}
                          >
                            <th scope="row">
                              {g.previousLabel &&
                                g.previousLabel !== g.label && (
                                  <>{g.previousLabel} → </>
                                )}
                              {g.label}
                            </th>
                            <td>{shifts(g.removed, "removed")}</td>
                            <td>{shifts(g.added, "added")}</td>
                            <td className="export-controls">
                              {/* Messages and notices go to staff, not to the open shifts row. */}
                              {g.id !== null && (
                                <div
                                  className="cluster"
                                  style={{ gap: 6, flexWrap: "nowrap" }}
                                >
                                  <CopyButton
                                    text={staffMessage(g)}
                                    label="Copy message"
                                    copied="Message copied"
                                  />
                                  <label
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: 4,
                                      fontSize: 12,
                                      // Labels take the theme's text color,
                                      // but this paper is always white.
                                      color: "inherit",
                                      cursor: "pointer",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isNotified}
                                      onChange={() =>
                                        toggleNotified(g.id!, g.told)
                                      }
                                    />
                                    Notified
                                  </label>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          </>
        )}
      </div>
    </ModalDialog>
  );
}
