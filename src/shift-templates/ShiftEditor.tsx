import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import {
  RecordFeedback,
  RecordNameField,
  SaveStatusPill,
} from "../RecordControls";
import {
  ActiveStatusField,
  DisplayLabelField,
  NotesInput,
  TimeInput,
} from "../components/RecordFields";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import { routeByKey } from "../lib/appManifest";
import type { Feedback } from "../lib/recordFeedback";
import { scrollIntoViewGently } from "../lib/reveal";
import type { ShiftTemplate, ShiftTemplateData } from "../lib/shiftTemplates";
import type { ShiftTimeCalculation } from "../lib/shiftTime";
import { plural } from "../lib/text";
import { BoardColorField } from "./BoardColorField";
import { TimeOfDayChoice } from "./TimeOfDayChoice";
import {
  crossesMidnight,
  shiftSpan,
  shiftTitle,
  timesText,
  type ShiftTimes,
} from "./shiftDraft";
import type { ShiftUse } from "./shiftUsage";
import { breakRule, paidText } from "./usePaidTime";

const NIGHT_MISMATCH =
  "Time of day is Night, but “Count as a night shift” is off.";

const weeklyNeeds = (
  <Link to={routeByKey.positions_coverage.path}>Weekly needs</Link>
);

/** What the selected shift is used for, and what saving would change. */
function ShiftSays({
  row,
  data,
  drawn,
  usable,
  dirty,
  blocked,
  use,
}: {
  row: ShiftTemplate;
  data: ShiftTemplateData;
  drawn: ShiftTimes;
  usable: boolean;
  dirty: boolean;
  blocked: boolean;
  use: ShiftUse | null | undefined;
}) {
  const title = shiftTitle(row);
  if (row.archived_at !== null)
    return (
      <p>
        <b>{title}</b> is archived. It can&rsquo;t be changed or used again.
      </p>
    );
  const moved = usable && timesText(drawn) !== timesText(row);
  const week = (count: number) => `${plural(count, "shift")} a week`;
  if (moved) {
    if (blocked) {
      const overnight = crossesMidnight(drawn);
      return (
        <>
          <p>
            <b className="shift-warn">
              {title} would now end{" "}
              {overnight ? "the next day" : "the same day"}.
            </b>{" "}
            {weeklyNeeds} expects it to end{" "}
            {overnight ? "the same day" : "the next day"}, so this can&rsquo;t
            be saved.
          </p>
          <small>
            Add a shift with these times instead, then choose it in Weekly
            needs.
          </small>
        </>
      );
    }
    return (
      <>
        <p>
          <b>
            {title} changes from {timesText(row)} to {timesText(drawn)}.
          </b>{" "}
          {use && use.perWeek > 0 && `${week(use.perWeek)} use it.`}
          {use === null && "Nothing uses it yet."}
        </p>
        <small>
          Schedules already made keep the old times. New drafts use the new
          ones.
          {data.name !== row.name && ` The name becomes “${data.name.trim()}”.`}
        </small>
      </>
    );
  }
  if (!usable)
    return (
      <p>
        <b>Type a start and an end</b>, like 0900 and 1730. They can&rsquo;t be
        the same.
      </p>
    );
  if (dirty)
    return (
      <p>
        <b>{title}</b> has changes that aren&rsquo;t saved yet.
      </p>
    );
  if (row.active_status === "inactive")
    return (
      <p>
        <b>{title}</b> is inactive, so it isn&rsquo;t offered for schedules.
      </p>
    );
  return (
    <p>
      <b>{title}</b>{" "}
      {use === undefined ? (
        `runs ${timesText(row)}.`
      ) : use === null ? (
        <>
          is not used, so new drafts leave it out. Choose it in {weeklyNeeds} to
          use it.
        </>
      ) : use.perWeek > 0 ? (
        `is used by ${week(use.perWeek)}.`
      ) : use.alternativesOnly ? (
        <>
          is only used in alternative plans, so new drafts leave it out. Choose
          it in {weeklyNeeds} to use it.
        </>
      ) : (
        "is only used on holidays."
      )}
    </p>
  );
}

/** The times of the selected shift in numbers, what saving would do, and
 * everything else about the shift behind More. */
export function ShiftEditor({
  row,
  data,
  drawn,
  dirty,
  use,
  paid,
  busy,
  feedback,
  formRef,
  more,
  onMore,
  onTimes,
  onSettle,
  onChange,
  onPutBack,
  onSave,
  onArchive,
  onReload,
  onClose,
}: {
  row: ShiftTemplate;
  data: ShiftTemplateData;
  /** The last whole times that could be used. */
  drawn: ShiftTimes;
  dirty: boolean;
  use: ShiftUse | null | undefined;
  /** Null when the times can't be used, but not while one is being typed. */
  paid: ShiftTimeCalculation | null;
  busy: boolean;
  feedback: Feedback | null;
  formRef: RefObject<HTMLFormElement | null>;
  more: boolean;
  onMore: (open: boolean) => void;
  /** `whole` is false while a time is still being typed. */
  onTimes: (times: Partial<ShiftTimes>, whole: boolean) => void;
  /** The typed times are done, however short they are. */
  onSettle: () => void;
  onChange: (patch: Partial<ShiftTemplateData>) => void;
  onPutBack: () => void;
  onSave: () => void;
  onArchive: () => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const moreId = useId();
  const moreRef = useRef<HTMLDivElement>(null);
  const nightSwitch = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const archived = row.archived_at !== null;
  const locked = busy || archived;
  // The weekly needs that use a shift count on the day it ends.
  const blocked = (times: ShiftTimes) =>
    !!use && crossesMidnight(times) !== crossesMidnight(row);
  const canSave = !busy && shiftSpan(data) !== null && !blocked(data);
  const nightMismatch = data.time_of_day === "night" && !data.is_night_shift;
  // Read aloud when an edit causes it, not each time a saved shift opens.
  useAnnouncement(
    nightMismatch &&
      (data.time_of_day !== row.time_of_day ||
        data.is_night_shift !== row.is_night_shift)
      ? NIGHT_MISMATCH
      : "",
  );
  useEffect(() => {
    if (more) scrollIntoViewGently(moreRef.current);
  }, [more]);

  const saveKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "s" ||
      event.defaultPrevented ||
      !dirty ||
      document.querySelector("dialog[open]") ||
      !formRef.current?.checkVisibility()
    )
      return;
    event.preventDefault();
    if (!event.repeat && !busy) formRef.current.requestSubmit();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => saveKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <form
      ref={formRef}
      className={`shift-editor${more ? " is-open" : ""}`}
      aria-label={`Change ${shiftTitle(row)}`}
      onSubmit={(event) => {
        event.preventDefault();
        onSettle();
        if (dirty && canSave) onSave();
      }}
      onInvalidCapture={(event) => {
        // The browser can't show a problem in a field that is put away.
        if (more || !moreRef.current?.contains(event.target as Node)) return;
        event.preventDefault();
        onMore(true);
        focusAfterRender(() =>
          moreRef.current?.querySelector<HTMLElement>(
            ":is(input, textarea):invalid",
          ),
        );
      }}
    >
      <div className="shift-dock">
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          errorsOnly
          onReload={onReload}
        />
        <div className="shift-dock-line">
          <div className="shift-says" role="status">
            <ShiftSays
              row={row}
              data={data}
              drawn={drawn}
              usable={paid !== null}
              dirty={dirty}
              blocked={blocked(drawn)}
              use={use}
            />
          </div>
          {dirty ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={onPutBack}
              >
                Put back
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                aria-disabled={!canSave || undefined}
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </>
          ) : (
            <SaveStatusPill dirty={false} feedback={feedback} />
          )}
        </div>
        <div className="shift-dock-line">
          <fieldset
            disabled={locked}
            className="shift-times"
            onBlur={onSettle}
            onKeyDown={(event) => {
              if (event.key === "Enter") onSettle();
            }}
          >
            <legend className="visually-hidden">Times</legend>
            <label>
              Start
              <TimeInput
                value={data.start_time}
                onChange={(time, whole) =>
                  onTimes({ start_time: time ?? "" }, whole)
                }
              />
            </label>
            <label>
              End
              <TimeInput
                value={data.end_time}
                start={data.start_time}
                onChange={(time, whole) =>
                  onTimes({ end_time: time ?? "" }, whole)
                }
              />
            </label>
          </fieldset>
          <span className="shift-paid">{paid && paidText(paid)}</span>
          <button
            type="button"
            className="btn btn-quiet"
            aria-expanded={more}
            aria-controls={moreId}
            onClick={() => onMore(!more)}
          >
            {more ? "Less" : "More"}
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
      <div ref={moreRef} id={moreId} className="shift-more" hidden={!more}>
        <p className="fine-print">{breakRule}</p>
        <fieldset disabled={locked} className="fields">
          <legend className="visually-hidden">Name and status</legend>
          <RecordNameField
            value={data.name}
            onChange={(name) => onChange({ name })}
          />
          <DisplayLabelField
            value={data.display_label}
            onChange={(display_label) => onChange({ display_label })}
          />
          <ActiveStatusField
            value={data.active_status}
            onChange={(active_status) => onChange({ active_status })}
          />
        </fieldset>
        <fieldset disabled={locked}>
          <legend className="visually-hidden">Time of day and rest</legend>
          <Row
            title="Time of day"
            help="Sets the shift’s group and color. A night shift always shows as Night."
          >
            <TimeOfDayChoice
              value={data.time_of_day}
              disabled={locked}
              onChange={(time_of_day) => onChange({ time_of_day })}
            />
          </Row>
          <Row
            title="Count as a night shift"
            help="Checks that staff can work nights, and counts toward each person’s share of nights."
          >
            <button
              ref={nightSwitch}
              type="button"
              role="switch"
              className="fluent-switch"
              aria-checked={data.is_night_shift}
              aria-label="Count as a night shift"
              onClick={() => onChange({ is_night_shift: !data.is_night_shift })}
            />
          </Row>
          {nightMismatch && (
            <p className="notice notice-warn">
              <span>
                {NIGHT_MISMATCH}{" "}
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => {
                    onChange({ is_night_shift: true });
                    // This button goes away with the warning.
                    nightSwitch.current?.focus();
                  }}
                >
                  Turn it on
                </button>
              </span>
            </p>
          )}
          <Row
            title="Always rest after this shift"
            help="New drafts keep the minimum rest from Rules after it, even when the rest rule covers marked shifts only."
          >
            <button
              type="button"
              role="switch"
              className="fluent-switch"
              aria-checked={data.requires_recovery_after_shift}
              aria-label="Always rest after this shift"
              onClick={() =>
                onChange({
                  requires_recovery_after_shift:
                    !data.requires_recovery_after_shift,
                })
              }
            />
          </Row>
        </fieldset>
        <fieldset disabled={locked}>
          <legend>Card color</legend>
          <p className="field-help">
            Only the classic layout shows this color. In the new layout a
            card&rsquo;s color means the time of day.
          </p>
          <BoardColorField
            color={data.color_hex}
            title={shiftTitle({ ...data, ...drawn })}
            time={timesText(drawn)}
            onChange={(color_hex) => onChange({ color_hex })}
          />
        </fieldset>
        <fieldset disabled={locked}>
          <legend>Notes</legend>
          <NotesInput
            value={data.notes}
            onChange={(text) => onChange({ notes: text || null })}
          />
        </fieldset>
        {!archived && (
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={onArchive}
          >
            Archive this shift
          </button>
        )}
      </div>
    </form>
  );
}

function Row({
  title,
  help,
  children,
}: {
  title: string;
  help: string;
  children: ReactNode;
}) {
  return (
    <div className="fluent-row">
      <div>
        <strong>{title}</strong>
        <span className="field-help">{help}</span>
      </div>
      {children}
    </div>
  );
}
