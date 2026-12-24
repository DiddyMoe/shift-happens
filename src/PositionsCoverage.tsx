import { positionRestrictions } from "./components/restrictionTargets";
import { Activity, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { MenuChevron, Popover } from "./Popover";
import { DirtyPageGuard, DirtySwitchDialog, LoadError } from "./RecordControls";
import { RestrictionsPanel } from "./components/RestrictionsPanel";
import { useDraftSwitch } from "./hooks/useDraftSwitch";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useAnnouncement } from "./lib/announce";
import { routeByKey } from "./lib/appManifest";
import { useLayoutPreference } from "./lib/layout";
import { CoverageTemplates } from "./coverage/CoverageTemplates";
import { DateCoverage } from "./coverage/DateCoverage";
import { PositionsSection } from "./coverage/PositionsSection";
import { WeeklyNeeds } from "./coverage/WeeklyNeeds";
import { useWeeklyNeeds } from "./coverage/useWeeklyNeeds";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { listShiftTemplates } from "./lib/shiftTemplates";
import { listCoverageTemplates, listPositions } from "./lib/positionsCoverage";

/** The week, and the rarer things reached from it. */
type View = "week" | "date" | "plans" | "positions" | "restrictions";

const titles: Record<Exclude<View, "week">, string> = {
  date: "Change one date",
  plans: "Coverage plans and holidays",
  positions: "Positions",
  restrictions: "Who can't work a position",
};
const intros: Record<Exclude<View, "week">, string> = {
  date: "Ask for more or fewer people on a single date.",
  plans: "Other plans for a weekday, and the ones holidays use.",
  positions: "Names, codes and the order on the board.",
  restrictions: "Keep someone off a position.",
};
/** What the open view's unsaved changes are to, for the question before leaving. */
const subjects: Record<View, string> = {
  week: "",
  date: "the numbers for one date",
  plans: "this coverage plan",
  positions: "",
  restrictions: "this restriction",
};

export function PositionsCoverage() {
  const edits = useDraftSwitch();
  const [positionDirty, setPositionDirty] = useState(false);
  // A completed save can select its template and refresh the current day.
  // Keep that view in place until its write has settled.
  const [savingCoverage, setSavingCoverage] = useState(false);
  const classic = useLayoutPreference() === "classic";
  const [params, setParams] = useSearchParams();
  const employeeParam = params.get("employee");
  const dateParam = params.get("date");
  /** "holiday" opens the plans that holidays use. */
  const plansParam = params.get("plans");
  const linked: View = employeeParam
    ? "restrictions"
    : dateParam
      ? "date"
      : plansParam
        ? "plans"
        : "week";
  const [view, setView] = useState<View>(linked);
  const [seen, setSeen] = useState({ employeeParam, dateParam, plansParam });
  const otherView =
    dateParam !== seen.dateParam || plansParam !== seen.plansParam;
  if (employeeParam !== seen.employeeParam || otherView) {
    setSeen({ employeeParam, dateParam, plansParam });
    // Clearing the employee picker leaves the restrictions open.
    if (employeeParam || otherView) setView(linked);
  }
  // Changes to linked records invalidate the coverage views together.
  const [version, setVersion] = useState(0);
  const key = String(version);
  const positions = useCommandQuery(key, () => listPositions());
  const templates = useCommandQuery(key, () => listCoverageTemplates());
  const shifts = useCommandQuery(key, () => listShiftTemplates("all"));
  const error = positions.error || templates.error || shifts.error;
  const refreshSources = () => setVersion((v) => v + 1);
  useOtherScreenChanges(refreshSources);
  // Held here, so numbers changed in the week outlast a look at another view.
  const needs = useWeeklyNeeds({ templates: templates.data, version });
  const weekDirty = needs.changed.size > 0;
  const loading =
    !error &&
    (view === "week"
      ? !positions.data || !shifts.data || (!needs.week && !needs.error)
      : view === "plans"
        ? !positions.data || !shifts.data || !templates.data
        : view === "positions" && !positions.data);
  const loadingText =
    view === "week" ? "Reading the week…" : `Reading ${view}…`;
  useAnnouncement(loading ? loadingText : null);

  const focusAfterRender = useFocusAfterRender();
  function open(next: View) {
    if (savingCoverage || needs.saving) return;
    edits.change(() => {
      setView(next);
      focusAfterRender(() => document.getElementById("page-title"));
    });
  }
  // Leaves the date, person or plans of a link behind, so the link works again.
  // Discarded edits count as unsaved until their view has left the screen.
  useEffect(() => {
    if (view === "week" && params.size && !edits.dirty)
      setParams({}, { replace: true });
  }, [view, params, edits.dirty, setParams]);
  const unsaved = [
    weekDirty && "the week's numbers",
    positionDirty && "this position",
    edits.dirty && subjects[view],
  ].filter((subject) => !!subject);
  const loadError = error && (
    <LoadError message={error} onRetry={refreshSources} />
  );

  return (
    <section
      className={`page wn-page${view === "week" ? "" : " is-form"}`}
      aria-labelledby="page-title"
    >
      <DirtyPageGuard
        dirty={unsaved.length > 0}
        guardSearch={edits.dirty}
        subject={unsaved.join(" and ")}
      />
      {edits.pending && (
        <DirtySwitchDialog
          subject={subjects[view]}
          onCancel={edits.cancel}
          onDiscard={edits.discard}
        />
      )}
      {view === "week" ? (
        <WeeklyNeeds
          needs={needs}
          positions={positions.data}
          shifts={shifts.data}
          version={version}
          refreshSources={refreshSources}
          start={
            !classic && (
              <Link className="btn" to={routeByKey.shift_templates.path}>
                <span aria-hidden="true">‹</span> Setup
              </Link>
            )
          }
          actions={
            <>
              <Popover
                label={
                  <>
                    More <MenuChevron />
                  </>
                }
                panelLabel="More about coverage"
                panelClassName="menu"
              >
                {(["positions", "plans", "restrictions"] as const).map(
                  (item) => (
                    <button
                      key={item}
                      type="button"
                      className="menu-item"
                      aria-disabled={needs.saving}
                      onClick={() => open(item)}
                    >
                      <span className="menu-item-label">{titles[item]}</span>
                    </button>
                  ),
                )}
              </Popover>
              <button
                type="button"
                className="btn"
                aria-disabled={needs.saving}
                onClick={() => open("date")}
              >
                {titles.date}
              </button>
            </>
          }
        >
          {loadError}
          {loading && <p className="status-line">{loadingText}</p>}
        </WeeklyNeeds>
      ) : (
        <>
          <header className="view-head wn-head">
            <button
              type="button"
              className="btn"
              aria-disabled={savingCoverage}
              onClick={() => open("week")}
            >
              <span aria-hidden="true">‹</span> Weekly needs
            </button>
            <h1 id="page-title" tabIndex={-1}>
              {titles[view]}
            </h1>
            <p>{intros[view]}</p>
          </header>
          {loadError}
          {loading && <p className="status-line">{loadingText}</p>}
        </>
      )}
      {positions.data && (
        <Activity mode={view === "positions" ? "visible" : "hidden"}>
          <PositionsSection
            formDirty={positionDirty}
            setFormDirty={setPositionDirty}
            positions={positions.data}
            refreshSources={refreshSources}
            positionsPending={positions.loading || !!positions.error}
          />
        </Activity>
      )}
      {view === "restrictions" && (
        <RestrictionsPanel
          edits={edits}
          target={positionRestrictions}
          sourceRefresh={version}
        />
      )}
      {view === "date" && (
        <DateCoverage
          key={dateParam}
          initialDate={dateParam}
          edits={edits}
          onSavingChange={setSavingCoverage}
        />
      )}
      {view === "plans" && positions.data && templates.data && shifts.data && (
        <CoverageTemplates
          key={plansParam}
          initialDay={plansParam === "holiday" ? "holiday_custom" : "monday"}
          edits={edits}
          positions={positions.data}
          saving={savingCoverage}
          onSavingChange={setSavingCoverage}
          onItemsSaved={needs.reload}
          templates={templates.data}
          shifts={shifts.data}
          sourceRefresh={version}
          refreshSources={refreshSources}
        />
      )}
    </section>
  );
}
