import { useLayoutEffect, useRef, useState } from "react";
import { PrintIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useScheduleChanged } from "../hooks/useScheduleChanged";
import { useAnnouncement } from "../lib/announce";
import {
  buildPrintDto,
  type PagesChoice,
  type PrintLayoutMode,
} from "../lib/exports";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import type { Weekday } from "../lib/ipc";
import type { Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  Diagnostics,
  Failure,
  ScheduleChanged,
  UnsavedNotesNotice,
} from "./OutputNotices";
import { PrintBar } from "./PrintBar";
import {
  PrintPreview,
  type WallPaper,
  type WallPreviewMeta,
  type WallSize,
} from "./PrintPreview";

/** Which of these layouts to show, and the text size of the weekly grid. */
export interface LayoutChoice {
  readonly mode: PrintLayoutMode;
  readonly size: WallSize;
}

/** The longer printouts: a table for each week, a list of shifts, or the full
 * record with notes. They print from the page itself, over several sheets. */
export function PrintLayouts({
  unsavedNotes,
  schedule,
  onReload,
  weekStart,
  choice,
  onChoose,
  pagesPaper,
  onPaper,
  back,
  onExport,
  onBack,
}: {
  schedule: Schedule;
  weekStart: Weekday;
  unsavedNotes: number;
  onReload: () => void;
  choice: LayoutChoice;
  onChoose: (choice: LayoutChoice) => void;
  /** The paper of the wall page and the calendars, which the weekly grid shares. */
  pagesPaper: PagesChoice["paper"];
  onPaper: (paper: PagesChoice["paper"]) => void;
  /** Names the page that `onBack` returns to. */
  back: string;
  onExport: () => void;
  onBack: () => void;
}) {
  const { mode: layoutMode, size } = choice;
  const paper: WallPaper = pagesPaper === "a4" ? "A4" : "Letter";
  const [wallMeta, setWallMeta] = useState<WallPreviewMeta | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | "100" | "125">("fit");
  const [stageWidth, setStageWidth] = useState(960);
  const [activeWeek, setActiveWeek] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStageWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const {
    currentData,
    loading,
    error: notice,
    reload: retry,
  } = useAsyncQuery(
    JSON.stringify([schedule.id, schedule.revision, layoutMode]),
    async () => {
      const result = await buildPrintDto(schedule.id, layoutMode);
      if ("error" in result) return { failure: result.error, snapshot: null };
      if (result.status !== "success")
        throw new Error("The print page could not be loaded.");
      // Keep the DOM bounded even when the desktop response is unexpected.
      if (result.data.rows.length > 10_000)
        throw new Error("The print preview exceeds its row limit.");
      return { failure: null, snapshot: result.data };
    },
  );
  const failure = currentData?.failure;
  const snapshot = currentData?.snapshot ?? null;
  const changed = useScheduleChanged(schedule, snapshot);
  const preview = changed ? null : snapshot;

  // Natural sheet width in CSS px (96px/in + 56px horizontal sheet padding)
  const naturalSheetWidth =
    layoutMode === "wall_grid"
      ? (paper === "A4" ? (297 / 25.4 - 1) * 96 : 10 * 96) + 60
      : 980;
  const effectiveZoom =
    zoomMode === "100"
      ? 1
      : zoomMode === "125"
        ? 1.25
        : Math.max(
            0.55,
            Math.min(1, (stageWidth - 48) / Math.max(1, naturalSheetWidth)),
          );
  const hasWallWarning = Boolean(
    wallMeta &&
    (wallMeta.cramped > 0 || (size === "fit" && wallMeta.spill > 0)),
  );

  const wallSummary =
    wallMeta && preview && layoutMode === "wall_grid"
      ? [
          `${plural(wallMeta.pages, "page")}, ${paper}.`,
          wallMeta.cramped > 0 &&
            `${wallMeta.cramped} staff ${wallMeta.cramped === 1 ? "name wraps" : "names wrap"} onto multiple lines.`,
          size === "fit" &&
            wallMeta.spill > 0 &&
            `${wallMeta.spill} ${wallMeta.spill === 1 ? "week needs" : "weeks need"} extra pages at minimum readable size.`,
        ]
          .filter(Boolean)
          .join(" ")
      : null;
  useAnnouncement(wallSummary);
  useAnnouncement(loading ? "Preparing print preview…" : null);
  useAnnouncement(notice, "assertive");

  function chooseLayout(mode: PrintLayoutMode) {
    if (mode === layoutMode) return;
    onChoose({ ...choice, mode });
    // The next layout opens at its top.
    setActiveWeek(0);
  }

  /** Marks the week that shows the most of itself. A marked week keeps the
   * mark while no other shows more, because a short last week can't reach the
   * top of the preview. */
  function markWeekInView() {
    const stage = stageRef.current;
    if (!stage) return;
    const height = stage.clientHeight;
    const top = stage.getBoundingClientRect().top;
    const shown = [
      ...stage.querySelectorAll<HTMLElement>("[data-wall-week]"),
    ].map((sheet) => {
      const box = sheet.getBoundingClientRect();
      const visible =
        Math.min(box.bottom, top + height) - Math.max(box.top, top);
      // In whole percent, so a part of a pixel makes no difference.
      return Math.round((100 * visible) / Math.min(box.height, height));
    });
    if (!shown.length) return;
    const most = Math.max(...shown);
    setActiveWeek((week) =>
      shown[week] === most ? week : shown.indexOf(most),
    );
  }

  function jumpToWeek(index: number) {
    setActiveWeek(index);
    const target = stageRef.current?.querySelector<HTMLElement>(
      `[data-wall-week="${index}"]`,
    );
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    target?.scrollIntoView({
      behavior: reduce ? "instant" : "smooth",
      block: "start",
    });
  }

  return (
    <>
      <PrintBar
        back={back}
        onBack={onBack}
        title="Print another layout"
        info={
          layoutMode !== "wall_grid"
            ? "Landscape Letter"
            : wallMeta && preview
              ? `${plural(wallMeta.pages, "page")}, landscape ${paper}`
              : `Landscape ${paper}`
        }
      >
        <button type="button" className="btn" onClick={onExport}>
          Excel or PDF file…
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!preview}
          onClick={() => window.print()}
        >
          <PrintIcon />
          Print
        </button>
      </PrintBar>
      <div className="print-studio-grid">
        <aside
          className="print-studio-rail export-controls"
          aria-label="Print layout settings"
        >
          <div className="print-studio-rail-body">
            <div className="print-studio-group">
              <span className="out-config-label">Layout</span>
              <div
                className="segmented print-studio-seg"
                role="group"
                aria-label="Print layout"
              >
                <button
                  type="button"
                  aria-pressed={layoutMode === "wall_grid"}
                  title="Staff copy · One table for each week"
                  onClick={() => chooseLayout("wall_grid")}
                >
                  Weekly grid
                </button>
                <button
                  type="button"
                  aria-pressed={layoutMode === "summary"}
                  title="Compact summary table"
                  onClick={() => chooseLayout("summary")}
                >
                  Summary
                </button>
                <button
                  type="button"
                  aria-pressed={layoutMode === "details"}
                  title="Manager detail · Full shift log"
                  onClick={() => chooseLayout("details")}
                >
                  Full log
                </button>
              </div>
              <p className="fine-print">
                {layoutMode === "wall_grid"
                  ? "Everyone by day, one week on each page, with every shift time written out."
                  : layoutMode === "summary"
                    ? "Compact chronological table of every scheduled shift."
                    : "Complete manager record with schedule notes, shift notes, and IDs."}
              </p>
            </div>

            {layoutMode === "wall_grid" && (
              <>
                <div className="print-studio-group">
                  <span className="out-config-label">Landscape paper</span>
                  <div
                    className="segmented print-studio-seg"
                    role="group"
                    aria-label="Landscape paper"
                  >
                    {(["letter", "a4"] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={pagesPaper === option}
                        onClick={() => onPaper(option)}
                      >
                        {option === "a4" ? "A4" : "Letter"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="print-studio-group">
                  <span className="out-config-label">Text &amp; fit</span>
                  <div
                    className="segmented print-studio-seg"
                    role="group"
                    aria-label="Weekly grid size"
                  >
                    {(
                      [
                        ["standard", "Standard"],
                        ["large", "Larger"],
                        ["fit", "Fit week"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={size === value}
                        onClick={() => onChoose({ ...choice, size: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {wallMeta && preview && (
                  <div className="print-studio-status">
                    <div className="print-studio-status-top">
                      <span
                        className={`tag ${hasWallWarning ? "tag-warn" : "tag-ok"} display`}
                      >
                        {wallMeta.pages}{" "}
                        {wallMeta.pages === 1 ? "page" : "pages"} · {paper}
                      </span>
                      <span className="fine-print">Print at 100%</span>
                    </div>
                    {wallMeta.sparse && (
                      <p className="fine-print">
                        Large roster: each week shows only staff scheduled that
                        week.
                      </p>
                    )}
                    {hasWallWarning && (
                      <div className="notice notice-warn">
                        {wallMeta.cramped > 0 && (
                          <span>
                            {wallMeta.cramped} staff{" "}
                            {wallMeta.cramped === 1
                              ? "name wraps"
                              : "names wrap"}{" "}
                            onto multiple lines.{" "}
                          </span>
                        )}
                        {size === "fit" && wallMeta.spill > 0 && (
                          <span>
                            {wallMeta.spill}{" "}
                            {wallMeta.spill === 1 ? "week needs" : "weeks need"}{" "}
                            extra pages at minimum readable size.
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {layoutMode === "details" && (
              <UnsavedNotesNotice count={unsavedNotes} />
            )}

            {preview && (
              <Diagnostics
                values={preview.diagnostics}
                omitted={preview.omitted_diagnostic_count}
              />
            )}
          </div>
        </aside>

        <div className="print-studio-canvas">
          <div
            ref={stageRef}
            className="print-studio-stage"
            onScrollEnd={markWeekInView}
          >
            {loading && <p className="status-line">Preparing print preview…</p>}
            {changed && <ScheduleChanged onReload={onReload} />}
            {failure && <Failure error={failure} onRetry={retry} />}
            {notice && (
              <div className="notice notice-error export-controls">
                <p>{notice}</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={(event) => {
                    focusNearestHeading(event);
                    retry();
                  }}
                >
                  Try again
                </button>
              </div>
            )}
            {preview && (
              <div
                className="print-studio-zoom-frame"
                style={
                  {
                    "--preview-zoom": String(effectiveZoom),
                  } as React.CSSProperties
                }
              >
                <PrintPreview
                  snapshot={preview}
                  mode={layoutMode}
                  weekStart={weekStart}
                  paper={paper}
                  size={size}
                  previewZoom={effectiveZoom}
                  onWallMetaChange={(meta) => {
                    setWallMeta(meta);
                    // A new zoom, paper or text size moves the weeks.
                    markWeekInView();
                  }}
                />
              </div>
            )}
          </div>

          {preview && (
            <div
              className="print-studio-dock export-controls"
              role="toolbar"
              aria-label="Preview navigation and zoom"
            >
              {layoutMode === "wall_grid" &&
                wallMeta &&
                wallMeta.weekCount > 1 && (
                  <div
                    className="segmented print-studio-weeks"
                    role="group"
                    aria-label="Jump to week"
                  >
                    {Array.from({ length: wallMeta.weekCount }, (_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        aria-pressed={activeWeek === idx}
                        onClick={() => jumpToWeek(idx)}
                      >
                        Wk {idx + 1}
                      </button>
                    ))}
                  </div>
                )}
              <div className="segmented" role="group" aria-label="Preview zoom">
                {(
                  [
                    ["fit", `Fit (${Math.round(effectiveZoom * 100)}%)`],
                    ["100", "100%"],
                    ["125", "125%"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={zoomMode === val}
                    onClick={() => setZoomMode(val)}
                  >
                    {val === "fit" && zoomMode !== "fit" ? "Fit" : lbl}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
