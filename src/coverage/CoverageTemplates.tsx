import { type RecordFilter, isActive, matchesFilter } from "../lib/records";
import { useRef, useState } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  Confirmation,
  HowItWorks,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { ModalDialog } from "../components/ModalDialog";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useRecordMutation } from "../hooks/useRecordMutation";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import {
  archiveCoverageTemplate,
  coverageTemplateData,
  createCoverageTemplate,
  dayLabels,
  dayTypes,
  setDefaultCoverageTemplate,
  updateCoverageTemplate,
  type CoverageTemplate,
  type CoverageTemplateData,
  type DayType,
  type Position,
} from "../lib/positionsCoverage";
import { CoverageItemsTable } from "./CoverageItemsTable";
import { CoverageTemplateForm } from "./CoverageTemplateForm";

import type { DraftSwitch } from "../hooks/useDraftSwitch";

type Sources = {
  edits: DraftSwitch;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onItemsSaved: () => void;
  positions: readonly Position[];
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  sourceRefresh: number;
  refreshSources: () => void;
};
/** Every plan of each weekday, and the plans holidays can use. */
export function CoverageTemplates({
  initialDay,
  ...props
}: Sources & { initialDay: DayType }) {
  const [day, setDay] = useState(initialDay);
  return (
    <section className="section" aria-label="Coverage plans">
      <HowItWorks label="How coverage plans work">
        <p>
          Weekly needs shows the default plan of each weekday. A weekday can
          have other plans too. Make one of them the default to use it in new
          schedules.
        </p>
        <p>
          A holiday uses its weekday&rsquo;s default plan, unless you pick one
          of the holiday plans for it under Holidays.
        </p>
        <p>
          A shift belongs to the day it is listed under, also when it starts or
          ends after midnight.
        </p>
      </HowItWorks>
      <div className="pc-day-row">
        <span className="pc-day-label" id="pc-day-choice-label">
          Day
        </span>
        <div
          className="segmented pc-days"
          role="group"
          aria-labelledby="pc-day-choice-label"
        >
          {dayTypes.map((d) => (
            <button
              key={d}
              type="button"
              className={d === "holiday_custom" ? "pc-day-holiday" : undefined}
              aria-pressed={d === day}
              disabled={props.saving}
              onClick={() => {
                if (day !== d) props.edits.change(() => setDay(d));
              }}
            >
              {dayLabels[d]}
            </button>
          ))}
        </div>
      </div>
      <DayCoverage day={day} setDay={setDay} {...props} />
    </section>
  );
}

function DayCoverage({
  edits,
  saving: busy,
  onSavingChange,
  onItemsSaved,
  day,
  setDay,
  positions,
  templates,
  shifts,
  sourceRefresh,
  refreshSources,
}: Sources & { day: DayType; setDay: (day: DayType) => void }) {
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [selectedId, setSelectedId] = useState("");
  const [justSaved, setJustSaved] = useState<CoverageTemplate | null>(null);
  const [draft, setDraft] = useState<{
    row: CoverageTemplate | null;
    data: CoverageTemplateData;
  } | null>(null);
  // A fresh form for every opened draft; also resets the coverage items.
  const [epoch, setEpoch] = useState(0);
  const { feedback, setFeedback, run } = useRecordMutation(onSavingChange);
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: CoverageTemplate }
    | { kind: "inactive"; row: CoverageTemplate; data: CoverageTemplateData }
    | { kind: "default"; row: CoverageTemplate; previous: CoverageTemplate }
    | null
  >(null);
  // Focus moves to the template heading once a form or dialog closes, or to
  // the form's own heading when a save fails. The two headings are on screen
  // together, so each needs its own ref: a shared one is cleared when the
  // dialog closes.
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = () =>
    focusAfterRender(() => formHeading.current ?? detailHeading.current);
  // Switching day starts the day's view fresh, as a remount would, but keeps
  // the coverage table mounted so it never blinks out between days.
  const [seenDay, setSeenDay] = useState(day);
  if (seenDay !== day) {
    setSeenDay(day);
    setFilter("current");
    setSelectedId("");
    setDraft(null);
    setFeedback(null);
    setConfirmation(null);
  }
  // Include the committed row immediately. Falling back to the default
  // while the list reloads would direct edits to a different template.
  if (
    justSaved &&
    templates.some(
      (t) => t.id === justSaved.id && t.revision >= justSaved.revision,
    )
  ) {
    setJustSaved(null);
  }
  const available = justSaved
    ? [
        ...templates
          .filter((t) => t.id !== justSaved.id)
          .map((t) =>
            justSaved.is_default &&
            t.is_default &&
            t.day_type === justSaved.day_type
              ? { ...t, is_default: false }
              : t,
          ),
        justSaved,
      ]
    : templates;
  const visible = available.filter(
    (t) => t.day_type === day && matchesFilter(t, filter),
  );
  const current = available.find(
    (t) => t.day_type === day && t.is_default && isActive(t),
  );
  // A chosen template that is no longer listed (for example just archived)
  // falls back to the day's default instead of leaving the view empty.
  const selected =
    (selectedId ? visible.find((t) => t.id === selectedId) : undefined) ??
    visible.find((t) => t.is_default) ??
    visible[0];
  const weekday = day !== "holiday_custom";
  function openDraft(row: CoverageTemplate | null, data: CoverageTemplateData) {
    edits.change(() => {
      setDraft({ row, data });
      setEpoch((v) => v + 1);
      setFeedback(null);
    });
  }
  function closeDraft() {
    edits.change(() => {
      setDraft(null);
      setFeedback(null);
      // A save refused as out of date offers Reload inside the dialog. Closing
      // the dialog instead must not leave the old rows on the page.
      if (feedback?.stale) refreshSources();
      focusHeading();
    });
  }
  function saved(row: CoverageTemplate) {
    setJustSaved(row);
    setSeenDay(row.day_type);
    setDay(row.day_type);
    if (!row.archived_at && !matchesFilter(row, filter)) setFilter("current");
    setSelectedId(row.id);
    setDraft(null);
    setEpoch((v) => v + 1);
    refreshSources();
  }
  async function save(data: CoverageTemplateData) {
    const row = draft?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setConfirmation({ kind: "inactive", row, data });
      return;
    }
    await run(
      () =>
        row ? updateCoverageTemplate(row, data) : createCoverageTemplate(data),
      { success: "Plan saved.", onSuccess: saved },
    );
    focusHeading();
  }
  async function confirm() {
    if (!confirmation) return;
    const action = confirmation;
    await run(
      () =>
        action.kind === "archive"
          ? archiveCoverageTemplate(action.row)
          : action.kind === "inactive"
            ? updateCoverageTemplate(action.row, action.data)
            : setDefaultCoverageTemplate(action.row, action.previous),
      {
        success:
          action.kind === "default"
            ? "Default changed."
            : action.kind === "archive"
              ? "Plan archived."
              : "Plan made inactive.",
        onSuccess: saved,
      },
    );
    setConfirmation(null);
    focusHeading();
  }
  // The edit dialog makes the page behind it inert, so while it is open the
  // result of a save shows inside it.
  const notice = (
    <RecordFeedback
      feedback={feedback}
      busy={busy}
      onReload={() => {
        setDraft(null);
        setFeedback(null);
        setEpoch((v) => v + 1);
        refreshSources();
      }}
      reloadLabel="Reload plans and discard edits"
    />
  );
  return (
    <div>
      <p
        className={weekday && !current ? "notice notice-warn" : "summary-line"}
        role="status"
      >
        {!weekday ? (
          "Holidays with custom coverage use one of these plans."
        ) : current ? (
          <>
            Default for {dayLabels[day]}: <strong>{current.name}</strong>
          </>
        ) : (
          `${dayLabels[day]} has no active default template.`
        )}
      </p>
      <div className="toolbar pc-tpl-toolbar">
        <RecordFilterSelect
          label="Plan status"
          value={filter}
          disabled={busy}
          onChange={(v) =>
            edits.change(() => {
              setFilter(v);
              setEpoch((v) => v + 1);
              setSelectedId("");
              setDraft(null);
              setFeedback(null);
            })
          }
        />
        <div className="toolbar-end">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              openDraft(null, {
                name: "",
                day_type: day,
                active_status: "active",
                notes: null,
              })
            }
          >
            {weekday ? "+ Alternative plan" : "+ Holiday plan"}
          </button>
        </div>
      </div>
      {visible.length > 0 && (
        <div
          className="pc-template-rail"
          role="group"
          aria-label={`Plans for ${dayLabels[day]}`}
        >
          {visible.map((t) => {
            const isSelected = selected?.id === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`pc-template-pill${isSelected ? " is-active" : ""}`}
                aria-pressed={isSelected}
                disabled={busy}
                onClick={() => {
                  if (t.id === selected?.id) return;
                  edits.change(() => {
                    setSelectedId(t.id);
                    setEpoch((v) => v + 1);
                    setDraft(null);
                    setFeedback(null);
                  });
                }}
              >
                <span className="pc-template-pill-name">{t.name}</span>
                {weekday && t.is_default && (
                  <span className="tag tag-current">Default</span>
                )}
                {!isActive(t) && <RecordStatusTag record={t} />}
              </button>
            );
          })}
        </div>
      )}
      {!draft && notice}
      <div className="rule-top">
        {selected ? (
          <div>
            <div className="detail-header">
              <div>
                <h3 ref={detailHeading} tabIndex={-1} className="pc-title">
                  {selected.name}
                  {weekday &&
                    (selected.is_default ? (
                      <span className="tag tag-current">Default</span>
                    ) : (
                      <span className="tag">Alternative</span>
                    ))}
                  <RecordStatusTag record={selected} />
                </h3>
              </div>
              {selected.archived_at === null && (
                <div className="cluster">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() =>
                      openDraft(selected, coverageTemplateData(selected))
                    }
                  >
                    Edit details
                  </button>
                  {weekday && !selected.is_default && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={
                        busy || edits.dirty || !isActive(selected) || !current
                      }
                      title={
                        edits.dirty
                          ? "Save or discard open edits first"
                          : undefined
                      }
                      onClick={() => {
                        if (current)
                          setConfirmation({
                            kind: "default",
                            row: selected,
                            previous: current,
                          });
                      }}
                    >
                      Set as default
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={busy || edits.dirty}
                    title={
                      edits.dirty
                        ? "Save or discard open edits first"
                        : undefined
                    }
                    onClick={() =>
                      setConfirmation({ kind: "archive", row: selected })
                    }
                  >
                    Archive plan
                  </button>
                </div>
              )}
            </div>
            {selected.notes && (
              <p className="prewrap pc-notes">{selected.notes}</p>
            )}
          </div>
        ) : (
          <div className="empty">
            <p>
              {visible.length > 0
                ? "Choose a plan above to see its coverage."
                : "No plans match this day and status. Add one or change the filter."}
            </p>
          </div>
        )}
        {selected && (
          <CoverageItemsTable
            edits={edits}
            onSavingChange={onSavingChange}
            onItemsSaved={onItemsSaved}
            reloadToken={epoch}
            template={selected}
            positions={positions}
            templates={available}
            shifts={shifts}
            sourceRefresh={sourceRefresh}
            refreshSources={refreshSources}
          />
        )}
      </div>
      {draft && (
        <ModalDialog
          className="dialog"
          aria-label={draft.row ? "Edit coverage plan" : "New coverage plan"}
          busy={busy}
          onClose={closeDraft}
        >
          <CoverageTemplateForm
            edits={edits}
            key={epoch}
            headingRef={formHeading}
            notice={notice}
            row={draft.row}
            initial={draft.data}
            busy={busy}
            onSave={(data) => {
              void save(data);
            }}
            onCancel={closeDraft}
          />
        </ModalDialog>
      )}
      {confirmation && (
        <Confirmation
          title={
            confirmation.kind === "default"
              ? "Change the default?"
              : confirmation.kind === "archive"
                ? "Archive coverage plan?"
                : "Make coverage plan inactive?"
          }
          confirmLabel={
            confirmation.kind === "default"
              ? "Set as default"
              : confirmation.kind === "archive"
                ? "Archive plan"
                : "Make inactive"
          }
          busyLabel={confirmation.kind === "archive" ? "Archiving…" : "Saving…"}
          danger={confirmation.kind === "archive"}
          busy={busy}
          onConfirm={() => {
            void confirm();
          }}
          onCancel={() => setConfirmation(null)}
        >
          {confirmation.kind === "default" ? (
            <p>
              {confirmation.row.name} will replace {confirmation.previous.name}{" "}
              as the default for {dayLabels[day]}. It needs active items.
            </p>
          ) : (
            <p>
              Archive or move its active items first. A default plan needs a
              replacement first.{" "}
              {confirmation.kind === "archive"
                ? "Archiving can’t be undone. Past schedules keep their copy."
                : "You can make it active again later."}
            </p>
          )}
        </Confirmation>
      )}
    </div>
  );
}
