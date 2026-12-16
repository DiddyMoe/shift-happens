import type { RefObject } from "react";
import { MenuChevron, Popover } from "../Popover";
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
          {first} to {last}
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
  overlay: { loading: boolean; error: string };
  filterInputRef?: RefObject<HTMLInputElement | null> | undefined;
  brushMode?: string | null | undefined;
  brushOptions?: readonly BrushOption[] | undefined;
  onBrushChange?: ((next: string | null) => void) | undefined;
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
          " R reassigns, S starts or completes a swap, L toggles the lock, O marks a shift open, B toggles the quick-fill brush, and Ctrl/Shift+Click multi-selects shifts for batch actions. Right-click a shift or staff row for quick actions. Escape cancels."}
      </p>
      <p>
        <kbd>F1</kbd> opens Help.
      </p>
    </>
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
      </div>

      <div className="board-controls">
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
        {view === "employees" && !readOnly && onBrushChange && (
          <button
            type="button"
            className="pill"
            aria-pressed={brushMode !== null}
            onClick={() =>
              onBrushChange(
                brushMode !== null ? null : (brushOptions[0]?.key ?? "__any__"),
              )
            }
            title="Toggle Quick-Fill Stamp Brush (B) — click empty staff cells to fill matching open shifts or add shifts"
          >
            {brushMode !== null ? "✓ Brush" : "Brush"}
          </button>
        )}
        {view === "employees" && (
          <button
            type="button"
            className={`pill${fatigueLens ? " is-fatigue-on" : ""}`}
            aria-pressed={fatigueLens}
            onClick={() => setFatigueLens(!fatigueLens)}
            title="Highlight quick turnarounds, night streaks, and consecutive-day stretches on the board"
          >
            {fatigueLens ? "⚡ Fatigue ✓" : "⚡ Fatigue"}
          </button>
        )}
        {view === "employees" && (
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
        )}
        {gridView && (
          <Popover
            label={
              <>
                Display{hideEmpty || quickFilter !== "all" ? " •" : ""}
                <MenuChevron />
              </>
            }
            ariaLabel="Board display options"
            className="btn btn-sm btn-quiet"
            panelLabel="Board display options"
            panelClassName="board-view-menu"
          >
            <div className="board-view-style-row">
              <span className="board-view-style-label">Show shifts</span>
              <div
                className="segmented"
                role="group"
                aria-label="Filter visible shifts"
                data-popover-keep-open="true"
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
            </div>
            <hr className="menu-sep" />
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
                4W / 6W view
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
            <hr className="menu-sep" />
            <details className="board-key-guide">
              <summary>Keyboard shortcuts</summary>
              {keyGuide}
            </details>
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
      </div>
    </div>
  );
}
