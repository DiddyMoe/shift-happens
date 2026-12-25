import { notesError } from "../lib/text";
import {
  TimeInput,
  NotesInput,
  ActiveStatusField,
} from "../components/RecordFields";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { ImpactPreview, Recurrence } from "./EntryReview";
import { useImpact, useRecurrence } from "./useEntryReview";
import { useBlocker, useLocation, useNavigate } from "react-router";
import { DirtySwitchDialog } from "../RecordControls";
import {
  useCallback,
  useMemo,
  useId,
  useRef,
  useState,
  useImperativeHandle,
  type RefObject,
} from "react";
import {
  previewSeries,
  entryData,
  availabilityLabels,
  ptoLabels,
  type AvailabilityType,
  type Entry,
  type EntryDraft,
  type Occurrence,
  type PtoStatus,
} from "../lib/availabilityPto";
import { type Employee } from "../lib/employees";
import { isActive } from "../lib/records";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { displayFriendlyDate, displayLocalDate } from "../lib/localDate";
import { useRevealOnMount } from "../lib/reveal";
import { intervalPreview } from "./intervalPreview";
import { useAnnouncement } from "../lib/announce";

const EARLIER_DATE = "Switch to This date to edit an earlier entry.";

const availabilityChipTone: Record<AvailabilityType, string> = {
  available: "is-ok",
  preferred: "is-neutral",
  unavailable: "is-block",
  hard_block: "is-hard-block",
};

const ptoChipTone: Record<PtoStatus, string> = {
  requested: "is-warn",
  approved: "is-block",
  denied: "is-muted",
  canceled: "is-muted",
};

export function EntryForm({
  noun,
  row,
  initial,
  employees,
  busy,
  coworkerCount,
  onSave,
  onCancel,
  closeRequest,
  onArchive,
  onKindChange,
}: {
  noun: string;
  row: Entry | null;
  initial: EntryDraft;
  employees: readonly Employee[];
  busy: boolean;
  coworkerCount?: number | undefined;
  onSave: (
    data: EntryDraft,
    dates?: readonly string[],
    following?: readonly Occurrence[],
  ) => void;
  onCancel: () => void;
  closeRequest: RefObject<(() => void) | null>;
  onArchive: (dirty: boolean) => void;
  onKindChange?: ((kind: "availability" | "pto") => void) | undefined;
}) {
  const [following, setFollowing] = useState(false);
  const [source, setSource] = useState(initial);
  const [data, setData] = useState(initial);
  const [endEdited, setEndEdited] = useState(false);
  // A saved or reloaded entry replaces the form's values in place.
  if (source !== initial) {
    setSource(initial);
    setFollowing(false);
    setEndEdited(false);
    setData(initial);
  }
  const archived = row !== null && row.archived_at !== null;
  const employee = useMemo(
    () => employees.find((e) => e.id === data.employee_id),
    [employees, data.employee_id],
  );
  const unavailable = employee && !isActive(employee);
  const missingEmployee = !!data.employee_id && !employee;
  const invalidEmployee =
    missingEmployee || (!!unavailable && data.active_status === "active");
  const unchangedWindow =
    row &&
    row.employee_id === data.employee_id &&
    row.start_date === data.start_date &&
    row.end_date === data.end_date &&
    row.is_full_day === data.is_full_day &&
    row.start_time === data.start_time &&
    row.end_time === data.end_time;
  const impact = useImpact(
    data,
    !archived && !invalidEmployee,
    unchangedWindow ? coworkerCount : undefined,
    row?.id ?? null,
  );
  const series = useRecurrence(data, !row);
  const today = useLocalToday();
  const recurring =
    row && "entry_type" in row && row.series_id && !archived ? row : null;
  const canExtend =
    recurring &&
    recurring.start_date >= today &&
    data.employee_id === recurring.employee_id &&
    data.start_date === recurring.start_date &&
    data.end_date === recurring.end_date;
  const review = useCommandQuery(
    following && canExtend ? recurring.id + ":" + recurring.revision : null,
    () => previewSeries(recurring!),
  );
  const occurrences = review.currentData;
  const checkingDates = review.loading ? "Checking dates…" : "";
  useAnnouncement(checkingDates);
  useAnnouncement(recurring && following ? review.error : "", "assertive");
  useAnnouncement(recurring && following && !canExtend ? EARLIER_DATE : "");
  const employeeNotice =
    !invalidEmployee || archived
      ? ""
      : missingEmployee
        ? "This employee is no longer listed. Choose another employee."
        : `${employee?.display_name} is inactive or archived. Set Entry status to Inactive or choose an active employee.`;
  useAnnouncement(employeeNotice, "assertive");
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [closing, setClosing] = useState(false);
  // Review & approve opens a requested entry with approval preselected.
  const dirty =
    series.active ||
    JSON.stringify(data) !== JSON.stringify(row ? entryData(row) : initial);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  const openShift = useCallback(
    (to: string) => {
      if (!busy) void navigate(to);
    },
    [busy, navigate],
  );
  function leave() {
    if (busy) return;
    if (dirty) setClosing(true);
    else onCancel();
  }
  useImperativeHandle(closeRequest, () => () => leave());
  const disabled =
    busy ||
    archived ||
    invalidEmployee ||
    impact.waiting ||
    (following && (!occurrences?.length || !dirty)) ||
    series.selected?.length === 0 ||
    !!notesError(data.notes);
  const employeeOptions = useMemo(
    () =>
      employees.map((e) => (
        <option key={e.id} value={e.id}>
          {e.display_name}
          {e.archived_at
            ? ", archived"
            : e.active_status === "inactive"
              ? ", inactive"
              : ""}
        </option>
      )),
    [employees],
  );
  useWindowDraft(
    dirty,
    noun +
      " for " +
      (employee?.display_name ?? "this employee") +
      (data.start_date ? " on " + displayLocalDate(data.start_date) : ""),
  );
  const lengthHelpId = useId();
  const root = useRef<HTMLFormElement>(null);
  useRevealOnMount(root);
  return (
    <>
      {(closing || blocker.state === "blocked") && (
        <DirtySwitchDialog
          subject={noun + " entry"}
          busy={busy}
          onCancel={() => {
            setClosing(false);
            blocker.reset?.();
          }}
          onDiscard={() => {
            // A link to this same page closes the editor when the address
            // changes. Closing it first would return focus to a cell or row
            // that the link then replaces.
            if (blocker.location?.pathname !== pathname) onCancel();
            blocker.proceed?.();
          }}
        />
      )}
      <form
        ref={root}
        className="avail-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled)
            onSave(data, series.selected, occurrences ?? undefined);
        }}
      >
        {recurring && (
          <fieldset className="form-section" disabled={busy}>
            <legend>Repeating availability</legend>
            <div
              className="segmented"
              role="group"
              aria-label="Apply changes to"
            >
              <button
                type="button"
                aria-pressed={!following}
                onClick={() => setFollowing(false)}
              >
                This date
              </button>
              <button
                type="button"
                aria-pressed={following}
                disabled={!canExtend}
                onClick={() => setFollowing(true)}
              >
                This and following dates
              </button>
            </div>
            {following ? (
              <>
                <p className="field-help">
                  Changes to hours, type, status and notes apply to the dates
                  below. Earlier dates and individual exceptions stay unchanged.
                </p>
                {checkingDates && <p>{checkingDates}</p>}
                {review.error && (
                  <p>
                    {review.error}{" "}
                    <button
                      type="button"
                      className="btn-link"
                      onClick={(event) => {
                        focusNearestHeading(event);
                        review.reload();
                      }}
                    >
                      Retry
                    </button>
                  </p>
                )}
                {!canExtend && <p>{EARLIER_DATE}</p>}
                {occurrences && (
                  <div className="recurrence-dates" aria-label="Affected dates">
                    {occurrences.map((o) => (
                      <span className="tag" key={o.id}>
                        {displayFriendlyDate(o.start_date)}
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="field-help">
                {recurring.start_date < today
                  ? "Past dates can only be edited individually."
                  : !canExtend
                    ? "Restore the original employee and date to edit following dates."
                    : "Saving a change to this date separates it from later series edits."}
              </p>
            )}
          </fieldset>
        )}
        {employeeNotice && (
          <p className="notice notice-warn">{employeeNotice}</p>
        )}
        <fieldset className="form-section" disabled={busy || archived}>
          <legend>Details</legend>
          <div className="entry-details-stack">
            {row === null && (
              <div className="entry-choice-group">
                <span className="entry-choice-label">Entry kind</span>
                <div className="segmented" role="group" aria-label="Entry kind">
                  <button
                    type="button"
                    aria-pressed={"status" in data}
                    onClick={() => {
                      if ("entry_type" in data) {
                        const { entry_type, ...shared } = data;
                        void entry_type;
                        setData({ ...shared, status: "requested" });
                        onKindChange?.("pto");
                      }
                    }}
                  >
                    Time off (PTO)
                  </button>
                  <button
                    type="button"
                    aria-pressed={"entry_type" in data}
                    onClick={() => {
                      if ("status" in data) {
                        const { status, ...shared } = data;
                        void status;
                        setData({ ...shared, entry_type: "unavailable" });
                        onKindChange?.("availability");
                      }
                    }}
                  >
                    Availability
                  </button>
                </div>
              </div>
            )}
            <label>
              Employee
              <select
                required
                disabled={following}
                value={data.employee_id}
                onChange={(e) =>
                  setData((d) => ({ ...d, employee_id: e.target.value }))
                }
              >
                <option value="">Choose an employee</option>
                {employeeOptions}
              </select>
            </label>
            {"entry_type" in data ? (
              <div className="entry-choice-group">
                <span className="entry-choice-label">Type</span>
                <div
                  className="entry-pill-strip"
                  role="group"
                  aria-label="Availability type"
                >
                  {(
                    Object.entries(availabilityLabels) as [
                      AvailabilityType,
                      string,
                    ][]
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={`entry-pill ${availabilityChipTone[value]}`}
                      aria-pressed={data.entry_type === value}
                      onClick={() =>
                        setData((d) =>
                          "entry_type" in d ? { ...d, entry_type: value } : d,
                        )
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="entry-choice-group">
                <span className="entry-choice-label">Approval</span>
                <div
                  className="entry-pill-strip"
                  role="group"
                  aria-label="Approval"
                >
                  {(Object.entries(ptoLabels) as [PtoStatus, string][]).map(
                    ([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={`entry-pill ${ptoChipTone[value]}`}
                        aria-pressed={data.status === value}
                        onClick={() =>
                          setData((d) =>
                            "status" in d ? { ...d, status: value } : d,
                          )
                        }
                      >
                        {label}
                      </button>
                    ),
                  )}
                </div>
              </div>
            )}
            {(row !== null || invalidEmployee) && (
              <ActiveStatusField
                label="Entry status"
                value={data.active_status}
                onChange={(status) =>
                  setData((d) => ({ ...d, active_status: status }))
                }
              />
            )}
          </div>
        </fieldset>
        <fieldset className="form-section" disabled={busy || archived}>
          <legend>Dates and times</legend>
          <div className="fields-2">
            <label>
              First date
              <input
                required
                disabled={following}
                type="date"
                min="0001-01-01"
                max="9999-12-31"
                value={data.start_date}
                onChange={(e) => {
                  const start = e.target.value;
                  // Only move a new single-day default. Preserve a dragged
                  // range, a saved entry or a last date chosen by the user.
                  setData((d) => ({
                    ...d,
                    start_date: start,
                    end_date:
                      !row && !endEdited && d.start_date === d.end_date
                        ? start
                        : d.end_date,
                  }));
                }}
              />
            </label>
            <label>
              Last date
              <input
                required
                disabled={following}
                type="date"
                min={data.start_date || "0001-01-01"}
                max="9999-12-31"
                value={data.end_date}
                onChange={(e) => {
                  const end = e.target.value;
                  setEndEdited(true);
                  setData((d) => ({ ...d, end_date: end }));
                }}
              />
            </label>
          </div>
          <div className="entry-hours-row">
            <span className="entry-choice-label">Hours</span>
            <div
              className="segmented"
              role="group"
              aria-label="Hours"
              aria-describedby={!data.is_full_day ? lengthHelpId : undefined}
            >
              <button
                type="button"
                aria-pressed={data.is_full_day}
                onClick={() =>
                  setData((d) => ({
                    ...d,
                    is_full_day: true,
                    start_time: null,
                    end_time: null,
                  }))
                }
              >
                All day
              </button>
              <button
                type="button"
                aria-pressed={!data.is_full_day}
                onClick={() =>
                  setData((d) => ({
                    ...d,
                    is_full_day: false,
                  }))
                }
              >
                Specific hours
              </button>
            </div>
          </div>
          {!data.is_full_day && (
            <>
              <div className="fields-2 entry-time-pair">
                <label>
                  Start time
                  <TimeInput
                    value={data.start_time}
                    onChange={(time) =>
                      setData((d) => ({ ...d, start_time: time }))
                    }
                  />
                </label>
                <label>
                  End time
                  <TimeInput
                    value={data.end_time}
                    start={data.start_time}
                    onChange={(time) =>
                      setData((d) => ({ ...d, end_time: time }))
                    }
                  />
                </label>
              </div>
              <p id={lengthHelpId} className="field-help">
                A partial day repeats the same hours on each included date. An
                end time before the start time ends the next day.
              </p>
            </>
          )}
          {"entry_type" in data && (
            <>
              <p className="field-help">
                {data.entry_type === "preferred"
                  ? "Preferred hours guide assignment choices without blocking other times."
                  : data.entry_type === "available"
                    ? "Available hours count toward explicit availability."
                    : data.entry_type === "hard_block"
                      ? "Hard block strictly prevents scheduling on overlapping shifts, even for manual warnings."
                      : "Unavailable prevents automatic scheduling on overlapping shifts."}
              </p>
              {!row && <Recurrence series={series} data={data} />}
            </>
          )}
          {!series.active && (
            <p className="panel-quiet avail-preview" role="status">
              {intervalPreview(data)}
            </p>
          )}
          {row &&
            "status" in row &&
            row.status === "requested" &&
            "status" in data &&
            data.status === "approved" && (
              <p className="field-help">
                This request stays pending until you save the approval.
              </p>
            )}
          <ImpactPreview
            impact={impact}
            data={data}
            editedId={row?.id}
            employees={employees}
            onLeave={openShift}
          />
        </fieldset>
        <fieldset className="form-section" disabled={busy || archived}>
          <legend>Notes</legend>
          <NotesInput
            value={data.notes}
            onChange={(text) => setData((d) => ({ ...d, notes: text || null }))}
          />
        </fieldset>
        <div className="form-actions avail-sticky-footer">
          {!archived && (
            <button
              type="submit"
              className="btn btn-primary"
              disabled={disabled}
            >
              {busy
                ? "Saving…"
                : impact.checking
                  ? "Checking impact…"
                  : following
                    ? `Save ${occurrences?.length ?? 0} ${occurrences?.length === 1 ? "date" : "dates"}`
                    : series.active
                      ? `Save ${series.selected?.length} ${series.selected?.length === 1 ? "date" : "dates"}`
                      : "status" in data &&
                          data.status === "approved" &&
                          data.active_status === "active"
                        ? "Save approved time off"
                        : `Save ${"entry_type" in data ? "availability" : "time off"} entry`}
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet"
            disabled={busy}
            onClick={() => leave()}
          >
            {archived ? "Close" : "Cancel"}
          </button>
          {row && !archived && !following && (
            <>
              <span className="spacer" />
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => onArchive(dirty)}
              >
                Archive entry
              </button>
            </>
          )}
        </div>
      </form>
    </>
  );
}
