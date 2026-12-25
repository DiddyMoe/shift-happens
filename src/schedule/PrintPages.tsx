import { useState, type ReactNode } from "react";
import { CopyPath } from "../components/CopyPath";
import { PeriodSwitch } from "../components/PeriodSwitch";
import { PrintIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { useFileSave } from "../hooks/useFileSave";
import { useScheduleChanged } from "../hooks/useScheduleChanged";
import { useAnnouncement } from "../lib/announce";
import {
  buildPrintPages,
  chooseExportDestination,
  exportPages,
  type ExportFile,
  type PagesChoice,
  type PagesRange,
  type PrintPages as Pages,
} from "../lib/exports";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import type { PeriodWeeks } from "../lib/periods";
import type { Schedule } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { plural } from "../lib/text";
import { Diagnostics, Failure, ScheduleChanged } from "./OutputNotices";
import { PrintBar } from "./PrintBar";
import { PrintSheet } from "./PrintSheet";

/** More ranges than this become a list, so the pages stay in reach. */
const MAX_RANGE_BUTTONS = 8;

const spans = ["", "week", "two weeks", "three weeks", "four weeks"];

function span(days: number) {
  if (days === 1) return "day";
  return (days % 7 === 0 && spans[days / 7]) || `${days} days`;
}

/** Says which other days a page reaches into, if any. */
function reach({ days_before: before, days_after: after }: PagesRange) {
  const parts = [
    before > 0 && `the ${span(before)} before it`,
    after > 0 && `the ${span(after)} after it`,
  ].filter(Boolean);
  return parts.length ? `This schedule and ${parts.join(" and ")}.` : null;
}

function pageCount({ pages }: Pages, { kind, people, paper }: PagesChoice) {
  const size = `landscape ${paper === "a4" ? "A4" : "Letter"}`;
  if (kind === "wall" || people?.length === 1 || pages.length < 2)
    return `${plural(pages.length, "page")}, ${size}`;
  return `${pages.length} pages, one for each person`;
}

/** What the saved file holds, for the end of its name. */
function contents(pages: Pages, { kind, people }: PagesChoice) {
  const person =
    people?.length === 1 && pages.people.find((p) => p.id === people[0]);
  const what =
    kind === "wall" ? "Wall page" : person ? person.name : "Calendars";
  const range = pages.ranges[pages.range];
  return range &&
    (pages.ranges.length > 1 || range.days_before || range.days_after)
    ? `${what} ${range.label}`
    : what;
}

/** One page with the whole schedule for the wall, or a calendar for each
 * person. The desktop lays the pages out once; this preview, the printer and
 * the PDF all draw that same layout. */
export function PrintPages({
  schedule,
  choice,
  onChoose,
  save,
  studioTabs,
  onReload,
  onClose,
}: {
  schedule: Schedule;
  choice: PagesChoice;
  onChoose: (choice: PagesChoice) => void;
  save: ReturnType<typeof useFileSave<ExportFile>>;
  studioTabs?: ReactNode;
  onReload: () => void;
  onClose: () => void;
}) {
  const [previewScale, setPreviewScale] = useState<
    "fit" | "actual" | "distance"
  >("fit");
  const [peopleSearch, setPeopleSearch] = useState("");
  const { busy, confirmation, failure, file, notice, warnings } = save;
  const query = useAsyncQuery(
    JSON.stringify([schedule.id, schedule.revision, choice]),
    async () => {
      const result = await buildPrintPages(schedule.id, choice);
      if ("error" in result)
        return { choice, failure: result.error, pages: null };
      if (result.status !== "success")
        throw new Error("The pages could not be laid out.");
      return { choice, failure: null, pages: result.data };
    },
  );
  const current = query.currentData?.pages ?? null;
  const changed = useScheduleChanged(schedule, current);
  // The last pages stay in view, dimmed, while the next ones are laid out.
  const shown =
    changed || query.error || query.currentData?.failure ? null : query.data;
  const pages = shown?.pages ?? null;
  const ready = !!current?.pages.length && !changed;
  const locked = busy || !!confirmation || changed;
  // Ranges belong to the number of weeks they were made for.
  const ranges = pages && shown?.choice.weeks === choice.weeks ? pages : null;
  const range = ranges?.ranges[ranges.range];
  const names = shortNames(
    (pages?.people ?? []).map((p) => ({ id: p.id, display_name: p.name })),
  );
  const without = pages?.people.filter((p) => p.shifts === 0).length ?? 0;
  const info = pages?.pages.length ? pageCount(pages, choice) : "";

  function choose(next: Partial<PagesChoice>) {
    if (locked) return;
    save.clearResult();
    onChoose({ ...choice, ...next });
  }
  function chooseWeeks(weeks: PeriodWeeks) {
    choose({ weeks, range: null });
  }
  function togglePerson(id: string) {
    // Someone chosen for other days may not be listed for these.
    const chosen = (choice.people ?? []).filter((other) => names.has(other));
    const next = chosen.includes(id)
      ? chosen.filter((other) => other !== id)
      : [...chosen, id];
    choose({ people: next.length ? next : null });
  }
  function savePdf() {
    if (locked || !ready) return;
    void save.start(
      () =>
        chooseExportDestination(
          "pdf",
          current.schedule_name,
          contents(current, choice),
        ),
      (path, token) => exportPages(current, choice, path, token),
    );
  }
  function print() {
    if (locked || !ready) return;
    // Text drawn before the page font arrives would print in another one.
    void document.fonts.ready.then(() => window.print());
  }

  useAnnouncement(query.loading ? "Laying out the pages…" : null);
  useAnnouncement(ready && info ? `${info}.` : null);
  useAnnouncement(query.error, "assertive");
  useAnnouncement(
    busy ? "Creating and checking the file… Keep this window open." : null,
  );
  useAnnouncement(notice);

  return (
    <>
      <PrintBar
        back="Schedule"
        onBack={onClose}
        busy={busy}
        title={choice.kind === "wall" ? "Wall page" : "Each person"}
        schedule={schedule}
        info={info}
        tabs={studioTabs}
      >
        {/* Both stay focusable while pages load or a file is written. */}
        <button
          type="button"
          className="btn"
          aria-disabled={locked || !ready}
          onClick={savePdf}
        >
          {busy ? "Saving…" : "Save PDF…"}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          aria-disabled={locked || !ready}
          onClick={print}
        >
          <PrintIcon />
          Print
        </button>
      </PrintBar>
      <div className="wp-notices export-controls">
        {changed && !busy && <ScheduleChanged onReload={onReload} />}
        {failure && !changed && (
          <Failure
            error={failure}
            {...(failure.code === "stale_revision" && {
              retryLabel: "Refresh preview",
              onRetry: () => {
                save.clearResult();
                query.reload();
              },
            })}
          />
        )}
        {file ? (
          <div className="notice notice-success wp-saved">
            <p>
              <strong>PDF saved.</strong>{" "}
              <span className="literal">{file.destination_path}</span>
            </p>
            <CopyPath path={file.destination_path} />
          </div>
        ) : (
          notice && <p className="notice notice-info">{notice}</p>
        )}
        {file && (
          <Diagnostics
            values={file.diagnostics}
            omitted={file.omitted_diagnostic_count}
          />
        )}
        {warnings.map((w, i) => (
          <p key={i} className="notice notice-warn">
            {w.message}{" "}
            <span className="literal">{w.context.destination_path}</span>
          </p>
        ))}
      </div>
      <div className="wp-body">
        <aside
          className="wp-options export-controls"
          aria-label="What to print"
        >
          <fieldset disabled={locked}>
            <section>
              <h2>How many weeks per page?</h2>
              <PeriodSwitch
                value={choice.weeks}
                onChange={chooseWeeks}
                label="Weeks on a page"
              />
              {ranges && ranges.ranges.length > MAX_RANGE_BUTTONS ? (
                <select
                  className="input"
                  aria-label="Days"
                  value={range?.id}
                  onChange={(event) => choose({ range: event.target.value })}
                >
                  {ranges.ranges.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : ranges && ranges.ranges.length > 1 ? (
                <div className="wp-picks" role="group" aria-label="Days">
                  {ranges.ranges.map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={id === range?.id}
                      onClick={() => {
                        if (id !== range?.id) choose({ range: id });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
              {range && reach(range) && <p>{reach(range)}</p>}
            </section>
            {choice.kind === "people" && pages && (
              <section>
                <div className="wp-people-head">
                  <h2>Page for</h2>
                  {choice.people && choice.people.length > 0 && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => choose({ people: null })}
                    >
                      Clear ({choice.people.length})
                    </button>
                  )}
                </div>
                {pages.people.length >= 6 && (
                  <input
                    type="search"
                    className="wp-people-search"
                    aria-label="Filter people"
                    placeholder="Filter people…"
                    value={peopleSearch}
                    onChange={(e) => setPeopleSearch(e.target.value)}
                  />
                )}
                <div className="wp-picks" role="group" aria-label="Page for">
                  {!peopleSearch.trim() && (
                    <button
                      type="button"
                      className="is-wide"
                      aria-pressed={choice.people === null}
                      onClick={() => {
                        if (choice.people) choose({ people: null });
                      }}
                    >
                      Everyone
                    </button>
                  )}
                  {pages.people
                    .filter(
                      ({ name }) =>
                        !peopleSearch.trim() ||
                        name
                          .toLowerCase()
                          .includes(peopleSearch.trim().toLowerCase()),
                    )
                    .map(({ id, name }) => (
                      <button
                        key={id}
                        type="button"
                        title={name}
                        aria-pressed={choice.people?.includes(id) ?? false}
                        onClick={() => togglePerson(id)}
                      >
                        {names.get(id)}
                      </button>
                    ))}
                </div>
                {choice.people === null && without > 0 && (
                  <p>
                    {without === 1
                      ? "1 person has no shifts on these days and gets no page."
                      : `${without} people have no shifts on these days and get no page.`}
                  </p>
                )}
              </section>
            )}
            {choice.kind === "wall" && (
              <p>
                Black and white. Nights are solid, evenings grey, days outlined,
                so a copy still reads.
              </p>
            )}
            <section className="wp-paper">
              <h2>Paper</h2>
              <div className="segmented" role="group" aria-label="Paper">
                {(["letter", "a4"] as const).map((paper) => (
                  <button
                    key={paper}
                    type="button"
                    aria-pressed={choice.paper === paper}
                    onClick={() => {
                      if (choice.paper !== paper) choose({ paper });
                    }}
                  >
                    {paper === "a4" ? "A4" : "Letter"}
                  </button>
                ))}
              </div>
            </section>
          </fieldset>
        </aside>
        <div className="wp-canvas">
          <div
            className={`wp-stage is-${choice.paper}${previewScale === "actual" ? " is-actual" : previewScale === "distance" ? " is-distance" : ""}`}
            aria-busy={query.loading}
          >
            {query.loading && !pages && (
              <p className="status-line">Laying out the pages…</p>
            )}
            {query.currentData?.failure && !changed && (
              <Failure
                error={query.currentData.failure}
                onRetry={query.reload}
              />
            )}
            {query.error && !changed && (
              <div className="notice notice-error export-controls">
                <p>{query.error}</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={(event) => {
                    focusNearestHeading(event);
                    query.reload();
                  }}
                >
                  Try again
                </button>
              </div>
            )}
            {pages && !pages.pages.length && (
              <p className="notice notice-info export-controls">
                {choice.people
                  ? "The people you chose are not on these days. Choose others, or Everyone."
                  : "Nobody has a shift on these days, so there are no pages."}
              </p>
            )}
            {pages?.pages.map((page, i) => (
              <PrintSheet
                key={i}
                page={page}
                width={pages.width}
                height={pages.height}
              />
            ))}
          </div>
          {pages && pages.pages.length > 0 && (
            <div
              className="print-studio-dock export-controls"
              role="toolbar"
              aria-label="Preview scale"
            >
              <div className="segmented" role="group" aria-label="Preview size">
                {(
                  [
                    ["fit", "Fit"],
                    ["actual", "100%"],
                    ["distance", "3-ft wall"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={previewScale === mode}
                    title={
                      mode === "distance"
                        ? "Simulate viewing the breakroom printout from 3 feet away"
                        : undefined
                    }
                    onClick={() => setPreviewScale(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {previewScale === "distance" && (
                <span className="wp-dock-tip">
                  {choice.weeks > 2
                    ? "Breakroom 3-ft check: if names look tight, try 2 weeks per page."
                    : "Breakroom 3-ft check: simulated viewing distance for posting."}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
