import type { RefObject } from "react";
import { MenuChevron, Popover } from "../Popover";
import { displayLocalDate } from "../lib/localDate";
import type { useBoardNavigation } from "./useBoardNavigation";
import type { useBoardPreferences } from "./useBoardPreferences";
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
        // Stays focusable at either end, so focus is not lost there.
        aria-disabled={shownPage === 0}
        onClick={() => shownPage > 0 && movePage(-1)}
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
          {first && last
            ? `${displayLocalDate(first)} – ${displayLocalDate(last)}`
            : first}
        </p>
      )}
      <button
        type="button"
        className="btn btn-sm"
        aria-disabled={shownPage >= range.pages - 1}
        onClick={() => shownPage < range.pages - 1 && movePage(1)}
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
          className="btn btn-sm btn-quiet"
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
              ["6w", "6W"],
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

export interface BrushOption {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

interface ToolbarProps extends PeriodProps {
  filters: Omit<ReturnType<typeof useBoardRows>, "rows" | "matchingStaff">;
  readOnly: boolean;
  overlay: { loading: boolean };
  filterInputRef?: RefObject<HTMLInputElement | null> | undefined;
  brushMode?: string | null | undefined;
  brushOptions?: readonly BrushOption[] | undefined;
  onBrushChange?: ((next: string | null) => void) | undefined;
  benchOpen?: boolean | undefined;
  onToggleBench?: (() => void) | undefined;
  callOffOpen?: boolean | undefined;
  onOpenCallOff?: (() => void) | undefined;
  handoffClockMode?: boolean | undefined;
  onHandoffClockMode?: ((clock: boolean) => void) | undefined;
}

function QuickFillIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M9.2 1.8 3.6 8.8h4.1l-.9 5.4 5.6-7H8.3l.9-5.4Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PanelRightIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="1.8"
        y="2.5"
        width="12.4"
        height="11"
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path d="M10.2 2.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function BoardToolbar({
  navigation,
  preferences,
  filters,
  gridView,
  readOnly,
  overlay,
  filterInputRef,
  brushMode = null,
  brushOptions = [],
  onBrushChange,
  benchOpen = false,
  onToggleBench,
  callOffOpen = false,
  onOpenCallOff,
  handoffClockMode = false,
  onHandoffClockMode,
}: ToolbarProps) {
  const {
    view,
    horizon,
    showOverlay,
    setShowOverlay,
    fatigueLens,
    setFatigueLens,
    showLegend,
    setShowLegend,
    density,
    setDensity,
    cardStyle,
    setCardStyle,
    multiWeekLayout,
    setMultiWeekLayout,
  } = preferences;
  const {
    filterText,
    setFilter,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  } = filters;
  const hasBoardFilters =
    filterText.trim() !== "" || quickFilter !== "all" || hideEmpty;
  const isMultiWeek = horizon === "4w" || horizon === "6w";
  const activeViewOverlays =
    (view === "employees" && fatigueLens ? 1 : 0) +
    (view === "employees" && showOverlay ? 1 : 0);
  const hasViewCustomization =
    activeViewOverlays > 0 || hideEmpty || density === "compact" || showLegend;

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
      </div>

      <div className="board-controls">
        {view === "handoff" && onHandoffClockMode && (
          <div
            className="segmented handoff-mode"
            role="group"
            aria-label="Handoff view mode"
          >
            <button
              type="button"
              aria-pressed={!handoffClockMode}
              onClick={() => onHandoffClockMode(false)}
            >
              24h timeline &amp; scrubber
            </button>
            <button
              type="button"
              aria-pressed={handoffClockMode}
              onClick={() => onHandoffClockMode(true)}
            >
              Cross-schedule clock
            </button>
          </div>
        )}

        {/* Zone 1: Search & actual shift filters */}
        {view !== "handoff" && (
          <input
            ref={filterInputRef}
            type="search"
            className="board-filter-input"
            aria-label={
              view === "positions" ? "Filter positions" : "Filter staff"
            }
            placeholder={
              view === "positions"
                ? "Filter positions… (/)"
                : "Filter staff… (/)"
            }
            value={filterText}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
        {gridView && (
          <div
            className="segmented board-shift-filter"
            role="group"
            aria-label="Filter visible shifts"
          >
            {(
              [
                ["all", "All"],
                ["open", "Open"],
                ["issues", "Flagged"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={quickFilter === val}
                onClick={() => setQuickFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>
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

        {/* Zone 2: Plain-language editing actions (separated from filters) */}
        {((view === "employees" && !readOnly && onBrushChange) ||
          onOpenCallOff) && (
          <>
            <span className="board-tb-sep" aria-hidden="true" />
            {view === "employees" && !readOnly && onBrushChange && (
              <button
                type="button"
                className="btn btn-sm board-tb-btn"
                aria-pressed={brushMode !== null}
                onClick={() =>
                  onBrushChange(
                    brushMode !== null
                      ? null
                      : (brushOptions[0]?.key ?? "__any__"),
                  )
                }
                title="Quick-fill mode (B) — click empty staff cells to assign open shifts fast"
              >
                <QuickFillIcon />
                <span>Quick-fill</span>
              </button>
            )}
            {onOpenCallOff && (
              <button
                type="button"
                className="btn btn-sm board-tb-btn"
                aria-pressed={callOffOpen}
                onClick={onOpenCallOff}
                title="Find compliant replacements for an absent staff member"
              >
                Cover call-off
              </button>
            )}
          </>
        )}

        {/* Zone 3: Calm View overlays/display menu & Free staff side-panel toggle */}
        {(gridView || (view === "employees" && onToggleBench)) && (
          <>
            <span className="board-tb-sep" aria-hidden="true" />
            {gridView && (
              <Popover
                label={
                  <>
                    <span>
                      View
                      {activeViewOverlays > 0
                        ? ` · ${activeViewOverlays} on`
                        : hasViewCustomization
                          ? " •"
                          : ""}
                    </span>
                    <MenuChevron />
                  </>
                }
                ariaLabel="Board view and overlay options"
                className={`btn btn-sm board-tb-btn${activeViewOverlays > 0 ? " has-active-overlay" : ""}`}
                panelLabel="Board view and overlays"
                panelClassName="board-view-menu"
              >
                {view === "employees" && (
                  <>
                    <p className="board-view-section-title">Board overlays</p>
                    <label className="board-view-check">
                      <input
                        type="checkbox"
                        checked={fatigueLens}
                        onChange={(e) => setFatigueLens(e.target.checked)}
                      />
                      <span>
                        <strong>Highlight fatigue risks</strong>
                        <span className="board-view-check-sub">
                          Short rest turnarounds and long work streaks
                        </span>
                      </span>
                    </label>
                    <label
                      className="board-view-check"
                      aria-busy={overlay.loading}
                    >
                      <input
                        type="checkbox"
                        checked={showOverlay}
                        onChange={(e) => setShowOverlay(e.target.checked)}
                      />
                      <span>
                        <strong>Show PTO &amp; availability</strong>
                        <span className="board-view-check-sub">
                          Approved/requested time off on empty cells
                        </span>
                      </span>
                    </label>
                    <hr className="menu-sep" />
                  </>
                )}
                <p className="board-view-section-title">Layout &amp; cards</p>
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
                  <span>Show board legend</span>
                </label>
                <hr className="menu-sep" />
                <div className="board-view-style-row">
                  <span className="board-view-style-label">Shift cards</span>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="Shift card style"
                    data-popover-keep-open="true"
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
                <div
                  className={`board-view-style-row${!isMultiWeek ? " is-inactive-row" : ""}`}
                >
                  <span
                    className="board-view-style-label"
                    title={
                      isMultiWeek
                        ? "Applies immediately to 4W and 6W views"
                        : "Applies when viewing 4W or 6W"
                    }
                  >
                    Multi-week layout
                    {!isMultiWeek && (
                      <span className="board-view-hint"> (4W/6W)</span>
                    )}
                  </span>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="Multi-week board layout"
                    data-popover-keep-open="true"
                  >
                    <button
                      type="button"
                      aria-pressed={multiWeekLayout === "grid"}
                      onClick={() => setMultiWeekLayout("grid")}
                    >
                      Code grid
                    </button>
                    <button
                      type="button"
                      aria-pressed={multiWeekLayout === "overview"}
                      onClick={() => setMultiWeekLayout("overview")}
                    >
                      Pattern
                    </button>
                    <button
                      type="button"
                      aria-pressed={multiWeekLayout === "focus"}
                      onClick={() => setMultiWeekLayout("focus")}
                    >
                      Focus
                    </button>
                  </div>
                </div>
              </Popover>
            )}
            {view === "employees" && onToggleBench && (
              <button
                type="button"
                className="btn btn-sm board-tb-btn"
                aria-pressed={benchOpen}
                onClick={onToggleBench}
                title="Open the Free staff panel to see unscheduled staff for any day (F)"
              >
                <PanelRightIcon />
                <span>Free staff</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
