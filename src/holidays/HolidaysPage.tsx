import { type RecordFilter, isActive, matchesFilter } from "../lib/records";
import { useRecordSwitch } from "../hooks/useRecordSwitch";
import { useEffect, useMemo, useRef, useState } from "react";
import { emitAppEvent } from "../lib/appEvents";
import { listEmployees } from "../lib/employees";
import { textSearchKey } from "../lib/text";
import {
  Confirmation,
  DirtySwitchDialog,
  DirtyPageGuard,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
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
  type HolidayListEntry,
  type HolidaySet,
} from "../lib/holidays";
import { readCommandResult } from "../lib/ipc";
import { shortMonths, shortWeekdays, sundayFirst } from "../lib/calendar";
import {
  displayFriendlyDate,
  displayLocalDate,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { CollisionList } from "./CollisionList";
import { HolidayForm } from "./HolidayForm";
import { HolidayList } from "./HolidayList";
import { groupLabel } from "./labels";
import { RotationPreview } from "./RotationPreview";
import { useAnnouncement } from "../lib/announce";

/** Resolve a holiday rule to an ISO date string in any target year. */
function resolveHolidayInYear(h: HolidayListEntry, y: number): string | null {
  if (h.date_kind === "exact_date") {
    return h.exact_date &&
      h.exact_date.startsWith(`${String(y).padStart(4, "0")}-`)
      ? h.exact_date
      : null;
  }
  const m = h.month;
  if (!m || m < 1 || m > 12) return null;
  const daysInMonth = (yr: number, mo: number) =>
    [
      31,
      (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0 ? 29 : 28,
      31,
      30,
      31,
      30,
      31,
      31,
      30,
      31,
      30,
      31,
    ][mo - 1]!;
  const maxDay = daysInMonth(y, m);
  if (h.date_kind === "fixed") {
    const d = h.day_of_month;
    if (!d || d < 1 || d > maxDay) return null;
    return formatLocalDate({ year: y, month: m, day: d });
  }
  const targetDow = h.weekday ? sundayFirst.indexOf(h.weekday) : -1;
  if (targetDow < 0) return null;
  if (h.date_kind === "nth_weekday") {
    const nth = h.nth;
    if (!nth || nth < 1 || nth > 5) return null;
    const firstDow = localWeekday({ year: y, month: m, day: 1 });
    const day = 1 + ((targetDow - firstDow + 7) % 7) + (nth - 1) * 7;
    if (day > maxDay) return null;
    return formatLocalDate({ year: y, month: m, day });
  }
  if (h.date_kind === "last_weekday") {
    const lastDow = localWeekday({ year: y, month: m, day: maxDay });
    const day = maxDay - ((lastDow - targetDow + 7) % 7);
    return formatLocalDate({ year: y, month: m, day });
  }
  return null;
}

const YEAR_RANGE = "Use a whole year from 1 through 9999.";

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
  useAnnouncement(validYear ? "" : YEAR_RANGE);
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [setChoice, setSetChoice] = useState<HolidaySet | "all">("all");
  const [coverageChoice, setCoverageChoice] = useState<
    CoverageBehavior | "all"
  >("all");
  const [viewMode, setViewMode] = useState<"year" | "matrix">("year");
  const [search, setSearch] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const today = useLocalToday();
  const currentYear = Number(today.slice(0, 4));
  const staffGroups = useCommandQuery("holiday-staff-groups", () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const groupCounts = useMemo(() => {
    const active = staffGroups.data ?? [];
    return {
      a: active.filter((e) => e.holiday_group === "a").length,
      b: active.filter((e) => e.holiday_group === "b").length,
      none: active.filter((e) => e.holiday_group === "none").length,
    };
  }, [staffGroups.data]);
  // Reads cover the whole year and reload only when the year changes or a
  // holiday is saved; the filters and search above apply on screen.
  // Typing a four-digit year shouldn't load three intermediate calendars.
  const yearInfo = useAsyncQuery(
    validYear ? String(year) : null,
    async () => {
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
    },
    yearText.length < 4 ? 200 : 0,
  );
  // Keep a same-year reload in place, but never label last year's results
  // with the newly selected year while any of its reads are pending.
  const current = yearInfo.stale ? null : yearInfo.data;
  // The custom coverage a holiday can choose; it doesn't depend on the year.
  const coverage = useCommandQuery("coverage", listHolidayCoverageTemplates);
  useOtherScreenChanges(() => {
    yearInfo.reload();
    coverage.reload();
    staffGroups.reload();
  });
  const [draft, setDraft] = useState<{
    row: Holiday | null;
    data: HolidayData;
  } | null>(null);
  const [autoPicked, setAutoPicked] = useState(false);
  // A fresh form for every opened record.
  const [epoch, setEpoch] = useState(0);
  const [archive, setArchive] = useState<Holiday | null>(null);
  const initial = draft?.row ? holidayData(draft.row) : newHoliday;
  const isDirty =
    draft !== null &&
    draft.row?.archived_at == null &&
    JSON.stringify(draft.data) !== JSON.stringify(initial);
  useEffect(() => {
    emitAppEvent("setup-dirty", { key: "holidays", dirty: isDirty });
    return () => emitAppEvent("setup-dirty", { key: "holidays", dirty: false });
  }, [isDirty]);
  const {
    busy,
    feedback,
    run,
    listHeading,
    detailHeading,
    formRef,
    switchDialog,
    requestSwitch,
    saveOptions,
    archiveOptions,
  } = useRecordSwitch<Holiday>({
    current: draft?.row,
    dirty: isDirty,
    open: (row) => {
      setDraft({ row, data: row ? holidayData(row) : newHoliday });
      setEpoch((v) => v + 1);
    },
    close: () => setDraft(null),
    refresh: yearInfo.reload,
    added: (row) => {
      setFilter((f) => (matchesFilter(row, f) ? f : "current"));
      setSetChoice((s) => (s === row.holiday_set ? s : "all"));
      setCoverageChoice((c) => (c === row.coverage_behavior ? c : "all"));
      setSearch("");
    },
  });

  function save(data: HolidayData) {
    const row = draft?.row ?? null;
    void run(
      () => (row ? updateHoliday(row, data) : createHoliday(data)),
      saveOptions("Holiday saved."),
    );
  }
  async function confirmArchive() {
    if (!archive) return;
    await run(
      () => archiveHoliday(archive),
      archiveOptions("Holiday archived."),
    );
    setArchive(null);
  }
  function reload() {
    const row = draft?.row;
    if (row)
      void run(
        () => getHoliday(row.id),
        saveOptions("Loaded the latest saved version."),
      );
  }

  const { error: loadError, loading: refreshing } = yearInfo;
  useAnnouncement(
    validYear && !loadError && !current ? "Loading holidays…" : null,
  );
  const term = textSearchKey(search.trim());
  const visible = useMemo(
    () =>
      (current?.holidays ?? []).filter(
        (row) =>
          matchesFilter(row, filter) &&
          (setChoice === "all" || row.holiday_set === setChoice) &&
          (coverageChoice === "all" ||
            row.coverage_behavior === coverageChoice) &&
          (!term || textSearchKey(row.name).includes(term)),
      ),
    [current, filter, setChoice, coverageChoice, term],
  );
  const visibleIds = useMemo(
    () => new Set(visible.map((row) => row.id)),
    [visible],
  );
  const yearSummary = useMemo(() => {
    // Only holidays that fall in the chosen year count toward it; a one-time
    // date in another year has no resolved date here.
    const dated = (current?.holidays ?? [])
      .filter((h) => isActive(h) && h.resolved_date !== null)
      .sort((a, b) =>
        (a.resolved_date ?? "").localeCompare(b.resolved_date ?? ""),
      );
    const setA = dated.filter((h) => h.holiday_set === "a").length;
    const setB = dated.filter((h) => h.holiday_set === "b").length;
    const noSet = dated.filter((h) => h.holiday_set === "none").length;
    const customCoverage = dated.filter(
      (h) => h.coverage_behavior === "custom",
    ).length;
    // Past years, and the current year after its last holiday, have none left.
    const nextUpcoming =
      dated.find((h) => (h.resolved_date ?? "") >= today) ?? null;
    return {
      total: dated.length,
      setA,
      setB,
      noSet,
      customCoverage,
      nextUpcoming,
    };
  }, [current, today]);
  // Auto-select the next upcoming holiday on initial load so the detail pane
  // opens directly on a real record instead of an empty summary box.
  if (!autoPicked && current && !draft) {
    setAutoPicked(true);
    const first =
      yearSummary.nextUpcoming ??
      current.holidays.find((h) => isActive(h)) ??
      current.holidays[0];
    if (first) setDraft({ row: first, data: holidayData(first) });
  }
  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard dirty={isDirty} subject="this holiday" />
      <header className="view-head">
        <div>
          <h1 id="page-title">Holidays</h1>
          <p>
            Holiday dates, which employee group works them each year, and their
            coverage.
          </p>
        </div>
        <div className="push cluster">
          <div className="segmented" role="group" aria-label="Holiday view">
            <button
              type="button"
              aria-pressed={viewMode === "year"}
              onClick={() => setViewMode("year")}
            >
              This year
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "matrix"}
              onClick={() => setViewMode("matrix")}
            >
              3-Year Matrix
            </button>
          </div>
          <div className="hol-header-year">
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
              {year !== currentYear && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={busy}
                  onClick={() => setYearText(String(currentYear))}
                >
                  This year
                </button>
              )}
            </div>
          </div>
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || !validYear || !current || !!loadError}
            onClick={() => {
              setViewMode("year");
              requestSwitch({ kind: "new" });
            }}
          >
            Add holiday
          </button>
        </div>
      </header>
      <div className="toolbar">
        <RecordFilterSelect
          label="Status"
          value={filter}
          onChange={setFilter}
        />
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
        <label className="toolbar-grow">
          Search
          <input
            ref={searchField}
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
              // This button hides itself.
              searchField.current?.focus();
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
        onReload={reload}
      />
      {!validYear ? (
        <div className="notice notice-error">
          <p>{YEAR_RANGE}</p>
        </div>
      ) : loadError ? (
        <LoadError message={loadError} onRetry={yearInfo.reload} />
      ) : !current ? (
        <p className="status-line">Loading holidays…</p>
      ) : (
        <div
          className={refreshing ? "is-refreshing" : undefined}
          aria-busy={refreshing}
        >
          <div className="hol-overview">
            <div className="hol-status-bar">
              <RotationPreview
                rotation={current.rotation}
                setACount={yearSummary.setA}
                setBCount={yearSummary.setB}
                noneCount={yearSummary.noSet}
                groupCounts={staffGroups.data ? groupCounts : undefined}
                selectedSet={setChoice}
                onSelectSet={setSetChoice}
              />
              <CollisionList
                year={year}
                collisions={current.collisions}
                disabled={busy || refreshing}
                onSelectHoliday={(id) => {
                  const match = current.holidays.find((r) => r.id === id);
                  if (match) {
                    setViewMode("year");
                    requestSwitch({ kind: "row", row: match });
                  }
                }}
              />
            </div>
            <HolidayYearStrip
              year={year}
              holidays={current.holidays}
              visibleIds={visibleIds}
              collisionDates={
                new Set(current.collisions.collisions.map((c) => c.date))
              }
              selectedId={draft?.row?.id ?? null}
              disabled={busy || refreshing}
              onSelect={(row) => {
                setViewMode("year");
                requestSwitch({ kind: "row", row });
              }}
            />
          </div>
          {viewMode === "matrix" ? (
            <HolidayEquityMatrix
              year={year}
              holidays={visible}
              rotation={current.rotation}
              groupCounts={staffGroups.data ? groupCounts : undefined}
              onEdit={(row) => {
                setViewMode("year");
                requestSwitch({ kind: "row", row });
              }}
            />
          ) : (
            <div className="split">
              <HolidayList
                year={year}
                rows={visible}
                selectedId={draft?.row?.id ?? null}
                dirty={isDirty}
                busy={busy || refreshing}
                headingRef={listHeading}
                onChoose={(row) => requestSwitch({ kind: "row", row })}
              />
              <div className="split-detail">
                {draft ? (
                  <HolidayForm
                    formRef={formRef}
                    key={epoch}
                    headingRef={detailHeading}
                    row={draft.row}
                    data={draft.data}
                    initial={initial}
                    dirty={isDirty}
                    year={year}
                    rotation={current.rotation}
                    templates={coverage.data}
                    templatesError={coverage.error}
                    busy={busy}
                    feedback={feedback}
                    onChange={(data) =>
                      setDraft((d) => (d ? { ...d, data } : d))
                    }
                    onRetryTemplates={coverage.reload}
                    onSave={save}
                    onCancel={() => requestSwitch({ kind: "close" })}
                    onArchive={() => {
                      if (draft.row) setArchive(draft.row);
                    }}
                  />
                ) : (
                  <div className="split-empty">
                    <h2>{year} holiday summary</h2>
                    <p>
                      Choose a holiday from the list or year strip to edit its
                      date rule, rotation set, and staffing coverage.
                    </p>
                    {yearSummary.total > 0 && (
                      <dl className="facts hol-empty-summary">
                        <dt>Active in {year}</dt>
                        <dd className="display">
                          {yearSummary.total} total (Set A: {yearSummary.setA} ·
                          Set B: {yearSummary.setB}
                          {yearSummary.noSet > 0
                            ? ` · No set: ${yearSummary.noSet}`
                            : ""}
                          )
                        </dd>
                        <dt>Custom coverage</dt>
                        <dd className="display">
                          {yearSummary.customCoverage}{" "}
                          {yearSummary.customCoverage === 1
                            ? "holiday"
                            : "holidays"}
                        </dd>
                        {yearSummary.nextUpcoming && (
                          <>
                            <dt>Next in {year}</dt>
                            <dd>
                              <button
                                type="button"
                                className="btn-link"
                                disabled={busy || refreshing}
                                onClick={() =>
                                  requestSwitch({
                                    kind: "row",
                                    row: yearSummary.nextUpcoming!,
                                  })
                                }
                              >
                                {yearSummary.nextUpcoming.name}
                              </button>
                              {yearSummary.nextUpcoming.resolved_date && (
                                <span className="muted">
                                  {" "}
                                  ·{" "}
                                  {displayLocalDate(
                                    yearSummary.nextUpcoming.resolved_date,
                                  )}
                                </span>
                              )}
                            </dd>
                          </>
                        )}
                      </dl>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => requestSwitch({ kind: "new" })}
                    >
                      Add holiday
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {archive && (
        <Confirmation
          title={`Archive ${archive.name}?`}
          confirmLabel="Archive holiday"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => {
            void confirmArchive();
          }}
          onCancel={() => setArchive(null)}
        >
          {isDirty && (
            <p>Archiving will discard unsaved changes to this holiday.</p>
          )}
          <p>
            Archiving can&rsquo;t be undone. Past schedules keep their copy.
          </p>
        </Confirmation>
      )}
      {switchDialog && (
        <DirtySwitchDialog
          subject={draft?.row?.name ?? "this new holiday"}
          busy={busy}
          {...switchDialog}
        />
      )}
    </section>
  );
}

function HolidayYearStrip({
  year,
  holidays,
  visibleIds,
  collisionDates,
  selectedId,
  disabled,
  onSelect,
}: {
  year: number;
  holidays: readonly HolidayListEntry[];
  visibleIds: ReadonlySet<string>;
  collisionDates: ReadonlySet<string>;
  selectedId: string | null;
  disabled: boolean;
  onSelect: (row: HolidayListEntry) => void;
}) {
  const active = holidays.filter(
    (h) => isActive(h) && h.resolved_date !== null,
  );
  const byMonth: HolidayListEntry[][] = Array.from({ length: 12 }, () => []);
  for (const h of active) {
    const monthIndex = Number(h.resolved_date!.slice(5, 7)) - 1;
    if (monthIndex >= 0 && monthIndex < 12) byMonth[monthIndex]!.push(h);
  }
  for (const bucket of byMonth) {
    bucket.sort((a, b) =>
      (a.resolved_date ?? "").localeCompare(b.resolved_date ?? ""),
    );
  }
  return (
    <div
      className="hol-month-strip"
      role="region"
      aria-label={`${year} 12-month holiday distribution`}
    >
      {shortMonths.map((label, idx) => {
        const items = byMonth[idx] ?? [];
        const hasCollision = items.some(
          (h) =>
            h.resolved_date !== null && collisionDates.has(h.resolved_date),
        );
        const clustered = items.length >= 2;
        return (
          <div
            key={label}
            className={`hol-month-cell${hasCollision ? " is-collision" : clustered ? " is-clustered" : ""}`}
          >
            <span className="hol-month-name">{label}</span>
            {items.map((h) => {
              const setCls =
                h.holiday_set === "a"
                  ? " is-set-a"
                  : h.holiday_set === "b"
                    ? " is-set-b"
                    : "";
              const selCls = h.id === selectedId ? " is-selected" : "";
              const dimCls = !visibleIds.has(h.id) ? " is-dimmed" : "";
              const dayNum = h.resolved_date
                ? Number(h.resolved_date.slice(8, 10))
                : "";
              return (
                <button
                  key={h.id}
                  type="button"
                  disabled={disabled}
                  className={`hol-month-pill${setCls}${selCls}${dimCls}`}
                  aria-current={h.id === selectedId ? "true" : undefined}
                  title={`${h.name} · ${displayFriendlyDate(h.resolved_date!)}`}
                  onClick={() => onSelect(h)}
                >
                  {dayNum ? `${dayNum} ` : ""}
                  {h.name}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function HolidayEquityMatrix({
  year,
  holidays,
  rotation,
  groupCounts,
  onEdit,
}: {
  year: number;
  holidays: readonly HolidayListEntry[];
  rotation: {
    set_a_group: "a" | "b" | "none";
    set_b_group: "a" | "b" | "none";
  };
  groupCounts?: { a: number; b: number; none: number } | undefined;
  onEdit: (row: HolidayListEntry) => void;
}) {
  const years = [year, year + 1, year + 2];
  const swap = (g: "a" | "b" | "none"): "a" | "b" | "none" =>
    g === "a" ? "b" : g === "b" ? "a" : "none";
  const groupFor = (set: HolidaySet, offset: number) => {
    if (set === "none") return "none" as const;
    const base = set === "a" ? rotation.set_a_group : rotation.set_b_group;
    return offset % 2 === 1 ? swap(base) : base;
  };
  const sorted = [...holidays].sort((a, b) =>
    (a.resolved_date ?? "9999").localeCompare(b.resolved_date ?? "9999"),
  );
  return (
    <section
      className="hol-equity-wrap"
      aria-label={`Three-year holiday equity matrix ${year} to ${year + 2}`}
    >
      <div className="table-wrap">
        <table className="data-table hol-equity-table">
          <thead>
            <tr>
              <th scope="col">Holiday</th>
              <th scope="col">Set</th>
              <th scope="col">Coverage</th>
              {years.map((y) => (
                <th key={y} scope="col" className="display">
                  {y}
                </th>
              ))}
              <th scope="col" className="actions">
                <span className="visually-hidden">Edit</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted">
                  No holidays match the current filters.
                </td>
              </tr>
            ) : (
              sorted.map((h) => (
                <tr key={h.id}>
                  <th scope="row">
                    <strong>{h.name}</strong>
                    {h.resolved_date && (
                      <div className="fine-print">
                        {displayFriendlyDate(h.resolved_date)}
                      </div>
                    )}
                  </th>
                  <td>
                    <span
                      className={`tag ${
                        h.holiday_set === "a"
                          ? "tag-set-a"
                          : h.holiday_set === "b"
                            ? "tag-set-b"
                            : "tag-muted"
                      }`}
                    >
                      {h.holiday_set === "none"
                        ? "No set"
                        : `Set ${h.holiday_set.toUpperCase()}`}
                    </span>
                  </td>
                  <td>
                    {h.coverage_behavior === "custom" ? (
                      <span className="tag tag-warn">Custom</span>
                    ) : (
                      <span className="muted">Normal</span>
                    )}
                  </td>
                  {years.map((y, offset) => {
                    const g = groupFor(h.holiday_set, offset);
                    const bench =
                      g === "a"
                        ? groupCounts?.a
                        : g === "b"
                          ? groupCounts?.b
                          : undefined;
                    const iso =
                      offset === 0
                        ? h.resolved_date
                        : resolveHolidayInYear(h, y);
                    const parsed = iso ? parseLocalDate(iso) : null;
                    const dow =
                      parsed && parsed.ok ? localWeekday(parsed.value) : null;
                    const isWeekend = dow === 0 || dow === 6;
                    const dateLabel =
                      parsed && parsed.ok && dow !== null
                        ? `${shortMonths[parsed.value.month - 1]} ${parsed.value.day} (${shortWeekdays[dow]})`
                        : "—";
                    return (
                      <td key={y}>
                        <div className="hol-equity-cell">
                          <span
                            className={`hol-equity-date display${isWeekend ? " is-weekend" : ""}`}
                          >
                            {dateLabel}
                          </span>
                          {g === "none" ? (
                            <span className="muted">Any staff</span>
                          ) : (
                            <span
                              className={`tag ${g === "a" ? "tag-set-a" : "tag-set-b"}`}
                            >
                              Group {groupLabel(g)}
                              {bench !== undefined ? ` (${bench})` : ""}
                            </span>
                          )}
                        </div>
                      </td>
                    );
                  })}
                  <td className="actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      onClick={() => onEdit(h)}
                    >
                      Edit
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
