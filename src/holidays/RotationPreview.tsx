import { Link } from "react-router";
import { HowItWorks } from "../RecordControls";
import type { HolidaySet, RotationPreview as Rotation } from "../lib/holidays";
import { groupLabel } from "./labels";

function swapGroup(g: Rotation["set_a_group"]): Rotation["set_a_group"] {
  return g === "a" ? "b" : g === "b" ? "a" : "none";
}

/** Which employee group works each holiday set across a 3-year rolling horizon. */
export function RotationPreview({
  rotation,
  setACount,
  setBCount,
  noneCount,
  groupCounts,
  selectedSet,
  onSelectSet,
}: {
  rotation: Rotation;
  setACount?: number | undefined;
  setBCount?: number | undefined;
  noneCount?: number | undefined;
  groupCounts?: { a: number; b: number; none: number } | undefined;
  selectedSet?: HolidaySet | "all" | undefined;
  onSelectSet?: ((set: HolidaySet | "all") => void) | undefined;
}) {
  const horizon = [0, 1, 2].map((offset) => {
    const flipped = offset % 2 === 1;
    return {
      year: rotation.year + offset,
      setA: flipped ? swapGroup(rotation.set_a_group) : rotation.set_a_group,
      setB: flipped ? swapGroup(rotation.set_b_group) : rotation.set_b_group,
    };
  });

  function toggleSet(set: HolidaySet) {
    if (!onSelectSet) return;
    onSelectSet(selectedSet === set ? "all" : set);
  }

  return (
    <section className="hol-rotation-block" aria-labelledby="rotation-title">
      <div className="hol-rotation-pills">
        <h2 id="rotation-title" className="hol-rotation-heading">
          {rotation.year}–{rotation.year + 2} rotation
        </h2>
        <div
          className="hol-horizon-strip"
          role="group"
          aria-label="Three-year holiday rotation schedule"
        >
          {horizon.map((h, idx) => (
            <div
              key={h.year}
              className={`hol-horizon-year${idx === 0 ? " is-current" : ""}`}
            >
              <strong className="display">{h.year}</strong>
              {idx === 0 && onSelectSet ? (
                <>
                  <button
                    type="button"
                    className={`tag tag-set-a hol-set-filter-btn${selectedSet === "a" ? " is-selected" : ""}`}
                    aria-pressed={selectedSet === "a"}
                    title="Filter list to Set A holidays"
                    onClick={() => toggleSet("a")}
                  >
                    Set A → Group {groupLabel(h.setA)}
                    {setACount !== undefined ? ` (${setACount})` : ""}
                  </button>
                  <button
                    type="button"
                    className={`tag tag-set-b hol-set-filter-btn${selectedSet === "b" ? " is-selected" : ""}`}
                    aria-pressed={selectedSet === "b"}
                    title="Filter list to Set B holidays"
                    onClick={() => toggleSet("b")}
                  >
                    Set B → Group {groupLabel(h.setB)}
                    {setBCount !== undefined ? ` (${setBCount})` : ""}
                  </button>
                  {((noneCount ?? 0) > 0 || selectedSet === "none") && (
                    <button
                      type="button"
                      className={`tag hol-set-filter-btn${selectedSet === "none" ? " is-selected" : ""}`}
                      aria-pressed={selectedSet === "none"}
                      title="Filter list to holidays without a rotation set"
                      onClick={() => toggleSet("none")}
                    >
                      No set ({noneCount ?? 0})
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span className="tag tag-set-a">
                    Set A → Group {groupLabel(h.setA)}
                    {idx === 0 && setACount !== undefined
                      ? ` (${setACount})`
                      : ""}
                  </span>
                  <span className="tag tag-set-b">
                    Set B → Group {groupLabel(h.setB)}
                    {idx === 0 && setBCount !== undefined
                      ? ` (${setBCount})`
                      : ""}
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      </div>
      {groupCounts && (
        <div className="hol-staff-groups">
          <span className="fine-print">Active staff by group:</span>
          <Link className="tag tag-set-a" to="/employees?group=a">
            Group A · {groupCounts.a} staff
          </Link>
          <Link className="tag tag-set-b" to="/employees?group=b">
            Group B · {groupCounts.b} staff
          </Link>
          {groupCounts.none > 0 && (
            <Link className="tag" to="/employees?group=none">
              No group · {groupCounts.none}
            </Link>
          )}
        </div>
      )}
      <HowItWorks label="How yearly rotation works">
        <p>
          Holiday groups alternate every year starting from{" "}
          <span className="display">{rotation.start_year}</span>. Groups swap on
          Jan 1—keep New Year&apos;s Eve and New Year&apos;s Day in the{" "}
          <strong>same set</strong> so one group doesn&apos;t work both
          back-to-back.
        </p>
        <p>
          Holidays without a set are open to any staff member, and employees
          without a holiday group do not belong to Set A or Set B.
        </p>
      </HowItWorks>
    </section>
  );
}
