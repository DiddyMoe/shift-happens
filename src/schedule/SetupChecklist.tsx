import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { useLocalToday } from "../hooks/useLocalToday";
import { LoadError } from "../RecordControls";
import { readPreference, writePreference } from "../lib/preferences";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { loadSetupStatus, nextSetupItem, type SetupItem } from "../lib/setup";
import { createPosition } from "../lib/positionsCoverage";
import { createShiftTemplate } from "../lib/shiftTemplates";
import { readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { useAnnouncement } from "../lib/announce";

interface UnitBlueprint {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly positions: readonly { name: string; label: string }[];
  readonly templates: readonly {
    name: string;
    label: string;
    start: string;
    end: string;
    tod: "day" | "evening" | "night";
    night: boolean;
    recovery: boolean;
    color: string;
  }[];
}

const UNIT_BLUEPRINTS: readonly UnitBlueprint[] = [
  {
    id: "med-surg-12",
    name: "Med-Surg (3×12h)",
    summary: "Charge RN, Floor RN, CNA + 07:00–19:30 Day & 19:00–07:30 Night",
    positions: [
      { name: "Charge RN", label: "Charge" },
      { name: "Floor RN", label: "RN" },
      { name: "CNA / Tech", label: "CNA" },
    ],
    templates: [
      {
        name: "Day 12h",
        label: "Day",
        start: "07:00",
        end: "19:30",
        tod: "day",
        night: false,
        recovery: false,
        color: "#0ea5e9",
      },
      {
        name: "Night 12h",
        label: "Night",
        start: "19:00",
        end: "07:30",
        tod: "night",
        night: true,
        recovery: true,
        color: "#6366f1",
      },
    ],
  },
  {
    id: "icu-247",
    name: "ICU / ED (24/7)",
    summary: "Charge RN, ICU RN, Float RN + Day, Mid-Shift & Night 12h",
    positions: [
      { name: "Charge RN", label: "Charge" },
      { name: "ICU RN", label: "ICU" },
      { name: "Float / Resource RN", label: "Float" },
    ],
    templates: [
      {
        name: "Day 12h",
        label: "Day",
        start: "07:00",
        end: "19:30",
        tod: "day",
        night: false,
        recovery: false,
        color: "#0ea5e9",
      },
      {
        name: "Mid 12h",
        label: "Mid",
        start: "11:00",
        end: "23:30",
        tod: "evening",
        night: false,
        recovery: false,
        color: "#f59e0b",
      },
      {
        name: "Night 12h",
        label: "Night",
        start: "19:00",
        end: "07:30",
        tod: "night",
        night: true,
        recovery: true,
        color: "#6366f1",
      },
    ],
  },
  {
    id: "outpatient-8",
    name: "Outpatient Clinic (5×8h)",
    summary: "Lead RN, Clinic RN, MA + 08:00–16:30 Day & 10:00–18:30 Late",
    positions: [
      { name: "Lead RN", label: "Lead" },
      { name: "Clinic RN", label: "RN" },
      { name: "Medical Assistant", label: "MA" },
    ],
    templates: [
      {
        name: "Clinic Day 8h",
        label: "Day",
        start: "08:00",
        end: "16:30",
        tod: "day",
        night: false,
        recovery: false,
        color: "#10b981",
      },
      {
        name: "Late Clinic 8h",
        label: "Late",
        start: "10:00",
        end: "18:30",
        tod: "evening",
        night: false,
        recovery: false,
        color: "#f59e0b",
      },
    ],
  },
];

const HIDDEN_KEY = "shifthappens.setupHidden";

const tagClass: Readonly<Record<SetupItem["state"], string>> = {
  ok: "tag tag-ok",
  warn: "tag tag-warn",
  blocking: "tag tag-danger",
};

function Items({
  items,
  onNavigate,
  highlightNext = false,
}: {
  items: readonly SetupItem[];
  onNavigate?: (() => void) | undefined;
  highlightNext?: boolean;
}) {
  const nextKey = highlightNext ? nextSetupItem(items)?.key : undefined;
  return (
    <ul className="setup-list">
      {items.map((item) => {
        const isNext = item.key === nextKey;
        const done = item.state === "ok";
        return (
          <li
            key={item.key}
            className={`setup-row${done ? " is-done" : ""}${isNext ? " is-next" : ""}${item.state === "blocking" ? " is-blocking" : ""}`}
          >
            <div className="setup-row-main">
              <div className="setup-item-head">
                <span className="setup-step-mark" aria-hidden="true">
                  {done ? "✓" : item.state === "blocking" ? "!" : "•"}
                </span>
                <Link to={item.path} onClick={onNavigate}>
                  {item.title}
                </Link>
                <span className={tagClass[item.state]}>{item.tag}</span>
              </div>
              <p className="setup-detail">{item.detail}</p>
            </div>
            {isNext && (
              <Link
                to={item.path}
                className="btn btn-sm btn-primary setup-next-cta"
                onClick={onNavigate}
              >
                Next step →
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Setup status before generating. `full` is the checklist shown when no plans
 * exist; `banner` is a collapsed reminder above a plan that can be hidden
 * until the set of unfinished items changes.
 */
export function SetupChecklist({
  variant,
  refresh,
  heading = "Get set up",
  level = 2,
  onNavigate,
}: {
  variant: "full" | "banner";
  refresh: number;
  /** The full checklist's title; Help shows it under its own heading. */
  heading?: string;
  /** Heading level for the title, so it nests under the page or Help. */
  level?: 2 | 4;
  /** Called when an item's link is followed, e.g. to close Help. */
  onNavigate?: (() => void) | undefined;
}) {
  const titleId = useId();
  const today = useLocalToday();
  const [hidden, setHidden] = useState(() => readPreference(HIDDEN_KEY));
  const [applyingBlueprint, setApplyingBlueprint] = useState<string | null>(
    null,
  );
  const [blueprintMsg, setBlueprintMsg] = useState<{
    text: string;
    failed: boolean;
  } | null>(null);
  const {
    data: items,
    error,
    loading,
    reload,
  } = useAsyncQuery(today + ":" + refresh, () => loadSetupStatus(today));
  // Only a department with no active shift templates gets the starter
  // blueprints; a coverage blocker alone would offer duplicates.
  const needsStarterBlueprint =
    variant === "full" &&
    Boolean(
      items?.some((i) => i.key === "shift_templates" && i.state !== "ok"),
    );
  // Blueprints stay on screen until the shifts that one created are read. A
  // second press in that time would create everything twice.
  const blueprintsBusy = applyingBlueprint !== null || loading;
  const checklist = useRef<HTMLElement>(null);
  const blueprintsUsed = blueprintMsg !== null && !needsStarterBlueprint;
  useEffect(() => {
    // The pressed blueprint is gone then, and focus with it.
    if (blueprintsUsed && document.activeElement === document.body)
      checklist.current?.focus({ preventScroll: true });
  }, [blueprintsUsed]);

  async function applyBlueprint(bp: UnitBlueprint) {
    if (blueprintsBusy) return;
    setApplyingBlueprint(bp.id);
    setBlueprintMsg(null);
    try {
      for (let i = 0; i < bp.positions.length; i++) {
        const p = bp.positions[i]!;
        readCommandResult(
          await createPosition({
            name: p.name,
            display_label: p.label,
            sort_order: i + 1,
            active_status: "active",
            notes: null,
          }),
        );
      }
      for (const t of bp.templates) {
        readCommandResult(
          await createShiftTemplate({
            name: t.name,
            display_label: t.label,
            start_time: t.start,
            end_time: t.end,
            time_of_day: t.tod,
            requires_recovery_after_shift: t.recovery,
            is_night_shift: t.night,
            color_hex: t.color,
            active_status: "active",
            notes: null,
          }),
        );
      }
      setBlueprintMsg({
        text: `Applied "${bp.name}" starter positions and shifts.`,
        failed: false,
      });
    } catch (cause) {
      setBlueprintMsg({
        text: `${errorText(cause)} Starter items added before this were kept. Review Weekly needs and Shifts.`,
        failed: true,
      });
    } finally {
      setApplyingBlueprint(null);
      // Show whatever was created, even after a partial failure.
      reload();
    }
  }
  const unfinished = items?.filter((item) => item.state !== "ok") ?? [];
  const blockingCount = unfinished.filter(
    (item) => item.state === "blocking",
  ).length;
  const doneCount = items ? items.length - unfinished.length : 0;
  const pct =
    items && items.length > 0
      ? Math.round((doneCount / items.length) * 100)
      : 0;
  // A dismissed reminder can become a generation blocker, e.g. after
  // hiring the first employee with a two-week minimum.
  const unfinishedKey = unfinished
    .map((item) =>
      item.state === "blocking" ? item.key + ":blocking" : item.key,
    )
    .join(",");
  useAnnouncement(
    variant === "full" && !items && !error ? "Checking setup…" : null,
  );
  useAnnouncement(
    blueprintMsg?.text,
    blueprintMsg?.failed ? "assertive" : "polite",
    blueprintMsg,
  );
  if (variant === "banner") {
    // A reminder only; a failed status read is not worth an error here.
    if (!items || unfinished.length === 0 || hidden === unfinishedKey)
      return null;
    return (
      <div className={`setup-banner${blockingCount > 0 ? " is-blocking" : ""}`}>
        <details>
          <summary>
            <span className="setup-banner-summary">
              <span>
                Finish setting up ({doneCount} of {items.length} done)
              </span>
              <span className="setup-mini-track" aria-hidden="true">
                <span
                  className="setup-mini-fill"
                  style={{ width: `${pct}%` }}
                />
              </span>
              {blockingCount > 0 && (
                <span className="tag tag-danger">{blockingCount} required</span>
              )}
            </span>
          </summary>
          <Items items={items} highlightNext />
        </details>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          title="Hide until setup status changes (always available in Help)"
          onClick={(event) => {
            focusNearestHeading(event);
            writePreference(HIDDEN_KEY, unfinishedKey);
            setHidden(unfinishedKey);
          }}
        >
          Hide
        </button>
      </div>
    );
  }
  return (
    <section
      ref={checklist}
      className="setup-checklist fluent-card"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <div className="fluent-card-head">
        <div>
          {level === 2 ? (
            <h2 id={titleId}>{heading}</h2>
          ) : (
            <h4 id={titleId}>{heading}</h4>
          )}
          {items && (
            <p className="fine-print">
              {doneCount} of {items.length} complete
              {blockingCount > 0
                ? ` · ${blockingCount} required before building`
                : unfinished.length === 0
                  ? " · Ready to build a schedule"
                  : ""}
            </p>
          )}
        </div>
        {items && (
          <span
            className={
              blockingCount > 0
                ? "tag tag-danger"
                : unfinished.length === 0
                  ? "tag tag-ok"
                  : "tag tag-warn"
            }
          >
            {pct}%
          </span>
        )}
      </div>
      <div className="fluent-card-body">
        {items && (
          <div className="setup-progress-track" aria-hidden="true">
            <span
              className={`setup-progress-fill${unfinished.length === 0 ? " is-done" : ""}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        )}
        {error && <LoadError message={error} onRetry={reload} />}
        {!items && !error && <p className="status-line">Checking setup…</p>}
        {items && <Items items={items} onNavigate={onNavigate} highlightNext />}
        {needsStarterBlueprint && (
          <div style={{ marginTop: 14 }}>
            <p className="fine-print" style={{ marginBottom: 8 }}>
              <strong>Quick-start with a clinical unit blueprint:</strong>{" "}
              create standard positions and shifts in one click.
            </p>
            <div className="blueprint-grid">
              {UNIT_BLUEPRINTS.map((bp) => (
                <button
                  key={bp.id}
                  type="button"
                  className="blueprint-card"
                  aria-disabled={blueprintsBusy}
                  onClick={() => void applyBlueprint(bp)}
                >
                  <strong>
                    {applyingBlueprint === bp.id ? "Creating…" : bp.name}
                  </strong>
                  <span>{bp.summary}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {blueprintMsg && (
          <p
            className={`notice ${blueprintMsg.failed ? "notice-error" : "notice-success"}`}
            style={{ marginTop: 10 }}
          >
            {blueprintMsg.text}
          </p>
        )}
      </div>
    </section>
  );
}
