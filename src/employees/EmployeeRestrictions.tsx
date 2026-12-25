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
import { useAnnouncement } from "../lib/announce";
import { formatHours } from "../lib/duration";
import { listShiftTemplates } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { mondayFirst, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { AppError, CommandResult, Weekday } from "../lib/ipc";
import { endsNextDay, restrictionDescription } from "./format";
import { RestrictionForm } from "./RestrictionForm";
import {
  bandRule,
  dayNames,
  hoursRule,
  matrixCell,
  MATRIX_BANDS,
  sameRule,
  SHORT_DAY,
  WHOLE_DAY,
  type Band,
  type Rule,
} from "./restrictionWeek";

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
 * What one person never works: times and shift types, shifts, and positions,
 * each with its count.
 */
export function EmployeeRestrictions({
  employee,
  edits,
  workweekStart = "sunday",
  hideMatrix = false,
}: {
  employee: Employee;
  edits: DraftSwitch;
  workweekStart?: Weekday;
  hideMatrix?: boolean;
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

  const templates = useCommandQuery("active-templates", () =>
    listShiftTemplates("active"),
  );

  const [draft, setDraft] = useState<{
    restriction: EmployeeRestriction | null;
    data: RestrictionData;
    /** What this form saved before another weekday failed. */
    saved: readonly RestrictionData[];
  } | null>(null);
  const [archive, setArchive] = useState<EmployeeRestriction | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const titleId = useId();
  const tabsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = (onlyIfLost = false) =>
    focusAfterRender(() => heading.current, onlyIfLost);
  /**
   * Saving disables the form, which drops focus from it. The error above has
   * just scrolled into view, so focus returns without scrolling away from it.
   */
  const focusSave = () =>
    focusAfterRender(() => {
      form.current
        ?.querySelector<HTMLElement>('[type="submit"]')
        ?.focus({ preventScroll: true });
      return null;
    }, true);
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
        saved: [],
      });
    });
  }
  const timeRules = timeCounts.data ?? [];
  const activeRules = timeRules.filter(isActive);
  /** Until the rows are read back, a click would act on old ones. */
  const matrixBusy = busy || !timeCounts.currentData;
  function cellFor(weekday: Weekday, band: Band) {
    const cellWith = (rules: readonly EmployeeRestriction[]) =>
      matrixCell(rules, templates.data ?? [], weekday, band);
    const cell = cellWith(activeRules);
    const left =
      cell.own && cellWith(activeRules.filter((r) => r !== cell.own));
    return {
      ...cell,
      /** What still blocks the slot once a click has removed `own`. */
      stillBlocked:
        left && left.state !== "open"
          ? `still ${left.state === "partly" ? "partly " : ""}blocked by ${left.blockedBy}`
          : null,
    };
  }

  function refreshTimes() {
    timeCounts.reload();
    if (filter !== "current") filteredTimes.reload();
  }
  useOtherScreenChanges(() => {
    refreshTimes();
    templates.reload();
    tplCounts.reload();
    posCounts.reload();
  });
  useAnnouncement(
    subTab === "times" && !rows.error && (rows.data === null || rows.stale)
      ? "Loading restrictions…"
      : null,
  );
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
        onFailure: focusSave,
      },
    );
  }
  /** Saves one restriction per weekday. Days that already have it are left out. */
  function saveMany(items: readonly RestrictionData[]) {
    const before = draft?.saved ?? [];
    const saved = items.filter((item) =>
      before.some(
        (r) =>
          sameRule(r, item) &&
          r.active_status === item.active_status &&
          r.notes === item.notes,
      ),
    );
    const existing: RestrictionData[] = [];
    async function saveDays(): Promise<CommandResult<unknown>> {
      let duplicate: AppError | null = null;
      for (const item of items) {
        if (saved.includes(item)) continue;
        const result = await createRestriction(employee.id, item);
        if (result.status === "success") {
          saved.push(item);
        } else if (
          result.status === "validation_error" &&
          result.error.code === "duplicate_restriction"
        ) {
          existing.push(item);
          duplicate = result.error;
        } else if ("error" in result) {
          const done = saved.length > 0 ? `${dayNames(saved)} saved. ` : "";
          const message = `${done}${dayNames([item])} not saved: ${result.error.message}`;
          return { ...result, error: { ...result.error, message } };
        } else {
          return result;
        }
      }
      if (duplicate && saved.length === 0) {
        const message = `${dayNames(existing)} already have this restriction.`;
        return {
          status: "validation_error",
          error: { ...duplicate, message },
        };
      }
      return { status: "success", data: null };
    }
    void run(saveDays, {
      success: () =>
        `${plural(saved.length, "restriction")} saved.` +
        (existing.length > 0
          ? ` ${dayNames(existing)} already had this restriction, so nothing changed there.`
          : ""),
      onSuccess: () => {
        setDraft(null);
        refreshTimes();
        focusHeading(true);
      },
      // Days saved before the failure stay saved. Saving again continues with
      // the days that are left.
      onFailure: () => {
        setDraft((d) => d && { ...d, saved: [...d.saved, ...saved] });
        refreshTimes();
        focusSave();
      },
    });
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

  const setStatus = (
    r: EmployeeRestriction,
    active_status: RestrictionData["active_status"],
  ) => updateRestriction(r, { ...restrictionData(r), active_status });

  /** Removes `existing`, or blocks `rule` when there is none. */
  function toggleRule(
    existing: EmployeeRestriction | undefined,
    rule: Rule,
    removed: string,
    blocked: string,
  ) {
    const inactive = timeRules.find((r) => !isActive(r) && sameRule(r, rule));
    const changed = existing ?? inactive;
    const editing = !!changed && draft?.restriction?.id === changed.id;
    function toggle() {
      const onSuccess = () => {
        if (editing) setDraft(null);
        refreshTimes();
      };
      if (existing?.notes)
        void run(() => setStatus(existing, "inactive"), {
          success: `${removed} The removed restriction is kept as inactive, with its note.`,
          onSuccess,
        });
      else if (existing)
        void run(() => archiveRestriction(existing), {
          success: removed,
          onSuccess,
        });
      else
        void run(
          () =>
            inactive
              ? setStatus(inactive, "active")
              : createRestriction(employee.id, {
                  ...rule,
                  active_status: "active",
                  notes: null,
                }),
          { success: blocked, onSuccess },
        );
    }
    // The form for this restriction closes, so its unsaved edits ask first. A
    // form for another restriction stays open.
    if (editing) edits.change(toggle);
    else toggle();
  }

  function toggleMatrixBand(band: Band) {
    if (matrixBusy || archived) return;
    const rule = bandRule(band);
    toggleRule(
      activeRules.find((r) => sameRule(r, rule)),
      rule,
      `Removed the block on all ${band.label} shifts.`,
      `Blocked all ${band.label} shifts.`,
    );
  }

  function toggleMatrixCell(weekday: Weekday, band: Band) {
    if (matrixBusy || archived) return;
    const { state, own, wide, blockedBy, stillBlocked } = cellFor(
      weekday,
      band,
    );
    const slot = `${SHORT_DAY[weekday]} ${band.label}`;
    if (state === "blocked" && !own) {
      setFeedback({
        message: `${weekdayLabels[weekday]} ${band.label} is blocked by ${blockedBy}. Edit or archive that in the list to allow it.`,
        stale: false,
        failed: true,
      });
      return;
    }
    toggleRule(
      own,
      hoursRule(weekday, band),
      (!wide
        ? `Removed the block on ${slot}.`
        : own?.weekday
          ? `Removed the full-day block on ${weekdayLabels[weekday]}.`
          : `Removed the block on all ${band.label} shifts.`) +
        (stillBlocked ? ` ${slot} is ${stillBlocked}.` : ""),
      `Blocked ${slot}.`,
    );
  }

  function toggleMatrixDay(weekday: Weekday) {
    if (matrixBusy || archived) return;
    const rule = hoursRule(weekday, WHOLE_DAY);
    toggleRule(
      activeRules.find((r) => sameRule(r, rule)),
      rule,
      `Removed the full-day block on ${weekdayLabels[weekday]}.`,
      `Blocked all shifts on ${weekdayLabels[weekday]}.`,
    );
  }

  const startIdx = sundayFirst.indexOf(workweekStart);
  const orderedDays = Array.from(
    { length: 7 },
    (_, i) => sundayFirst[(startIdx + i) % 7]!,
  );

  // Schedulable capacity for the live matrix meter. A partly blocked slot
  // isn't an open slot, but its day still has a shift to give, so a short
  // block doesn't set off the capacity warning.
  const weekStates = mondayFirst.map((day) =>
    MATRIX_BANDS.map((band) => cellFor(day, band).state),
  );
  const openSlotCount = weekStates.flat().filter((s) => s === "open").length;
  const openDayCount = weekStates.filter((day) =>
    day.some((state) => state !== "blocked"),
  ).length;
  const targetWeeklyMinutes =
    employee.minimum_period !== "none" &&
    employee.minimum_paid_minutes !== null &&
    employee.minimum_paid_minutes > 0
      ? employee.minimum_paid_minutes /
        (employee.minimum_period === "two_week" ? 2 : 1)
      : 0;
  const estimatedCapacityMinutes = openDayCount * 12 * 60;
  const matrixReady =
    timeCounts.data && !timeCounts.error && templates.data && !templates.error;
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
          Shifts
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
                  This person is inactive or archived. Blocked times stay saved
                  but do nothing until the person is active again.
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
            {templates.error && (
              <LoadError message={templates.error} onRetry={templates.reload} />
            )}
            {matrixReady && hideMatrix && (
              <div className="person-parts-summary">
                <span className={`tag${capacityTight ? " tag-warn" : ""}`}>
                  {openDayCount}/7 days open · {openSlotCount}/21 parts
                </span>
                <span className="fine-print">
                  Use <strong>Paint blocks</strong> on the usual week grid above
                  for 1-click day or shift blocks, or add exact clock ranges
                  below.
                </span>
                {capacityTight && (
                  <p className="notice notice-warn">
                    Only {openDayCount} open{" "}
                    {openDayCount === 1 ? "day is" : "days are"} left, about{" "}
                    {formatHours(estimatedCapacityMinutes)} a week. That may be
                    too few for {employee.display_name}’s weekly minimum of{" "}
                    {formatHours(targetWeeklyMinutes)}.
                  </p>
                )}
              </div>
            )}
            {matrixReady && !hideMatrix && (
              <div className="person-parts-card">
                <div className="person-parts-top">
                  <div>
                    <strong>Parts of the week</strong>
                    <span className="fine-print">
                      Press a part, a day or a row to block it or open it again.
                    </span>
                  </div>
                  <span className={`tag${capacityTight ? " tag-warn" : ""}`}>
                    {openDayCount}/7 days open · {openSlotCount}/21 parts
                  </span>
                </div>
                <div
                  className="person-parts"
                  role="group"
                  aria-label="Weekly shift restrictions"
                >
                  <div className="person-parts-head" aria-hidden="true" />
                  {orderedDays.map((day) => (
                    <button
                      key={day}
                      type="button"
                      className="person-parts-head"
                      disabled={archived}
                      aria-disabled={matrixBusy}
                      title={`Block or open all of ${weekdayLabels[day]}`}
                      onClick={() => toggleMatrixDay(day)}
                    >
                      {SHORT_DAY[day]}
                    </button>
                  ))}
                  {MATRIX_BANDS.map((band) => (
                    <div key={band.id} style={{ display: "contents" }}>
                      <button
                        type="button"
                        className="person-parts-head"
                        disabled={archived}
                        aria-disabled={matrixBusy}
                        title={`Block or open ${band.label} on every day`}
                        onClick={() => toggleMatrixBand(band)}
                      >
                        {band.name}{" "}
                        <small>
                          {band.start}–{band.end}
                        </small>
                      </button>
                      {orderedDays.map((day) => {
                        const { state, own, wide, blockedBy, stillBlocked } =
                          cellFor(day, band);
                        const ownBlock = !wide
                          ? "this block"
                          : own?.weekday
                            ? "the full-day block"
                            : `the block on all ${band.label} shifts`;
                        return (
                          <button
                            key={`${day}-${band.id}`}
                            type="button"
                            className={`person-parts-cell${state === "blocked" ? " is-blocked hatch-off" : state === "partly" ? " is-partial" : ""}`}
                            disabled={archived}
                            aria-disabled={matrixBusy}
                            title={`${weekdayLabels[day]} ${band.label}: ${
                              state === "blocked"
                                ? !own
                                  ? `Blocked by ${blockedBy}`
                                  : stillBlocked
                                    ? `Blocked (press to remove ${ownBlock}; ${stillBlocked})`
                                    : "Blocked (press to open)"
                                : state === "partly"
                                  ? `Partly blocked by ${blockedBy} (press to ${own ? `remove ${ownBlock}` : "block"})`
                                  : "Open (press to block)"
                            }`}
                            onClick={() => toggleMatrixCell(day, band)}
                          >
                            <span className="visually-hidden">
                              {weekdayLabels[day]} {band.label}:{" "}
                            </span>
                            {state === "blocked"
                              ? "Blocked"
                              : state === "partly"
                                ? "Partly"
                                : "Open"}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
                {capacityTight && (
                  <p className="notice notice-warn">
                    Only {openDayCount} open{" "}
                    {openDayCount === 1 ? "day is" : "days are"} left, about{" "}
                    {formatHours(estimatedCapacityMinutes)} a week. That may be
                    too few for {employee.display_name}’s weekly minimum of{" "}
                    {formatHours(targetWeeklyMinutes)}.
                  </p>
                )}
              </div>
            )}
            {rows.error ? (
              <LoadError message={rows.error} onRetry={rows.reload} />
            ) : rows.data === null || rows.stale ? (
              <p className="status-line">Loading restrictions…</p>
            ) : rows.data.length === 0 ? (
              <div className="empty">
                <p>No times or shift types match this filter.</p>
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
                formRef={form}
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
