import type { RefObject } from "react";
import {
  RecordStatusTag,
  UnsavedIndicator,
} from "../components/RecordStatusTag";
import type { HolidayListEntry, HolidaySet } from "../lib/holidays";
import { displayFriendlyDate } from "../lib/localDate";
import { holidaySets } from "./labels";

function HolidaySetTag({ set }: { set: HolidaySet }) {
  const label = holidaySets.find((s) => s.value === set)?.label ?? set;
  const tone =
    set === "a"
      ? "tag tag-set-a"
      : set === "b"
        ? "tag tag-set-b"
        : "tag tag-muted";
  return <span className={tone}>{label}</span>;
}

export function HolidayList({
  year,
  rows,
  selectedId,
  dirty = false,
  busy,
  headingRef,
  onChoose,
}: {
  /** The year the rows' dates are for. */
  year: number;
  rows: readonly HolidayListEntry[];
  selectedId: string | null;
  dirty?: boolean | undefined;
  busy: boolean;
  /** The list's count line, which takes focus after an archive. */
  headingRef: RefObject<HTMLParagraphElement | null>;
  onChoose: (row: HolidayListEntry) => void;
}) {
  return (
    <div className="split-list">
      <p ref={headingRef} tabIndex={-1} className="split-list-header">
        <span>
          {rows.length === 0
            ? "No holidays match these filters"
            : rows.length === 1
              ? "1 holiday"
              : `${rows.length} holidays`}
        </span>
      </p>
      {rows.length > 0 && (
        <ul className="record-list" aria-label="Holidays">
          {rows.map((row) => {
            const selected = row.id === selectedId;
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className={`record-item${selected ? " is-selected" : ""}`}
                  aria-current={selected ? "true" : undefined}
                  disabled={busy}
                  onClick={() => onChoose(row)}
                >
                  <span className="record-title">
                    {row.name}
                    {selected && dirty && <UnsavedIndicator />}
                    <RecordStatusTag record={row} />
                  </span>
                  <span className="record-meta hol-item-meta">
                    {row.resolved_date ? (
                      <span className="display">
                        {displayFriendlyDate(row.resolved_date)}
                      </span>
                    ) : (
                      `No date in ${year}`
                    )}
                  </span>
                  <span className="record-meta hol-item-meta">
                    <HolidaySetTag set={row.holiday_set} />
                    {row.coverage_behavior === "custom"
                      ? "Custom coverage"
                      : "Normal coverage"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
