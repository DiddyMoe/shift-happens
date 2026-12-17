import { type RecordFilter, isActive, matchesFilter } from "../lib/records";
import { useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { DateCoverage } from "./DateCoverage";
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
import { CoverageBlueprintMatrix } from "./CoverageBlueprintMatrix";
import { CoverageItemsTable } from "./CoverageItemsTable";
import { CoverageTemplateForm } from "./CoverageTemplateForm";

import type { DraftSwitch } from "../hooks/useDraftSwitch";

type Sources = {
  edits: DraftSwitch;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  positions: readonly Position[];
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  sourceRefresh: number;
  refreshSources: () => void;
  reloadPositions: () => void;
  positionsPending: boolean;
};
export function CoverageTemplates(props: Sources) {
  const [params] = useSearchParams();
  const date = params.get("date");
  const [viewMode, setViewMode] = useState<"matrix" | "templates" | "date">(
    date ? "date" : "matrix",
  );
  const [day, setDay] = useState<DayType>("monday");
  function chooseView(next: typeof viewMode) {
    if (next !== viewMode) props.edits.change(() => setViewMode(next));
  }
  return (
    <section className="section" aria-label="Daily coverage">
      <header className="section-header pc-view-header">
        <div className="segmented" role="group" aria-label="Coverage view mode">
          <button
            type="button"
            aria-pressed={viewMode === "matrix"}
            disabled={props.saving}
            onClick={() => chooseView("matrix")}
          >
            Weekly matrix
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "date"}
            disabled={props.saving}
            onClick={() => chooseView("date")}
          >
            By date
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "templates"}
            disabled={props.saving}
            onClick={() => chooseView("templates")}
          >
            Templates &amp; holidays
          </button>
        </div>
        <HowItWorks label="How coverage works">
          <p>
            Each weekday uses its default template. Edit headcounts directly in
            the weekly matrix, or switch to{" "}
            <strong>Templates &amp; holidays</strong> to manage alternative day
            templates and holiday custom templates. Use <strong>By date</strong>{" "}
            to change headcounts for a single operational date.
          </p>
          <p>
            An item&rsquo;s timing places its shift on the operational day or
            the next, so a night shift can end the next morning.
          </p>
        </HowItWorks>
      </header>
      {viewMode === "matrix" ? (
        <CoverageBlueprintMatrix {...props} />
      ) : viewMode === "date" ? (
        <DateCoverage
          key={date}
          initialDate={date}
          edits={props.edits}
          onSavingChange={props.onSavingChange}
        />
      ) : (
        <>
          <div className="pc-day-row">
            <span className="pc-day-label" id="pc-day-choice-label">
              Operational day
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
                  className={
                    d === "holiday_custom" ? "pc-day-holiday" : undefined
                  }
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
        </>
      )}
    </section>
  );
}

function DayCoverage({
  edits,
  saving: busy,
  onSavingChange,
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
      { success: "Template saved.", onSuccess: saved },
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
              ? "Template archived."
              : "Template made inactive.",
        onSuccess: saved,
      },
    );
    setConfirmation(null);
    focusHeading();
  }
  return (
    <div>
      <p
        className={weekday && !current ? "notice notice-warn" : "summary-line"}
        role="status"
      >
        {!weekday ? (
          "Holidays with custom coverage use one of these templates."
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
          label="Template status"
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
            {weekday ? "+ Alternative template" : "+ Holiday template"}
          </button>
        </div>
      </div>
      {visible.length > 0 && (
        <div
          className="pc-template-rail"
          role="group"
          aria-label={`Templates for ${dayLabels[day]}`}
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
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={() => {
          setDraft(null);
          setFeedback(null);
          setEpoch((v) => v + 1);
          refreshSources();
        }}
        reloadLabel="Reload templates and discard edits"
      />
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
                    Archive template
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
                ? "Choose a template above to see its coverage."
                : "No templates match this day and status. Add one or change the filter."}
            </p>
          </div>
        )}
        {selected && (
          <CoverageItemsTable
            edits={edits}
            onSavingChange={onSavingChange}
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
          aria-label={
            draft.row ? "Edit coverage template" : "New coverage template"
          }
          busy={busy}
          onClose={() =>
            edits.change(() => {
              setDraft(null);
              focusHeading();
            })
          }
        >
          <CoverageTemplateForm
            edits={edits}
            key={epoch}
            headingRef={formHeading}
            row={draft.row}
            initial={draft.data}
            busy={busy}
            onSave={(data) => {
              void save(data);
            }}
            onCancel={() =>
              edits.change(() => {
                setDraft(null);
                focusHeading();
              })
            }
          />
        </ModalDialog>
      )}
      {confirmation && (
        <Confirmation
          title={
            confirmation.kind === "default"
              ? "Change the default?"
              : confirmation.kind === "archive"
                ? "Archive coverage template?"
                : "Make coverage template inactive?"
          }
          confirmLabel={
            confirmation.kind === "default"
              ? "Set as default"
              : confirmation.kind === "archive"
                ? "Archive template"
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
              Archive or move its active items first. A default template needs a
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
