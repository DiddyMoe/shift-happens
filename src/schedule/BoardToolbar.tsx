import { useMemo } from "react";
import { MenuChevron, Popover } from "../Popover";
import type { AssignmentIssue } from "../lib/validation";
import type { useBoardNavigation } from "./useBoardNavigation";
import type { BoardView, useBoardPreferences } from "./useBoardPreferences";
import type { useBoardRows } from "./useBoardRows";

interface PeriodProps {
  navigation: ReturnType<typeof useBoardNavigation>;
  preferences: ReturnType<typeof useBoardPreferences>;
  gridView: boolean;
}

function PeriodControls({ navigation, preferences, gridView }: PeriodProps) {
  const {
    today,
    todayInRange,
    range,
    shownPage,
    jumpToPage,
    movePage,
    pageOptions,
    setAnchor,
    days,
  } = navigation;
  const { horizon, setHorizon } = preferences;
  if (!range) return null;
  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        disabled={shownPage === 0}
        onClick={() => movePage(-1)}
        aria-label="Previous period"
      >
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M10 3 5 8l5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {range.pages > 1 ? (
        <select
          className="week-select"
          aria-label="Choose date window"
          value={shownPage}
          onChange={(e) => jumpToPage(Number(e.target.value))}
        >
          {pageOptions.map((opt) => (
            <option key={opt.index} value={opt.index}>
              {opt.label}
            </option>
          ))}
        </select>
      ) : (
        <p className="week-label" aria-live="polite">
          {first} to {last}
        </p>
      )}
      <button
        type="button"
        className="btn btn-sm"
        disabled={shownPage >= range.pages - 1}
        onClick={() => movePage(1)}
        aria-label="Next period"
      >
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="m6 3 5 5-5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {todayInRange && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setAnchor(today)}
        >
          Today
        </button>
      )}
      {gridView && (
        <div className="segmented" role="group" aria-label="Board time horizon">
          {(
            [
              ["1w", "1W"],
              ["2w", "2W"],
              ["4w", "4W"],
            ] as const
          ).map(([h, text]) => (
            <button
              key={h}
              type="button"
              aria-pressed={horizon === h}
              onClick={() => setHorizon(h)}
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

interface ToolbarProps extends PeriodProps {
  filters: Omit<ReturnType<typeof useBoardRows>, "rows" | "matchingStaff">;
  compactTools: boolean;
  readOnly: boolean;
  disabled: boolean;
  overlay: { loading: boolean; error: string };
  openInWindow: number;
  issuesInWindow: number;
  issueDetails: ReadonlyMap<string, AssignmentIssue> | undefined;
  cancelSwap: () => void;
  onJumpToNextIssue: ((kind: "error" | "warning") => void) | undefined;
}

export function BoardToolbar({
  navigation,
  preferences,
  filters,
  gridView,
  compactTools,
  readOnly,
  disabled,
  overlay,
  openInWindow,
  issuesInWindow,
  issueDetails,
  cancelSwap,
  onJumpToNextIssue,
}: ToolbarProps) {
  const {
    view,
    setView,
    showOverlay,
    setShowOverlay,
    showLegend,
    setShowLegend,
    density,
    setDensity,
    cardStyle,
    setCardStyle,
  } = preferences;
  const {
    filterText,
    exactStaffId,
    setFilter,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  } = filters;
  // The jump buttons count the entire schedule. Quick filters count visible dates.
  const blockerCount = useMemo(() => {
    let errors = 0;
    for (const value of issueDetails?.values() ?? [])
      if (value.severity === "error") errors++;
    return errors;
  }, [issueDetails]);
  const warningCount = (issueDetails?.size ?? 0) - blockerCount;
  const hasBoardFilters =
    filterText.trim() !== "" || quickFilter !== "all" || hideEmpty;

  const views = [
    ["employees", "By staff"],
    ["positions", "By position"],
    ["handoff", "Day handoff"],
    ["fairness", "Fairness"],
  ] as const;
  function changeView(value: BoardView) {
    cancelSwap();
    if (
      (view === "positions") !== (value === "positions") ||
      (exactStaffId && value !== "employees")
    )
      setFilter("");
    setView(value);
  }
  const keyGuide = (
    <>
      <strong>Board shortcuts</strong>
      <p>
        <kbd>Tab</kbd> or <kbd>Shift+Tab</kbd> enters or leaves the board.
      </p>
      <p>
        <kbd>←</kbd> <kbd>→</kbd> move through shifts and daily coverage in
        reading order. <kbd>↑</kbd> <kbd>↓</kbd> stay on the same day.
      </p>
      <p>
        <kbd>Home</kbd> / <kbd>End</kbd> jump to the first or last control.{" "}
        <kbd>PgUp</kbd> / <kbd>PgDn</kbd> change periods.
      </p>
      <p>
        <kbd>Enter</kbd> opens a shift.
        {!readOnly &&
          " R reassigns, S starts or completes a swap, L toggles the lock and O marks a shift open. Escape cancels a swap."}
      </p>
      <p>
        <kbd>F1</kbd> opens Help.
      </p>
    </>
  );
  const overlayControl = view === "employees" && (
    <button
      type="button"
      className="pill"
      aria-pressed={showOverlay}
      onClick={() => setShowOverlay(!showOverlay)}
      title="Show approved/requested PTO and availability overlays on empty cells"
    >
      {overlay.loading
        ? "Loading availability…"
        : overlay.error
          ? "Availability unavailable"
          : showOverlay
            ? "✓ Availability"
            : "Availability"}
    </button>
  );
  return (
    <div className="board-toolbar">
      <div className="week-pager">
        {view !== "fairness" && (
          <PeriodControls
            navigation={navigation}
            preferences={preferences}
            gridView={gridView}
          />
        )}
        {compactTools && (
          <select
            aria-label="Board view"
            className="board-view-select"
            value={view}
            onChange={(e) => changeView(e.target.value as BoardView)}
          >
            {views.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="board-controls">
        {view !== "handoff" && (
          <input
            type="search"
            className="board-filter-input"
            aria-label={
              view === "positions" ? "Filter positions" : "Filter staff"
            }
            placeholder={
              view === "positions" ? "Filter positions…" : "Filter staff…"
            }
            value={filterText}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
        {gridView && (openInWindow > 0 || quickFilter === "open") && (
          <button
            type="button"
            className="pill"
            aria-pressed={quickFilter === "open"}
            onClick={() =>
              setQuickFilter((prev) => (prev === "open" ? "all" : "open"))
            }
            title="Show only open shifts in this window"
          >
            Open ({openInWindow})
          </button>
        )}
        {gridView && (issuesInWindow > 0 || quickFilter === "issues") && (
          <button
            type="button"
            className="pill"
            aria-pressed={quickFilter === "issues"}
            onClick={() =>
              setQuickFilter((prev) => (prev === "issues" ? "all" : "issues"))
            }
            title={
              issueDetails
                ? "Filter to distinct shifts with findings in these dates. Review issues includes employee and schedule findings too."
                : "Showing all shifts until the rules are checked. Click to clear this filter."
            }
            aria-label={
              issueDetails
                ? `Flagged shifts in view (${issuesInWindow})`
                : "Flagged shifts filter paused until rules are checked"
            }
          >
            {issueDetails
              ? `Flagged in view (${issuesInWindow})`
              : "Flagged (paused)"}
          </button>
        )}
        {view !== "fairness" && onJumpToNextIssue && (
          <>
            {blockerCount > 0 && (
              <button
                type="button"
                className="pill issue-jump is-danger"
                title={`Next blocked shift · ${blockerCount} across the schedule`}
                aria-label={`Next blocked shift · ${blockerCount} across the schedule`}
                disabled={disabled}
                onClick={() => {
                  cancelSwap();
                  onJumpToNextIssue("error");
                }}
              >
                Next blocked shift ›
              </button>
            )}
            {warningCount > 0 && (
              <button
                type="button"
                className="pill issue-jump is-warn"
                title={`Next shift with a warning · ${warningCount} across the schedule`}
                aria-label={`${blockerCount ? "Next shift with a warning" : "Next flagged shift"} · ${warningCount} across the schedule`}
                disabled={disabled}
                onClick={() => {
                  cancelSwap();
                  onJumpToNextIssue("warning");
                }}
              >
                {blockerCount
                  ? "Next shift with a warning"
                  : "Next flagged shift"}{" "}
                ›
              </button>
            )}
          </>
        )}
        {!compactTools && overlayControl}
        {gridView && !compactTools && (
          <Popover
            label="Keys"
            ariaLabel="Board keyboard shortcuts"
            className="btn btn-sm btn-quiet"
            panelLabel="Board keyboard shortcuts"
            panelClassName="board-key-guide"
          >
            {keyGuide}
          </Popover>
        )}
        {gridView && (
          <Popover
            label={
              <>
                View{hideEmpty ? " •" : ""}
                <MenuChevron />
              </>
            }
            ariaLabel="Board view options"
            className="btn btn-sm btn-quiet"
            panelLabel="Board view options"
            panelClassName="board-view-menu"
          >
            <label className="board-view-check">
              <input
                type="checkbox"
                checked={hideEmpty}
                onChange={(e) => setHideEmpty(e.target.checked)}
              />
              <span>Hide unscheduled rows</span>
            </label>
            <label className="board-view-check">
              <input
                type="checkbox"
                checked={density === "compact"}
                onChange={(e) =>
                  setDensity(e.target.checked ? "compact" : "comfortable")
                }
              />
              <span>Compact rows</span>
            </label>
            <label className="board-view-check">
              <input
                type="checkbox"
                checked={showLegend}
                onChange={(e) => setShowLegend(e.target.checked)}
              />
              <span>Show board legend &amp; shortcuts</span>
            </label>
            {compactTools && (
              <>
                {overlayControl}
                <details className="board-key-guide">
                  <summary>Keyboard shortcuts</summary>
                  {keyGuide}
                </details>
              </>
            )}
            <hr className="menu-sep" />
            <div className="board-view-style-row">
              <span className="board-view-style-label">Shift cards</span>
              <div
                className="segmented"
                role="group"
                aria-label="Shift card style"
              >
                <button
                  type="button"
                  aria-pressed={cardStyle === "tinted"}
                  onClick={() => setCardStyle("tinted")}
                >
                  Tinted
                </button>
                <button
                  type="button"
                  aria-pressed={cardStyle === "solid"}
                  onClick={() => setCardStyle("solid")}
                >
                  Solid
                </button>
              </div>
            </div>
          </Popover>
        )}
        {hasBoardFilters && gridView && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => {
              setFilter("");
              setQuickFilter("all");
              setHideEmpty(false);
            }}
          >
            Reset
          </button>
        )}
        {!compactTools && (
          <div className="segmented" role="group" aria-label="Board view">
            {views.map(([value, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => changeView(value)}
              >
                {text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
