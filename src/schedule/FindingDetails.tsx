import { memo, useMemo, useState } from "react";
import { factEntries, hasFacts } from "../lib/findings";

const INLINE_LIMIT = 4;

/**
 * Displays the structured rule facts for a validation or editor finding.
 * Short fact sets (up to 4 items) render directly inline so managers never
 * have to click a disclosure just to learn *who* or *how much*. Larger sets
 * render the primary facts inline with a subtle toggle for the remainder.
 */
export const FindingDetails = memo(function FindingDetails({
  finding,
  compact = false,
}: {
  finding: { readonly context: Readonly<Record<string, unknown>> };
  /** When true (e.g., dense list rows), keeps a quiet toggle instead of expanding all facts. */
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const entries = useMemo(
    () => (hasFacts(finding.context) ? factEntries(finding.context) : []),
    [finding.context],
  );
  if (entries.length === 0) return null;

  if (compact && entries.length > 2) {
    return (
      <div className="finding-details">
        <dl className="finding-facts">
          {entries
            .slice(0, expanded ? entries.length : 2)
            .map(([label, text]) => (
              <div key={label} className="finding-fact-chip">
                <dt>{label}</dt>
                <dd>{text}</dd>
              </div>
            ))}
        </dl>
        <button
          type="button"
          className="finding-more-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show fewer details" : `+${entries.length - 2} more`}
        </button>
      </div>
    );
  }

  const hasOverflow = entries.length > INLINE_LIMIT;
  const visible =
    hasOverflow && !expanded ? entries.slice(0, INLINE_LIMIT) : entries;

  return (
    <div className="finding-details">
      <dl className="finding-facts">
        {visible.map(([label, text]) => (
          <div key={label} className="finding-fact-chip">
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {hasOverflow && (
        <button
          type="button"
          className="finding-more-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? "Hide extra details"
            : `Show ${entries.length - INLINE_LIMIT} more`}
        </button>
      )}
    </div>
  );
});
