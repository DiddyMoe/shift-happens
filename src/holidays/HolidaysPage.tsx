import { useRef, useState } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  Confirmation,
  DirtySwitchDialog,
  DirtyPageGuard,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import type { RecordFilter } from "../lib/employees";
import {
  archiveHoliday,
  createHoliday,
  getHoliday,
  holidayData,
  listHolidayCoverageTemplates,
  listHolidays,
  previewHolidayRotation,
  readHolidayCollisions,
  updateHoliday,
  type CoverageBehavior,
  type Holiday,
  type HolidayData,
  type HolidaySet,
} from "../lib/holidays";
import { readCommandResult } from "../lib/ipc";
import { matchesFilter } from "../lib/positionsCoverage";
import { CollisionList } from "./CollisionList";
import { HolidayForm } from "./HolidayForm";
import { HolidayList } from "./HolidayList";
import { RotationPreview } from "./RotationPreview";
import { holidaySets } from "./labels";

const newHoliday: HolidayData = {
  name: "",
  holiday_set: "none",
  date_kind: "fixed",
  month: 1,
  day_of_month: 1,
  weekday: null,
  nth: null,
  exact_date: null,
  coverage_behavior: "normal",
  custom_coverage_template_id: null,
  active_status: "active",
  notes: null,
};
const coverageChoices: readonly { value: CoverageBehavior; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "custom", label: "Custom" },
];

export function Holidays() {
  const [yearText, setYearText] = useState(() =>
    String(new Date().getFullYear()),
  );
  const year = Number(yearText);
  const validYear = Number.isInteger(year) && year >= 1 && year <= 9999;
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [setChoice, setSetChoice] = useState<HolidaySet | "all">("all");
  const [coverageChoice, setCoverageChoice] = useState<
    CoverageBehavior | "all"
  >("all");
  const [search, setSearch] = useState("");
  // Reads cover the whole year and reload only when the year changes or a
  // holiday is saved; the filters and search above apply on screen.
  const yearInfo = useAsyncQuery(validYear ? String(year) : null, async () => {
    const [holidays, collisions, rotation] = await Promise.all([
      listHolidays(year),
      readHolidayCollisions({ kind: "year", year }),
      previewHolidayRotation(year),
    ]);
    return {
      holidays: readCommandResult(holidays),
      collisions: readCommandResult(collisions),
      rotation: readCommandResult(rotation),
    };
  });
  // Keep a same-year reload in place, but never label last year's results
  // with the newly selected year while any of its reads are pending.
  const current = yearInfo.stale ? null : yearInfo.data;
  // The custom coverage a holiday can choose; it doesn't depend on the year.
  const coverage = useCommandQuery("coverage", listHolidayCoverageTemplates);
  useOtherScreenChanges(() => {
    yearInfo.reload();
    coverage.reload();
  });
  const [draft, setDraft] = useState<{
    row: Holiday | null;
    data: HolidayData;
  } | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<
    { kind: "row"; row: Holiday | null } | { kind: "close" } | null
  >(null);
  const afterSaveRef = useRef<
    { kind: "row"; row: Holiday | null } | { kind: "close" } | null
  >(null);
  // A fresh form for every opened record.
  const [epoch, setEpoch] = useState(0);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const [archive, setArchive] = useState<Holiday | null>(null);
  const isDirty =
    draft !== null &&
    draft.row?.archived_at == null &&
    JSON.stringify(draft.data) !==
      JSON.stringify(draft.row ? holidayData(draft.row) : newHoliday);
  // Saving disables, and archiving or closing removes, the focused control;
  // focus then moves to a heading instead of falling to the page.
  const listHeading = useRef<HTMLParagraphElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusOn = (to: "list" | "detail") =>
    focusAfterRender(
      () => (to === "list" ? listHeading : detailHeading).current,
    );

  function chooseImmediate(row: Holiday | null) {
    setDraft({ row, data: row ? holidayData(row) : newHoliday });
    setEpoch((v) => v + 1);
    setFeedback(null);
  }
  function closeImmediate() {
    setDraft(null);
    setFeedback(null);
    focusOn("list");
  }
  function choose(row: Holiday | null) {
    if (row && draft?.row?.id === row.id && row.revision <= draft.row.revision)
      return;
    if (isDirty) {
      setPendingSwitch({ kind: "row", row });
      return;
    }
    chooseImmediate(row);
  }
  function requestClose() {
    if (isDirty) {
      setPendingSwitch({ kind: "close" });
      return;
    }
    closeImmediate();
  }
  function saved(row: Holiday) {
    const next = afterSaveRef.current;
    afterSaveRef.current = null;
    yearInfo.reload();
    if (next) {
      if (next.kind === "close") closeImmediate();
      else chooseImmediate(next.row);
      return;
    }
    setDraft({ row, data: holidayData(row) });
  }
  function archived() {
    setDraft(null);
    yearInfo.reload();
  }
  async function save(data: HolidayData) {
    const row = draft?.row ?? null;
    await run(() => (row ? updateHoliday(row, data) : createHoliday(data)), {
      success: "Holiday saved.",
      onSuccess: saved,
      onFailure: () => {
        afterSaveRef.current = null;
      },
    });
    focusOn("detail");
  }
  async function confirmArchive() {
    if (!archive) return;
    const row = archive;
    const result = await run(() => archiveHoliday(row), {
      success: "Holiday archived.",
      onSuccess: archived,
    });
    setArchive(null);
    const succeeded =
      result?.status === "success" || result?.status === "no_change";
    focusOn(succeeded ? "list" : "detail");
  }
  async function reload() {
    const row = draft?.row;
    if (!row) return;
    await run(() => getHoliday(row.id), {
      success: "Loaded the latest saved version.",
      onSuccess: saved,
    });
    focusOn("detail");
  }

  const { error: loadError, loading: refreshing } = yearInfo;
  const term = search.trim().toLowerCase();
  const visible = (current?.holidays ?? []).filter(
    (row) =>
      matchesFilter(row, filter) &&
      (setChoice === "all" || row.holiday_set === setChoice) &&
      (coverageChoice === "all" || row.coverage_behavior === coverageChoice) &&
      row.name.toLowerCase().includes(term),
  );
  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard dirty={isDirty} subject="this holiday" />
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">Holidays</h1>
          <p className="page-lede">
            Holiday dates, which employee group works them each year, and their
            coverage.
          </p>
        </div>
        <div className="page-actions">
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || !validYear || !current || !!loadError}
            onClick={() => choose(null)}
          >
            Add holiday
          </button>
        </div>
      </header>
      <div className="toolbar">
        <div className="hol-year-field">
          <span className="hol-year-label" id="hol-year-label">
            Year
          </span>
          <div
            className="hol-year-stepper"
            role="group"
            aria-labelledby="hol-year-label"
          >
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || !validYear || year <= 1}
              aria-label="Previous year"
              onClick={() => setYearText(String(year - 1))}
            >
              ‹
            </button>
            <input
              type="number"
              aria-label="Year"
              min="1"
              max="9999"
              step="1"
              value={yearText}
              disabled={busy}
              onChange={(e) => setYearText(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || !validYear || year >= 9999}
              aria-label="Next year"
              onClick={() => setYearText(String(year + 1))}
            >
              ›
            </button>
          </div>
        </div>
        <RecordFilterSelect
          label="Status"
          value={filter}
          onChange={setFilter}
        />
        <label>
          Holiday set
          <select
            value={setChoice}
            onChange={(e) =>
              setSetChoice(
                holidaySets.find((s) => s.value === e.target.value)?.value ??
                  "all",
              )
            }
          >
            <option value="all">All sets</option>
            {holidaySets.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Coverage
          <select
            value={coverageChoice}
            onChange={(e) =>
              setCoverageChoice(
                coverageChoices.find((c) => c.value === e.target.value)
                  ?.value ?? "all",
              )
            }
          >
            <option value="all">All coverage</option>
            {coverageChoices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          Search
          <input
            type="search"
            placeholder="Search holidays…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {(filter !== "current" ||
          setChoice !== "all" ||
          coverageChoice !== "all" ||
          search.trim() !== "") && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => {
              setFilter("current");
              setSetChoice("all");
              setCoverageChoice("all");
              setSearch("");
            }}
          >
            Reset filters
          </button>
        )}
      </div>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly={draft !== null}
        onReload={() => {
          void reload();
        }}
      />
      {!validYear ? (
        <div className="notice notice-error" role="alert">
          <p>Use a whole year from 1 through 9999.</p>
        </div>
      ) : loadError ? (
        <LoadError message={loadError} onRetry={yearInfo.reload} />
      ) : !current ? (
        <p className="status-line" role="status">
          Loading holidays…
        </p>
      ) : (
        <div
          className={refreshing ? "is-refreshing" : undefined}
          aria-busy={refreshing}
        >
          <div className="hol-year">
            <RotationPreview rotation={current.rotation} />
            <CollisionList year={year} collisions={current.collisions} />
          </div>
          <div className="split">
            <HolidayList
              rows={visible}
              selectedId={draft?.row?.id ?? null}
              dirty={isDirty}
              busy={busy || refreshing}
              headingRef={listHeading}
              onChoose={choose}
            />
            <div className="split-detail">
              {draft ? (
                <HolidayForm
                  key={epoch}
                  headingRef={detailHeading}
                  row={draft.row}
                  data={draft.data}
                  dirty={isDirty}
                  year={year}
                  templates={coverage.data}
                  templatesError={coverage.error}
                  busy={busy}
                  feedback={feedback}
                  onChange={(data) => setDraft((d) => (d ? { ...d, data } : d))}
                  onRetryTemplates={coverage.reload}
                  onSave={(data) => {
                    void save(data);
                  }}
                  onCancel={requestClose}
                  onArchive={() => {
                    if (draft.row) setArchive(draft.row);
                  }}
                />
              ) : (
                <div className="split-empty">
                  <h2>Select a holiday</h2>
                  <p>
                    Choose a holiday from the list to edit, or add a new one.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {archive && (
        <Confirmation
          title="Archive holiday?"
          confirmLabel="Archive holiday"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => {
            void confirmArchive();
          }}
          onCancel={() => setArchive(null)}
        >
          <p>
            Archiving can&rsquo;t be undone. Past schedules keep their copy.
          </p>
        </Confirmation>
      )}
      {pendingSwitch && (
        <DirtySwitchDialog
          subject={draft?.row?.name ?? "this new holiday"}
          busy={busy}
          onSaveAndContinue={
            draft && draft.data.name.trim()
              ? () => {
                  const next = pendingSwitch;
                  const dataToSave = draft.data;
                  setPendingSwitch(null);
                  afterSaveRef.current = next;
                  void save(dataToSave);
                }
              : undefined
          }
          onDiscard={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            if (next.kind === "close") closeImmediate();
            else chooseImmediate(next.row);
          }}
          onCancel={() => setPendingSwitch(null)}
        />
      )}
    </section>
  );
}
