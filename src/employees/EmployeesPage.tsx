import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useBlocker, useLocation, useSearchParams } from "react-router";
import { SearchIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { PeopleTabs } from "../components/PeopleTabs";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { pendingDrafts, useWindowDraft } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { weekSpanLabel } from "../lib/board";
import {
  archiveEmployee,
  deleteEmployee,
  getEmployee,
  listEmployees,
  previewEmploymentDefaults,
  resetEmploymentDefaults,
  type Employee,
  type EmployeeDeletion,
  type ResetPreview,
} from "../lib/employees";
import { getSettings, readCommandResult } from "../lib/ipc";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { listPositions } from "../lib/positionsCoverage";
import { errorText, mutationFeedback } from "../lib/recordFeedback";
import { isActive, type RecordFilter } from "../lib/records";
import { getScheduleDashboard } from "../lib/schedules";
import { listShiftTemplates } from "../lib/shiftTemplates";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { plural } from "../lib/text";
import {
  Confirmation,
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { AddPersonDialog } from "./AddPersonDialog";
import type { Fact } from "./facts";
import { availabilityLabel, minimumDetail } from "./format";
import { PeopleFilterMenu } from "./PeopleFilterMenu";
import {
  countPeople,
  everyone,
  isFiltered,
  countWords,
  matchesPeople,
  type PeopleFilters,
} from "./peopleFilters";
import { PeopleList } from "./PeopleList";
import { deletionSummary, minimumForSchedule } from "./personRules";
import { PersonSheet, type PersonSheetHandle } from "./PersonSheet";
import { RoleMatrix } from "./RoleMatrix";
import { RosterImport } from "./RosterImport";
import { typeWords } from "./sentences";

/** What the `tab` of a link opens on the sheet. */
const linkedFacts: Readonly<Record<string, Fact>> = {
  restrictions: "never",
  eligibility: "works",
};

interface Selection {
  readonly employee: Employee;
  /** A narrow window shows the sheet only once a person was chosen. */
  readonly chosen: boolean;
  readonly opened: Fact | null;
  readonly showShifts: boolean;
}

type Question =
  | { kind: "archive"; employee: Employee }
  | { kind: "delete"; employee: Employee; preview: EmployeeDeletion }
  | { kind: "reset"; preview: ResetPreview };

export function Employees() {
  const [params] = useSearchParams();
  const { key } = useLocation();
  // A new link starts with its own filters and person. So does the same link
  // to a person again, because someone else may be open by then.
  return (
    <People
      key={params.has("employee") ? `${params} ${key}` : params.toString()}
      searchParams={params}
    />
  );
}

function People({ searchParams }: { searchParams: URLSearchParams }) {
  const dashboard = useCommandQuery("schedule", () =>
    getScheduleDashboard(false, true),
  );
  const schedule = dashboard.data?.shown?.schedule ?? null;
  const minutes =
    !dashboard.loading && !dashboard.error
      ? (dashboard.data?.employee_minutes ?? null)
      : null;
  const templates = useCommandQuery("templates", () =>
    listShiftTemplates("all"),
  );
  const positions = useCommandQuery("positions", () => listPositions("all"));
  const settings = useCommandQuery("people-settings", () => getSettings());
  const workweekStart = useMemo(
    () =>
      settings.data
        ? policyFromSettings(settings.data).workweekStart
        : "sunday",
    [settings.data],
  );

  const [view, setView] = useState<"people" | "matrix">("people");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"name" | "shortfall" | "type">("name");
  const [filters, setFilters] = useState<PeopleFilters>(() => {
    const g = searchParams.get("group");
    const holidayGroup =
      g === "a" || g === "b" || g === "none" ? g : everyone.holidayGroup;
    return {
      ...everyone,
      holidayGroup,
      status:
        searchParams.get("show") === "archived" ? "archived" : everyone.status,
    };
  });
  // The role matrix shows active people only, so it never reads a list that
  // can hold none of them, and the status filter waits for the list.
  const inMatrix = view === "matrix";
  const applied = inMatrix ? { ...filters, status: everyone.status } : filters;
  const listFilter: RecordFilter =
    inMatrix && (filters.status === "inactive" || filters.status === "archived")
      ? "current"
      : filters.status;
  const list = useCommandQuery(listFilter, () =>
    listEmployees(listFilter, null, ""),
  );
  const { label } = useMemo(() => staffLabels(list.data ?? []), [list.data]);
  const find = useMemo(
    () => staffSearchIndex(list.data ?? [], label),
    [list.data, label],
  );
  const visible = useMemo(() => {
    const filtered = find(search).filter(
      (person) =>
        (!inMatrix || isActive(person)) && matchesPeople(person, filters),
    );
    if (sortBy === "name") return filtered;
    const typeOrder = { full_time: 0, part_time: 1, prn: 2 };
    return [...filtered].sort((a, b) => {
      if (sortBy === "type") {
        return (
          typeOrder[a.employment_type] - typeOrder[b.employment_type] ||
          label(a.id, a.display_name).localeCompare(label(b.id, b.display_name))
        );
      }
      const gap = (p: Employee) => {
        if (!schedule || !minutes || !isActive(p)) return 0;
        const min = minimumForSchedule(p, schedule);
        if (!min || "shifts" in min) return 0;
        return Math.max(0, min.minutes - (minutes[p.id] ?? 0));
      };
      return (
        gap(b) - gap(a) ||
        label(a.id, a.display_name).localeCompare(label(b.id, b.display_name))
      );
    });
  }, [find, search, filters, inMatrix, sortBy, schedule, minutes, label]);
  const counts = useMemo(() => {
    if (!list.data || list.stale) return null;
    return countPeople(inMatrix ? list.data.filter(isActive) : list.data);
  }, [list.data, list.stale, inMatrix]);
  // A save that finishes after you left and came back shows in the list.
  useOtherScreenChanges(() => {
    list.reload();
    dashboard.reload();
    templates.reload();
    positions.reload();
  });

  const [selection, setSelection] = useState<Selection | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(0);
  const importedNotice =
    imported > 0
      ? `Imported ${plural(imported, "person", "people")}. Check their hours and what they can work before you build a schedule.`
      : "";
  useAnnouncement(importedNotice);
  const [question, setQuestion] = useState<Question | null>(null);
  const mutation = useRecordMutation();
  const { feedback, setFeedback, run } = mutation;
  const [reading, setReading] = useState(false);
  const busy = mutation.busy || reading;

  const sheet = useRef<PersonSheetHandle>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLElement>(null);
  const focusAfterRender = useFocusAfterRender();

  // A fact being changed on the sheet, or a restriction or set schedule.
  const [factDirty, setFactDirty] = useState(false);
  const edits = useDraftSwitch();
  const dirty = factDirty || edits.dirty;
  const selectedId = selection?.employee.id ?? null;
  const selectedName = selection
    ? label(selection.employee.id, selection.employee.display_name)
    : "";
  useWindowDraft(
    dirty,
    edits.dirty
      ? `a restriction or set schedule for ${selectedName}`
      : `the details of ${selectedName}`,
  );
  /** What waits for an answer about unsaved edits. */
  const [held, setHeld] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !!pendingDrafts() &&
      (currentLocation.pathname !== nextLocation.pathname ||
        nextLocation.search !== currentLocation.search ||
        // The same link to a person again replaces the sheet too.
        new URLSearchParams(nextLocation.search).has("employee")),
  );
  const blocked = blocker.state === "blocked";

  function leave(action: () => void) {
    if (dirty) setHeld(() => action);
    else action();
  }
  function stay() {
    setHeld(null);
    blocker.reset?.();
  }
  function discard() {
    const action = held;
    setHeld(null);
    if (blocked) {
      blocker.proceed();
      return;
    }
    sheet.current?.reset();
    action?.();
  }
  async function saveAndContinue() {
    const action = held;
    setSaving(true);
    const saved = await sheet.current?.save();
    setSaving(false);
    if (!saved) stay();
    else if (blocked) blocker.proceed();
    else {
      setHeld(null);
      action?.();
    }
  }

  // Follow `?employee=<id>&tab=restrictions` from other screens once. A later
  // filter change must never replace an open edit.
  const [linkedId, setLinkedId] = useState(searchParams.get("employee"));
  const [started, setStarted] = useState(false);
  if (!started && list.data && !list.loading && !list.error && !list.stale) {
    const tab = searchParams.get("tab");
    const found = linkedId
      ? list.data.find((person) => person.id === linkedId)
      : (list.data.find(isActive) ?? list.data[0]);
    // A link does not always know whether its person is archived, so look
    // through everyone before saying they are gone.
    if (linkedId && !found && filters.status !== "all")
      setFilters((now) => ({ ...now, status: "all" }));
    else {
      setStarted(true);
      setLinkedId(null);
      if (found)
        setSelection({
          employee: found,
          chosen: linkedId !== null,
          opened: (linkedId && tab && linkedFacts[tab]) || null,
          showShifts: linkedId !== null && tab === "schedule",
        });
      else if (linkedId)
        setFeedback({
          failed: true,
          stale: false,
          message:
            "The linked person is no longer in the staff list. Choose someone else.",
        });
    }
  }
  // A link followed on this page itself builds the page again, which takes
  // away whatever had focus.
  const linked = searchParams.has("employee");
  useEffect(() => {
    if (started && linked && document.activeElement === document.body)
      (heading.current ?? pageHeading.current)?.focus({ preventScroll: true });
  }, [started, linked]);
  // Role matrix saves land in the list. A sheet without edits follows them.
  const latest =
    selection && !dirty
      ? list.data?.find((person) => person.id === selection.employee.id)
      : undefined;
  if (selection && latest && latest.revision > selection.employee.revision)
    setSelection({ ...selection, employee: latest });

  function open(employee: Employee) {
    setSelection({ employee, chosen: true, opened: null, showShifts: false });
    setFeedback(null);
  }
  function choose(employee: Employee) {
    if (employee.id === selectedId) {
      setSelection((now) => now && { ...now, chosen: true });
      focusAfterRender(() => heading.current, true);
      return;
    }
    leave(() => {
      open(employee);
      // A narrow window swaps the list for the sheet.
      focusAfterRender(() => heading.current, true);
    });
  }
  // Stable, so typing in the search box draws only the rows that change.
  const chooseLatest = useRef(choose);
  useEffect(() => {
    chooseLatest.current = choose;
  });
  const onChoose = useCallback(
    (employee: Employee) => chooseLatest.current(employee),
    [],
  );
  const show = useCallback((employee: Employee) => {
    setSelection((now) =>
      now?.employee.id === employee.id ? { ...now, employee } : now,
    );
  }, []);
  function update(employee: Employee) {
    show(employee);
    list.reload();
  }
  function back() {
    setSelection((now) => now && { ...now, chosen: false });
    focusAfterRender(
      () =>
        pane.current?.querySelector<HTMLElement>(".people-row[aria-current]") ??
        searchBox.current,
    );
  }
  function clearFilters() {
    setSearch("");
    setFilters(everyone);
  }
  function openMatrix() {
    leave(() => {
      setFeedback(null);
      // The sheet is built again on the way back and would open the same fact.
      setSelection((now) => now && { ...now, opened: null, showShifts: false });
      setView("matrix");
      focusAfterRender(() => pageHeading.current);
    });
  }

  // The ⋯ menu closes before its choice runs and gives focus back to its
  // button, which is disabled while the action runs. If focus was lost, return
  // it there, or to the person's name when the button is gone.
  function recoverFocus() {
    focusAfterRender(() => {
      const button = pressed.current;
      if (!button?.checkVisibility() || button.matches(":disabled"))
        return heading.current;
      // A failed action has just scrolled its error into view.
      button.focus({ preventScroll: true });
      return null;
    }, true);
  }
  function closeQuestion() {
    setQuestion(null);
    recoverFocus();
  }
  async function read(action: () => Promise<void>) {
    const active = document.activeElement;
    pressed.current = active instanceof HTMLElement ? active : null;
    setReading(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setFeedback({ message: errorText(error), stale: false, failed: true });
    } finally {
      setReading(false);
      recoverFocus();
    }
  }
  function reloadPerson() {
    if (!selectedId) return;
    void read(async () => {
      update(readCommandResult(await getEmployee(selectedId)));
      setFeedback({
        message: "Loaded the latest saved version.",
        stale: false,
        failed: false,
      });
    });
  }
  function askReset(employee: Employee) {
    void read(async () => {
      const result = await previewEmploymentDefaults(employee);
      if (result.status === "success" || result.status === "no_change")
        setQuestion({ kind: "reset", preview: result.data });
      else mutationFeedback(result, undefined, setFeedback, "");
    });
  }
  function askDelete(employee: Employee) {
    void read(async () => {
      const result = await deleteEmployee(employee, false);
      if (result.status === "requires_confirmation")
        setQuestion({ kind: "delete", employee, preview: result.data });
      else mutationFeedback(result, undefined, setFeedback, "");
    });
  }
  function reset(preview: ResetPreview) {
    void run(() => resetEmploymentDefaults(preview), {
      success: `Reset to ${typeWords[preview.employment_type]} defaults.`,
      onSuccess: (saved) => {
        sheet.current?.reset();
        update(saved);
        closeQuestion();
      },
      onFailure: closeQuestion,
    });
  }
  function archive(employee: Employee) {
    void run(() => archiveEmployee(employee), {
      success: "Employee archived.",
      onSuccess: (saved) => {
        sheet.current?.reset();
        update(saved);
        setQuestion(null);
        focusAfterRender(() => heading.current);
      },
      onFailure: closeQuestion,
    });
  }
  function remove(employee: Employee) {
    void run(() => deleteEmployee(employee, true), {
      success: `${employee.display_name} deleted.`,
      onSuccess: () => {
        setQuestion(null);
        setSelection(null);
        focusAfterRender(() => addButton.current);
        list.reload();
      },
      onFailure: closeQuestion,
    });
  }

  const notice = (
    <RecordFeedback
      feedback={feedback}
      busy={busy}
      onReload={reloadPerson}
      reloadLabel="Load the latest version"
    />
  );
  const importNotice = importedNotice && (
    <div className="notice notice-success">
      <p>{importedNotice}</p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          setImported(0);
          focusAfterRender(() => searchBox.current);
        }}
      >
        Dismiss
      </button>
    </div>
  );
  const finder = (
    <PeopleSearch box={searchBox} value={search} onChange={setSearch} />
  );
  const filterMenu = (
    <PeopleFilterMenu
      filters={applied}
      counts={counts}
      disabled={busy}
      activeOnly={inMatrix}
      showHolidayGroup={inMatrix}
      onChange={(next) =>
        setFilters(inMatrix ? { ...next, status: filters.status } : next)
      }
    />
  );
  const narrowed = search.trim() !== "" || isFiltered(applied);
  const status = (
    <p className="people-count">
      <span role="status">
        {counts &&
          (narrowed || counts.total > 0) &&
          countWords(visible.length, counts, applied.status)}
      </span>
      {narrowed && (
        <button
          type="button"
          className="btn-link"
          onClick={() => {
            clearFilters();
            focusAfterRender(() => searchBox.current);
          }}
        >
          Clear filters
        </button>
      )}
    </p>
  );
  const listError = list.error && (
    <LoadError
      message={`The staff list couldn’t be loaded. ${list.error}`}
      onRetry={list.reload}
    />
  );

  return (
    <section
      aria-labelledby="page-title"
      className={view === "matrix" ? "page people-matrix" : "people"}
    >
      {view === "matrix" ? (
        <>
          <header className="view-head">
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setView("people");
                focusAfterRender(() => pageHeading.current);
              }}
            >
              ← People
            </button>
            <h1 id="page-title" ref={pageHeading} tabIndex={-1}>
              Who can work what
            </h1>
            <span className="push" />
            {finder}
            {filterMenu}
          </header>
          {status}
          {listError}
          {list.data !== null && !list.stale ? (
            <RoleMatrix
              employees={visible}
              allEmployees={list.data}
              label={label}
              onSelectEmployee={(employee) => {
                setView("people");
                // The table shows active people whatever the status filter
                // says, and the list beside the sheet has to hold this one.
                setFilters((now) => ({ ...now, status: listFilter }));
                open(employee);
                focusAfterRender(() => heading.current);
              }}
              onEmployeesChanged={list.reload}
              reloading={list.loading}
            />
          ) : (
            list.loading && <LoadingLine text="Loading people…" />
          )}
        </>
      ) : (
        <div
          className={`people-panes${selection && (selection.chosen || dirty) ? " has-person" : ""}`}
        >
          <div className="people-pane" ref={pane}>
            <div className="people-top">
              <h1
                id="page-title"
                ref={pageHeading}
                tabIndex={-1}
                className="visually-hidden"
              >
                People
              </h1>
              <PeopleTabs />
              <span className="push" />
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={busy}
                onClick={openMatrix}
              >
                Who can work what
              </button>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={busy}
                onClick={() =>
                  leave(() => {
                    setImported(0);
                    setImporting(true);
                  })
                }
              >
                Import…
              </button>
              <button
                ref={addButton}
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => leave(() => setAdding(true))}
              >
                Add
              </button>
            </div>
            <div className="people-controls">
              {finder}
              {filterMenu}
              <label className="people-sort">
                <span className="visually-hidden">Sort people by</span>
                <select
                  aria-label="Sort people by"
                  value={sortBy}
                  disabled={busy}
                  onChange={(e) =>
                    setSortBy(e.target.value as "name" | "shortfall" | "type")
                  }
                >
                  <option value="name">Sort: Name</option>
                  <option value="shortfall">Sort: Hours short</option>
                  <option value="type">Sort: Type</option>
                </select>
              </label>
            </div>
            <div className="people-meta-row">
              {counts && counts.total > 0 && (
                <div
                  className="pill-row people-group-pills"
                  role="group"
                  aria-label="Filter by holiday group"
                >
                  {(
                    [
                      ["all", "All", counts.total],
                      ["a", "Grp A", counts.groupA],
                      ["b", "Grp B", counts.groupB],
                      ["none", "None", counts.groupNone],
                    ] as const
                  ).map(([val, text, n]) => (
                    <button
                      key={val}
                      type="button"
                      className="pill"
                      aria-pressed={filters.holidayGroup === val}
                      disabled={busy}
                      onClick={() =>
                        setFilters((now) => ({ ...now, holidayGroup: val }))
                      }
                    >
                      {text} ({n})
                    </button>
                  ))}
                </div>
              )}
              {status}
            </div>
            {importNotice}
            {!selection && notice}
            {listError}
            {dashboard.error && (
              <LoadError
                message={`Hours aren’t shown. ${dashboard.error}`}
                onRetry={dashboard.reload}
              />
            )}
            {list.data === null || list.stale ? (
              list.loading && <LoadingLine text="Loading people…" />
            ) : visible.length > 0 ? (
              <PeopleList
                people={visible}
                label={label}
                selectedId={selectedId}
                schedule={schedule}
                span={
                  schedule
                    ? weekSpanLabel(schedule.start_date, schedule.end_date)
                    : ""
                }
                minutes={minutes}
                disabled={busy}
                onChoose={onChoose}
              />
            ) : (
              <p className="people-none">
                {narrowed
                  ? "Nobody matches."
                  : "Nobody here yet. Add people one by one, or import a roster."}
              </p>
            )}
          </div>
          <div className="people-sheet">
            {selection ? (
              <PersonSheet
                key={selection.employee.id}
                ref={sheet}
                employee={selection.employee}
                label={selectedName}
                headingRef={heading}
                schedule={dashboard.data ? schedule : undefined}
                minutes={minutes ? (minutes[selection.employee.id] ?? 0) : null}
                templates={templates}
                positions={positions}
                workweekStart={workweekStart}
                opened={selection.opened}
                showShifts={selection.showShifts}
                edits={edits}
                busy={busy}
                notice={notice}
                menu={
                  <PersonMenu
                    employee={selection.employee}
                    onReset={() => askReset(selection.employee)}
                    onArchive={() => {
                      pressed.current =
                        document.activeElement instanceof HTMLElement
                          ? document.activeElement
                          : null;
                      setQuestion({
                        kind: "archive",
                        employee: selection.employee,
                      });
                    }}
                    onDelete={() => askDelete(selection.employee)}
                  />
                }
                onDirtyChange={setFactDirty}
                onLeave={leave}
                onEmployee={update}
                onBack={back}
              />
            ) : (
              started &&
              counts !== null &&
              counts.total > 0 && (
                <p className="people-none">Choose someone from the list.</p>
              )
            )}
          </div>
        </div>
      )}
      {adding && (
        <AddPersonDialog
          onClose={() => setAdding(false)}
          onAdded={(employee) => {
            setAdding(false);
            clearFilters();
            open(employee);
            list.reload();
            focusAfterRender(() => heading.current);
          }}
        />
      )}
      {importing && (
        <RosterImport
          onClose={() => setImporting(false)}
          onSaved={(count) => {
            setImporting(false);
            setImported(count);
            clearFilters();
            list.reload();
          }}
        />
      )}
      {question && (
        <PersonQuestion
          question={question}
          name={label(
            question.kind === "reset"
              ? (selectedId ?? "")
              : question.employee.id,
            selection?.employee.display_name ?? "",
          )}
          dirty={dirty}
          busy={busy}
          onArchive={archive}
          onDelete={remove}
          onReset={reset}
          onCancel={closeQuestion}
        />
      )}
      {edits.pending && (
        <DirtySwitchDialog
          subject={`a restriction or set schedule for ${selectedName}`}
          onCancel={edits.cancel}
          onDiscard={edits.discard}
        />
      )}
      {(blocked || held) && (
        <DirtySwitchDialog
          subject={blocked ? pendingDrafts() : selectedName}
          busy={saving}
          onSaveAndContinue={
            factDirty && !edits.dirty && !adding && !importing
              ? () => void saveAndContinue()
              : undefined
          }
          onDiscard={discard}
          onCancel={stay}
        />
      )}
    </section>
  );
}

function PeopleSearch({
  box,
  value,
  onChange,
}: {
  box: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (text: string) => void;
}) {
  return (
    <label className="people-search">
      <SearchIcon />
      <span className="visually-hidden">Find a name</span>
      <input
        ref={box}
        type="search"
        placeholder="Find a name"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function PersonMenu({
  employee,
  onReset,
  onArchive,
  onDelete,
}: {
  employee: Employee;
  onReset: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      {employee.archived_at === null && (
        <>
          <button type="button" className="menu-item" onClick={onReset}>
            Reset to {typeWords[employee.employment_type]} defaults…
          </button>
          <button type="button" className="menu-item" onClick={onArchive}>
            Archive…
          </button>
          <hr className="menu-sep" />
        </>
      )}
      <button type="button" className="menu-item is-danger" onClick={onDelete}>
        Delete…
      </button>
    </>
  );
}

function PersonQuestion({
  question,
  name,
  dirty,
  busy,
  onArchive,
  onDelete,
  onReset,
  onCancel,
}: {
  question: Question;
  name: string;
  dirty: boolean;
  busy: boolean;
  onArchive: (employee: Employee) => void;
  onDelete: (employee: Employee) => void;
  onReset: (preview: ResetPreview) => void;
  onCancel: () => void;
}) {
  switch (question.kind) {
    case "archive":
      return (
        <Confirmation
          title={`Archive ${name}?`}
          confirmLabel="Archive"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => onArchive(question.employee)}
          onCancel={onCancel}
        >
          {dirty && <p>This also discards your unsaved change to them.</p>}
          <p>
            {question.employee.display_name} won&rsquo;t be available for new
            schedules. Archiving can&rsquo;t be undone. Past schedules keep
            their copy.
          </p>
        </Confirmation>
      );
    case "delete":
      return (
        <Confirmation
          title={`Delete ${name}?`}
          confirmLabel="Delete person"
          busyLabel="Deleting…"
          danger
          busy={busy}
          onConfirm={() => onDelete(question.employee)}
          onCancel={onCancel}
        >
          <p>{deletionSummary(question.preview)}</p>
        </Confirmation>
      );
    case "reset": {
      const { before, after, employment_type } = question.preview;
      return (
        <Confirmation
          title={`Reset ${name} to ${typeWords[employment_type]} defaults?`}
          confirmLabel="Reset"
          busyLabel="Resetting…"
          busy={busy}
          onConfirm={() => onReset(question.preview)}
          onCancel={onCancel}
        >
          <dl className="facts emp-reset-facts">
            <div>
              <dt>Current minimum</dt>
              <dd>{minimumDetail(before)}</dd>
            </div>
            <div>
              <dt>New minimum</dt>
              <dd>{minimumDetail(after)}</dd>
            </div>
            <div>
              <dt>Current availability rule</dt>
              <dd>
                {availabilityLabel(before.requires_explicit_availability)}
              </dd>
            </div>
            <div>
              <dt>New availability rule</dt>
              <dd>{availabilityLabel(after.requires_explicit_availability)}</dd>
            </div>
          </dl>
          <p>
            Only the minimum and the availability rule change.
            {dirty && " Your unsaved change to them is discarded."}
          </p>
        </Confirmation>
      );
    }
  }
}
