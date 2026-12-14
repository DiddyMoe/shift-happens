import { useId, useState } from "react";
import { Link } from "react-router";
import { useLocalToday } from "../hooks/useLocalToday";
import { LoadError } from "../RecordControls";
import { readPreference, writePreference } from "../lib/preferences";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { loadSetupStatus, type SetupItem } from "../lib/setup";

const HIDDEN_KEY = "shifthappens.setupHidden";

const tagClass: Readonly<Record<SetupItem["state"], string>> = {
  ok: "tag tag-ok",
  warn: "tag tag-warn",
  blocking: "tag tag-danger",
};

function Items({
  items,
  onNavigate,
}: {
  items: readonly SetupItem[];
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <ul className="setup-list">
      {items.map((item) => (
        <li key={item.key}>
          <div className="setup-item-head">
            <Link to={item.path} onClick={onNavigate}>
              {item.title}
            </Link>
            <span className={tagClass[item.state]}>{item.tag}</span>
          </div>
          <p className="setup-detail">{item.detail}</p>
        </li>
      ))}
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
  const {
    data: items,
    error,
    reload,
  } = useAsyncQuery(today + ":" + refresh, () => loadSetupStatus(today));
  const unfinished = items?.filter((item) => item.state !== "ok") ?? [];
  // A dismissed reminder can become a generation blocker, e.g. after
  // hiring the first employee with a two-week minimum.
  const unfinishedKey = unfinished
    .map((item) =>
      item.state === "blocking" ? item.key + ":blocking" : item.key,
    )
    .join(",");
  if (variant === "banner") {
    // A reminder only; a failed status read is not worth an error here.
    if (!items || unfinished.length === 0 || hidden === unfinishedKey)
      return null;
    return (
      <div className="setup-banner">
        <details>
          <summary>
            Finish setting up ({items.length - unfinished.length} of{" "}
            {items.length} done)
          </summary>
          <Items items={items} />
        </details>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={() => {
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
    <section className="setup-checklist" aria-labelledby={titleId}>
      {level === 2 ? (
        <h2 id={titleId}>{heading}</h2>
      ) : (
        <h4 id={titleId}>{heading}</h4>
      )}
      {error && <LoadError message={error} onRetry={reload} />}
      {!items && !error && (
        <p className="status-line" role="status">
          Checking setup…
        </p>
      )}
      {items && <Items items={items} onNavigate={onNavigate} />}
    </section>
  );
}
