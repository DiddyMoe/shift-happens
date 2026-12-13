import { Activity, useState } from "react";
import { useSearchParams } from "react-router";
import { LoadError } from "./RecordControls";
import {
  RestrictionsPanel,
  type RestrictionTarget,
  type RestrictionValues,
} from "./components/RestrictionsPanel";
import { CoverageTemplates } from "./coverage/CoverageTemplates";
import { PositionsSection } from "./coverage/PositionsSection";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { useTablistKeys } from "./hooks/useTablistKeys";
import { listShiftTemplates } from "./lib/shiftTemplates";
import {
  archivePositionRestriction,
  createPositionRestriction,
  listCoverageTemplates,
  listPositionRestrictions,
  listPositions,
  updatePositionRestriction,
  type Position,
  type PositionRestriction,
  type PositionRestrictionData,
} from "./lib/positionsCoverage";

const restrictionData = (v: RestrictionValues): PositionRestrictionData => ({
  shift_position_id: v.targetId,
  restriction_type: "cannot_work",
  active_status: v.active_status,
  notes: v.notes,
});
const positionRestrictions: RestrictionTarget<Position, PositionRestriction> = {
  noun: "position",
  sectionId: "position-restrictions",
  listTargets: () => listPositions("all"),
  list: listPositionRestrictions,
  create: (employeeId, values) =>
    createPositionRestriction(employeeId, restrictionData(values)),
  update: (row, values) =>
    updatePositionRestriction(row, restrictionData(values)),
  archive: archivePositionRestriction,
  targetOf: (row) => row.shift_position_id,
};

type TabKey = "positions" | "coverage" | "restrictions";

export function PositionsCoverage() {
  const [params] = useSearchParams();
  const employeeParam = params.get("employee");
  const [activeTab, setActiveTab] = useState<TabKey>(() =>
    employeeParam ? "restrictions" : "coverage",
  );
  const [seenEmployee, setSeenEmployee] = useState(employeeParam);
  if (employeeParam !== seenEmployee) {
    setSeenEmployee(employeeParam);
    if (employeeParam) setActiveTab("restrictions");
  }
  // Bumped after each change here, so every tab works from fresh records.
  const [version, setVersion] = useState(0);
  const key = String(version);
  const positions = useCommandQuery(key, () => listPositions());
  const templates = useCommandQuery(key, () => listCoverageTemplates());
  const shifts = useCommandQuery(key, () => listShiftTemplates("all"));
  const error = positions.error || templates.error || shifts.error;
  const refreshSources = () => setVersion((v) => v + 1);
  useOtherScreenChanges(refreshSources);
  const onTabKeyDown = useTablistKeys(
    ["coverage", "positions", "restrictions"] as const,
    activeTab,
    setActiveTab,
  );
  const activePosCount =
    positions.data?.filter((p) => p.archived_at === null).length ?? null;

  return (
    <section
      className={`page${activeTab === "coverage" ? " page-wide" : ""}`}
      aria-labelledby="page-title"
    >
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
          role="tab"
          className="tab"
          aria-selected={activeTab === "coverage"}
          onClick={() => setActiveTab("coverage")}
        >
          Daily coverage
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={activeTab === "positions"}
          onClick={() => setActiveTab("positions")}
        >
          Positions{activePosCount !== null ? ` (${activePosCount})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={activeTab === "restrictions"}
          onClick={() => setActiveTab("restrictions")}
        >
          Staff position restrictions
        </button>
      </div>

      {error && <LoadError message={error} onRetry={refreshSources} />}

      {positions.data && (
        <Activity mode={activeTab === "positions" ? "visible" : "hidden"}>
          <PositionsSection
            positions={positions.data}
            refreshSources={refreshSources}
          />
        </Activity>
      )}
      {activeTab === "restrictions" && (
        <RestrictionsPanel
          target={positionRestrictions}
          sourceRefresh={version}
        />
      )}
      {!error &&
        activeTab !== "restrictions" &&
        (!positions.data ||
          (activeTab === "coverage" && (!templates.data || !shifts.data))) && (
          <p className="status-line" role="status">
            Loading positions and coverage…
          </p>
        )}
      {activeTab === "coverage" &&
        positions.data &&
        templates.data &&
        shifts.data && (
          <CoverageTemplates
            positions={positions.data}
            templates={templates.data}
            shifts={shifts.data}
            sourceRefresh={version}
            refreshSources={refreshSources}
          />
        )}
    </section>
  );
}
