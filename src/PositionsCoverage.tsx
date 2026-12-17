import { positionRestrictions } from "./components/restrictionTargets";
import { Activity, useId, useState } from "react";
import { useSearchParams } from "react-router";
import { DirtyPageGuard, DirtySwitchDialog, LoadError } from "./RecordControls";
import { RestrictionsPanel } from "./components/RestrictionsPanel";
import { useDraftSwitch } from "./hooks/useDraftSwitch";
import { CoverageTemplates } from "./coverage/CoverageTemplates";
import { PositionsSection } from "./coverage/PositionsSection";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { panelProps, tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { listShiftTemplates } from "./lib/shiftTemplates";
import { listCoverageTemplates, listPositions } from "./lib/positionsCoverage";

type TabKey = "positions" | "coverage" | "restrictions";

export function PositionsCoverage() {
  const edits = useDraftSwitch();
  const [positionDirty, setPositionDirty] = useState(false);
  // A completed save can select its template and refresh the current day.
  // Keep that view in place until its write has settled.
  const [savingCoverage, setSavingCoverage] = useState(false);
  const [params] = useSearchParams();
  const employeeParam = params.get("employee");
  const dateParam = params.get("date");
  const target = employeeParam ? "restrictions" : "coverage";
  const [activeTab, setActiveTab] = useState<TabKey>(target);
  const [seen, setSeen] = useState({ employeeParam, dateParam });
  if (employeeParam !== seen.employeeParam || dateParam !== seen.dateParam) {
    setSeen({ employeeParam, dateParam });
    // Clearing the employee picker leaves the restrictions tab open.
    if (employeeParam || dateParam !== seen.dateParam) setActiveTab(target);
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
  const editSubject =
    activeTab === "restrictions" ? "this restriction" : "daily coverage";
  const switchTab = (tab: TabKey) => {
    if (tab !== activeTab) edits.change(() => setActiveTab(tab));
  };
  const onTabKeyDown = useTablistKeys(
    ["coverage", "positions", "restrictions"] as const,
    activeTab,
    switchTab,
  );
  const tabsId = useId();
  const activePosCount =
    positions.data?.filter((p) => p.archived_at === null).length ?? null;

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard
        dirty={positionDirty || edits.dirty}
        guardSearch={activeTab === "coverage" || edits.dirty}
        subject={
          positionDirty && edits.dirty
            ? `this position and ${editSubject}`
            : edits.dirty
              ? editSubject
              : "this position"
        }
      />
      {edits.pending && (
        <DirtySwitchDialog
          subject={editSubject}
          onCancel={edits.cancel}
          onDiscard={edits.discard}
        />
      )}
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">Positions &amp; coverage</h1>
          <p className="page-lede">
            Manage department roles, daily staffing targets, and staff position
            restrictions.
          </p>
        </div>
      </header>

      <div
        className="tabs"
        role="tablist"
        aria-label="Positions and coverage sections"
        onKeyDown={onTabKeyDown}
      >
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "coverage", `${tabsId}-coverage`)}
          onClick={() => switchTab("coverage")}
        >
          Daily coverage
        </button>
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "positions", `${tabsId}-positions`)}
          disabled={savingCoverage}
          onClick={() => switchTab("positions")}
        >
          Positions{activePosCount !== null ? ` (${activePosCount})` : ""}
        </button>
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "restrictions", `${tabsId}-restrictions`)}
          disabled={savingCoverage}
          onClick={() => switchTab("restrictions")}
        >
          Staff position restrictions
        </button>
      </div>

      <div className="tab-panel" {...panelProps(`${tabsId}-${activeTab}`)}>
        {error && <LoadError message={error} onRetry={refreshSources} />}

        {positions.data && (
          <Activity mode={activeTab === "positions" ? "visible" : "hidden"}>
            <PositionsSection
              formDirty={positionDirty}
              setFormDirty={setPositionDirty}
              positions={positions.data}
              refreshSources={refreshSources}
              positionsPending={positions.loading || !!positions.error}
            />
          </Activity>
        )}
        {activeTab === "restrictions" && (
          <RestrictionsPanel
            edits={edits}
            target={positionRestrictions}
            sourceRefresh={version}
          />
        )}
        {!error &&
          activeTab !== "restrictions" &&
          (!positions.data ||
            (activeTab === "coverage" &&
              (!templates.data || !shifts.data))) && (
            <p className="status-line" role="status">
              Loading positions and coverage…
            </p>
          )}
        {activeTab === "coverage" &&
          positions.data &&
          templates.data &&
          shifts.data && (
            <CoverageTemplates
              key={dateParam}
              edits={edits}
              positions={positions.data}
              saving={savingCoverage}
              onSavingChange={setSavingCoverage}
              templates={templates.data}
              shifts={shifts.data}
              reloadPositions={positions.reload}
              positionsPending={positions.loading || !!positions.error}
              sourceRefresh={version}
              refreshSources={refreshSources}
            />
          )}
      </div>
    </section>
  );
}
