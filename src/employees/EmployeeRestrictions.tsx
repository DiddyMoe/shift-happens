import { isActive, type RecordFilter } from "../lib/records";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import { useId, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { EmployeeRestrictionSection } from "../components/RestrictionsPanel";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import {
  archiveRestriction,
  createRestriction,
  listRestrictions,
  restrictionData,
  updateRestriction,
  type Employee,
  type EmployeeRestriction,
  type RestrictionData,
} from "../lib/employees";
import {
  templateRestrictions,
  positionRestrictions,
} from "../components/restrictionTargets";
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { formatHours } from "../lib/duration";
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import type { TimeOfDay } from "../lib/employees";
import { endsNextDay, restrictionDescription } from "./format";
import { RestrictionForm } from "./RestrictionForm";

const MATRIX_BANDS: readonly {
  id: TimeOfDay;
  label: string;
  start: string;
  end: string;
}[] = [
  { id: "day", label: "Day (07–15)", start: "0700", end: "1500" },
  { id: "evening", label: "Eve (15–23)", start: "1500", end: "2300" },
  { id: "night", label: "Night (23–07)", start: "2300", end: "0700" },
];
/** Times are HHMM, the only form the backend accepts and stores. */
const WHOLE_DAY = { start: "0000", end: "2359" } as const;

const SHORT_DAY: Record<Weekday, string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

function findCellRestriction(
  list: readonly EmployeeRestriction[],
  weekday: Weekday,
  band: (typeof MATRIX_BANDS)[number],
): { record: EmployeeRestriction; viaBand: boolean } | null {
  const activeList = list.filter(
    (r) => r.archived_at === null && r.active_status === "active",
  );
  const wholeBand = activeList.find(
    (r) =>
      r.restriction_kind === "time_of_day_block" && r.time_of_day === band.id,
  );
  if (wholeBand) return { record: wholeBand, viaBand: true };
  const exactCell = activeList.find(
    (r) =>
      r.restriction_kind === "recurring_day_time_block" &&
      r.weekday === weekday &&
      r.start_time === band.start &&
      r.end_time === band.end,
  );
  if (exactCell) return { record: exactCell, viaBand: false };
  const wholeDay = activeList.find(
    (r) =>
      r.restriction_kind === "recurring_day_time_block" &&
      r.weekday === weekday &&
      r.start_time === WHOLE_DAY.start &&
      r.end_time === WHOLE_DAY.end,
  );
  if (wholeDay) return { record: wholeDay, viaBand: true };
  return null;
}

const newRestriction: RestrictionData = {
  restriction_kind: "time_of_day_block",
  time_of_day: "day",
  weekday: null,
  start_time: null,
  end_time: null,
  active_status: "active",
  notes: null,
};

/** The restriction in words, with the clock range in the display face. */
function RestrictionSummary({
  restriction: r,
}: {
  restriction: RestrictionData;
}) {
  if (r.restriction_kind === "time_of_day_block")
    return <>{restrictionDescription(r)}</>;
  return (
    <>
      {r.weekday ? weekdayLabels[r.weekday] : ""}{" "}
      <span className="display">
        {r.start_time}–{r.end_time}
      </span>
      {endsNextDay(r) ? " (ends next day)" : ""}
    </>
  );
}

type SubTab = "times" | "templates" | "positions";
const SUB_TABS: readonly SubTab[] = ["times", "templates", "positions"];

/**
 * Unified Restrictions Hub for a single employee: manages Times & shift types,
 * Shift template blocks, and Position blocks in one place with live counts.
 */
export function EmployeeRestrictions({
  employee,
  edits,
}: {
  employee: Employee;
  edits: DraftSwitch;
}) {
  const [subTab, setSubTab] = useState<SubTab>("times");
  const [filter, setFilter] = useState<RecordFilter>("current");

  // Load counts across all 3 restriction kinds for live sub-tab badges.
  const filteredTimes = useCommandQuery(
    filter === "current"
      ? null
      : `${employee.id}:${employee.revision}:${filter}`,
    () => listRestrictions(employee.id, filter),
  );
  const timeCounts = useCommandQuery(
    `time-cnt:${employee.id}:${employee.revision}`,
    () => listRestrictions(employee.id, "current"),
  );
  const rows = filter === "current" ? timeCounts : filteredTimes;
  const tplCounts = useCommandQuery(
    `tpl-cnt:${employee.id}:${employee.revision}`,
    () => templateRestrictions.list(employee.id, "current"),
  );
  const posCounts = useCommandQuery(
    `pos-cnt:${employee.id}:${employee.revision}`,
    () => positionRestrictions.list(employee.id, "current"),
  );

  const [draft, setDraft] = useState<{
    restriction: EmployeeRestriction | null;
    data: RestrictionData;
  } | null>(null);
  const [archive, setArchive] = useState<EmployeeRestriction | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const titleId = useId();
  const tabsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = (onlyIfLost = false) =>
    focusAfterRender(() => heading.current, onlyIfLost);
  function switchTab(next: SubTab) {
    if (subTab !== next && !busy)
      edits.change(() => {
        setDraft(null);
        setSubTab(next);
      });
  }
  const onSubTabKey = useTablistKeys(SUB_TABS, subTab, switchTab);

  const archived = employee.archived_at !== null;
  const [seenArchived, setSeenArchived] = useState(archived);
  if (seenArchived !== archived) {
    setSeenArchived(archived);
    setDraft(null);
    setArchive(null);
    setFeedback(null);
  }

  function edit(restriction: EmployeeRestriction | null) {
    edits.change(() => {
      setFeedback(null);
      setDraft({
        restriction,
        data: restriction ? restrictionData(restriction) : newRestriction,
      });
    });
  }
  function refreshTimes() {
    timeCounts.reload();
    if (filter !== "current") filteredTimes.reload();
  }
  useOtherScreenChanges(() => {
    refreshTimes();
    tplCounts.reload();
    posCounts.reload();
  });
  function save(data: RestrictionData) {
    const restriction = draft?.restriction ?? null;
    void run(
      () =>
        restriction
          ? updateRestriction(restriction, data)
          : createRestriction(employee.id, data),
      {
        success: "Restriction saved.",
        onSuccess: () => {
          setDraft(null);
          refreshTimes();
          focusHeading(true);
        },
      },
    );
  }
  function saveMany(items: readonly RestrictionData[]) {
    void run(
      async () => {
        let last = await createRestriction(employee.id, items[0]!);
        if (last.status !== "success") return last;
        for (const item of items.slice(1)) {
          last = await createRestriction(employee.id, item);
          if (last.status !== "success") return last;
        }
        return last;
      },
      {
        success: `${items.length} restrictions saved.`,
        onSuccess: () => {
          setDraft(null);
          refreshTimes();
          focusHeading(true);
        },
        // Days saved before the failure stay saved; show them in the list.
        onFailure: refreshTimes,
      },
    );
  }
  function confirmArchive(restriction: EmployeeRestriction) {
    void run(() => archiveRestriction(restriction), {
      success: "Restriction archived.",
      onSuccess: () => {
        setArchive(null);
        setDraft(null);
        refreshTimes();
        focusHeading();
      },
      onFailure: () => setArchive(null),
    });
  }

  const activeTimeRules = timeCounts.data ?? [];

  function toggleMatrixBand(band: (typeof MATRIX_BANDS)[number]) {
    if (busy || archived) return;
    const existing = activeTimeRules.find(
      (r) =>
        r.archived_at === null &&
        r.active_status === "active" &&
        r.restriction_kind === "time_of_day_block" &&
        r.time_of_day === band.id,
    );
    if (existing) {
      void run(() => archiveRestriction(existing), {
        success: `Allowed ${band.label} shifts.`,
        onSuccess: refreshTimes,
      });
    } else {
      void run(
        () =>
          createRestriction(employee.id, {
            restriction_kind: "time_of_day_block",
            time_of_day: band.id,
            weekday: null,
            start_time: null,
            end_time: null,
            active_status: "active",
            notes: null,
          }),
        {
          success: `Blocked all ${band.label} shifts.`,
          onSuccess: refreshTimes,
        },
      );
    }
  }

  function toggleMatrixCell(
    weekday: Weekday,
    band: (typeof MATRIX_BANDS)[number],
  ) {
    if (busy || archived) return;
    const hit = findCellRestriction(activeTimeRules, weekday, band);
    if (hit) {
      if (hit.viaBand) {
        void run(() => archiveRestriction(hit.record), {
          success:
            "Removed whole-band or full-day block so you can refine individual slots.",
          onSuccess: refreshTimes,
        });
        return;
      }
      void run(() => archiveRestriction(hit.record), {
        success: `Opened ${SHORT_DAY[weekday]} ${band.label}.`,
        onSuccess: refreshTimes,
      });
    } else {
      void run(
        () =>
          createRestriction(employee.id, {
            restriction_kind: "recurring_day_time_block",
            time_of_day: null,
            weekday,
            start_time: band.start,
            end_time: band.end,
            active_status: "active",
            notes: null,
          }),
        {
          success: `Blocked ${SHORT_DAY[weekday]} ${band.label}.`,
          onSuccess: refreshTimes,
        },
      );
    }
  }

  function toggleMatrixDay(weekday: Weekday) {
    if (busy || archived) return;
    const existingDay = activeTimeRules.find(
      (r) =>
        r.archived_at === null &&
        r.active_status === "active" &&
        r.restriction_kind === "recurring_day_time_block" &&
        r.weekday === weekday &&
        r.start_time === WHOLE_DAY.start &&
        r.end_time === WHOLE_DAY.end,
    );
    if (existingDay) {
      void run(() => archiveRestriction(existingDay), {
        success: `Opened ${weekdayLabels[weekday]}.`,
        onSuccess: refreshTimes,
      });
    } else {
      void run(
        () =>
          createRestriction(employee.id, {
            restriction_kind: "recurring_day_time_block",
            time_of_day: null,
            weekday,
            start_time: WHOLE_DAY.start,
            end_time: WHOLE_DAY.end,
            active_status: "active",
            notes: null,
          }),
        {
          success: `Blocked all shifts on ${weekdayLabels[weekday]}.`,
          onSuccess: refreshTimes,
        },
      );
    }
  }

  // Schedulable capacity calculation for the live matrix meter.
  const openDayCount = mondayFirst.filter((day) =>
    MATRIX_BANDS.some(
      (band) => !findCellRestriction(activeTimeRules, day, band),
    ),
  ).length;
  const blockedSlotCount = mondayFirst.reduce(
    (sum, day) =>
      sum +
      MATRIX_BANDS.filter((band) =>
        Boolean(findCellRestriction(activeTimeRules, day, band)),
      ).length,
    0,
  );
  const targetWeeklyMinutes =
    employee.minimum_period !== "none" &&
    employee.minimum_paid_minutes !== null &&
    employee.minimum_paid_minutes > 0
      ? employee.minimum_paid_minutes /
        (employee.minimum_period === "two_week" ? 2 : 1)
      : 0;
  const estimatedCapacityMinutes = openDayCount * 12 * 60;
  const capacityPct = Math.min(
    100,
    Math.round(((21 - blockedSlotCount) / 21) * 100),
  );
  const capacityTight =
    targetWeeklyMinutes > 0 && estimatedCapacityMinutes < targetWeeklyMinutes;

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="visually-hidden">
        Restrictions for {employee.display_name}
      </h2>
      <div
        className="pill-row emp-restriction-tabs"
        role="tablist"
        aria-label="Restriction categories"
        onKeyDown={onSubTabKey}
      >
        <button
          type="button"
          className="pill"
          {...tabProps(subTab === "times", `${tabsId}-times`)}
          onClick={() => switchTab("times")}
        >
          Times &amp; shift types
          {timeCounts.data && !timeCounts.error
            ? ` (${timeCounts.data.length})`
            : ""}
        </button>
        <button
          type="button"
          className="pill"
          {...tabProps(subTab === "templates", `${tabsId}-templates`)}
          onClick={() => switchTab("templates")}
        >
          Shift templates
          {tplCounts.data && !tplCounts.error
            ? ` (${tplCounts.data.length})`
            : ""}
        </button>
        <button
          type="button"
          className="pill"
          {...tabProps(subTab === "positions", `${tabsId}-positions`)}
          onClick={() => switchTab("positions")}
        >
          Positions
          {posCounts.data && !posCounts.error
            ? ` (${posCounts.data.length})`
            : ""}
        </button>
      </div>

      <div className="tab-panel" {...panelProps(`${tabsId}-${subTab}`)}>
        {subTab === "times" && (
          <>
            {!isActive(employee) && (
              <div className="notice notice-warn">
                <p>
                  This employee is inactive or archived. Time restrictions stay
                  saved but do not affect scheduling until the employee is
                  active.
                </p>
              </div>
            )}
            <div className="toolbar">
              <RecordFilterSelect
                label="Status"
                value={filter}
                disabled={busy}
                onChange={setFilter}
              />
              <div className="toolbar-end">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || archived || draft?.restriction === null}
                  onClick={() => edit(null)}
                >
                  Add time restriction
                </button>
              </div>
            </div>
            <RecordFeedback
              feedback={feedback}
              busy={busy}
              onReload={() => {
                setDraft(null);
                setFeedback(null);
                refreshTimes();
              }}
              reloadLabel="Reload restrictions and discard edits"
            />
            {timeCounts.data && !timeCounts.error && (
              <div className="restr-matrix-card">
                <div
                  className="cluster"
                  style={{
                    justifyContent: "space-between",
                  }}
                >
                  <div>
                    <strong style={{ fontSize: 13 }}>
                      Weekly restriction matrix
                    </strong>
                    <span className="fine-print" style={{ marginLeft: 8 }}>
                      Click any cell, day header, or shift row to block or allow
                    </span>
                  </div>
                  <span
                    className={`tag ${capacityTight ? "tag-danger" : blockedSlotCount > 0 ? "tag-warn" : "tag-ok"}`}
                  >
                    {openDayCount}/7 days open · {21 - blockedSlotCount}/21
                    slots
                  </span>
                </div>
                <div
                  className="restr-capacity-track"
                  role="meter"
                  aria-label="Open weekly shift slots"
                  aria-valuenow={21 - blockedSlotCount}
                  aria-valuemin={0}
                  aria-valuemax={21}
                  aria-valuetext={`${21 - blockedSlotCount} of 21 open`}
                >
                  <div
                    className={`restr-capacity-fill${capacityTight ? " is-tight" : ""}`}
                    style={{ width: `${capacityPct}%` }}
                  />
                </div>
                <div
                  className="restr-matrix-grid"
                  role="group"
                  aria-label="Weekly shift restrictions"
                >
                  <div className="restr-matrix-head" aria-hidden="true" />
                  {mondayFirst.map((day) => (
                    <button
                      key={day}
                      type="button"
                      className="restr-matrix-head"
                      disabled={busy || archived}
                      title={`Toggle full-day block for ${weekdayLabels[day]}`}
                      onClick={() => toggleMatrixDay(day)}
                    >
                      {SHORT_DAY[day]}
                    </button>
                  ))}
                  {MATRIX_BANDS.map((band) => (
                    <div key={band.id} style={{ display: "contents" }}>
                      <button
                        type="button"
                        className="restr-matrix-head"
                        disabled={busy || archived}
                        title={`Toggle all ${band.label} shifts`}
                        onClick={() => toggleMatrixBand(band)}
                      >
                        {band.label}
                      </button>
                      {mondayFirst.map((day) => {
                        const hit = findCellRestriction(
                          activeTimeRules,
                          day,
                          band,
                        );
                        const blocked = Boolean(hit);
                        return (
                          <button
                            key={`${day}-${band.id}`}
                            type="button"
                            className={`restr-matrix-cell${blocked ? " is-blocked" : ""}`}
                            disabled={busy || archived}
                            title={`${weekdayLabels[day]} ${band.label}: ${blocked ? "Blocked (click to allow)" : "Allowed (click to block)"}`}
                            onClick={() => toggleMatrixCell(day, band)}
                          >
                            <span className="visually-hidden">
                              {weekdayLabels[day]} {band.label}:{" "}
                            </span>
                            {blocked ? "Blocked" : "Open"}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
                {capacityTight && (
                  <p
                    className="notice notice-warn"
                    style={{ marginTop: 4, marginBottom: 0 }}
                  >
                    <strong>Capacity warning:</strong> Only {openDayCount} open{" "}
                    {openDayCount === 1 ? "day remains" : "days remain"} (~
                    {formatHours(estimatedCapacityMinutes)} max), which may
                    prevent meeting {employee.display_name}’s{" "}
                    {formatHours(targetWeeklyMinutes)} weekly minimum.
                  </p>
                )}
              </div>
            )}
            {rows.error ? (
              <LoadError message={rows.error} onRetry={rows.reload} />
            ) : rows.data === null || rows.stale ? (
              <p role="status" className="status-line">
                Loading restrictions…
              </p>
            ) : rows.data.length === 0 ? (
              <div className="empty">
                <p>No time or shift-type restrictions match this filter.</p>
              </div>
            ) : (
              <ul className="ruled-list" aria-labelledby={titleId}>
                {rows.data.map((r) => (
                  <li key={r.id} className="emp-restriction">
                    <div className="emp-restriction-body">
                      <p className="emp-restriction-title">
                        <span>
                          <RestrictionSummary restriction={r} />
                        </span>
                        <RecordStatusTag record={r} />
                      </p>
                      {r.notes && <p className="prewrap emp-note">{r.notes}</p>}
                    </div>
                    {!archived && r.archived_at === null && (
                      <div className="cluster">
                        <button
                          className="btn btn-sm"
                          type="button"
                          disabled={busy || draft?.restriction?.id === r.id}
                          onClick={() => edit(r)}
                        >
                          Edit
                          <span className="visually-hidden">
                            {" "}
                            {restrictionDescription(r)}
                          </span>
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            edits.change(() => {
                              setDraft(null);
                              setArchive(r);
                            })
                          }
                        >
                          Archive
                          <span className="visually-hidden">
                            {" "}
                            {restrictionDescription(r)}
                          </span>
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {draft && (
              <RestrictionForm
                key={`${draft.restriction?.id ?? "new"}:${draft.restriction?.revision ?? 0}`}
                edits={edits}
                initial={draft.data}
                isNew={draft.restriction === null}
                busy={busy}
                onSave={save}
                onSaveMany={saveMany}
                onCancel={() => {
                  setDraft(null);
                  setFeedback(null);
                  focusHeading();
                }}
              />
            )}
            {archive && (
              <Confirmation
                title="Archive restriction?"
                confirmLabel="Archive"
                busyLabel="Archiving…"
                danger
                busy={busy}
                onConfirm={() => confirmArchive(archive)}
                onCancel={() => setArchive(null)}
              >
                <p>
                  {restrictionDescription(archive)} will stop applying to{" "}
                  {employee.display_name}. Archiving can&rsquo;t be undone. Past
                  schedules keep their copy.
                </p>
              </Confirmation>
            )}
          </>
        )}

        {subTab === "templates" && (
          <EmployeeRestrictionSection
            edits={edits}
            currentRows={tplCounts}
            target={templateRestrictions}
            employee={employee}
          />
        )}

        {subTab === "positions" && (
          <EmployeeRestrictionSection
            edits={edits}
            currentRows={posCounts}
            target={positionRestrictions}
            employee={employee}
          />
        )}
      </div>
    </section>
  );
}
