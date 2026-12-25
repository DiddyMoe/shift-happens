import { Link } from "react-router";
import { nextSetupItem, type SetupItem } from "../lib/setup";

/** While no schedule is planned, the way to the first one. */
export function SetupCard({
  items,
  selectedKey,
}: {
  items: readonly SetupItem[] | null;
  selectedKey?: string | null | undefined;
}) {
  if (!items) return null;
  const next = nextSetupItem(items);
  const done = items.filter((item) => item.state === "ok").length;
  return (
    <section className="inbox-card is-tier-warn" aria-labelledby="inbox-setup">
      <h3 id="inbox-setup">Getting started</h3>
      <div
        className={`inbox-row${selectedKey === "setup" ? " is-selected" : ""}`}
        data-inbox-row="setup"
        role="group"
        aria-labelledby="inbox-setup"
        tabIndex={-1}
      >
        <div className="inbox-row-text">
          <p>
            <b>{next ? "Finish setting up" : "No schedule is planned"}</b>
          </p>
          <small>
            {next
              ? `${done} of ${items.length} steps done. ${next.detail}`
              : "Setup is done. You can build a draft."}
          </small>
        </div>
        <div className="inbox-row-actions">
          <Link
            className="btn btn-primary"
            to={next ? next.path : "/?open=generate"}
            data-inbox-open
          >
            {next ? `Open ${next.title}` : "Build a draft"}
          </Link>
        </div>
      </div>
    </section>
  );
}
