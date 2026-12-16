import { HowItWorks } from "../RecordControls";
import type { RotationPreview as Rotation } from "../lib/holidays";
import { groupLabel } from "./labels";

/** Which employee group works each holiday set in the chosen year. */
export function RotationPreview({
  rotation,
  setACount,
  setBCount,
}: {
  rotation: Rotation;
  setACount?: number | undefined;
  setBCount?: number | undefined;
}) {
  return (
    <section className="hol-rotation-block" aria-labelledby="rotation-title">
      <div className="hol-rotation-pills">
        <h2 id="rotation-title" className="hol-rotation-heading">
          {rotation.year} rotation
        </h2>
        <span className="tag tag-set-a">
          Set A → Group {groupLabel(rotation.set_a_group)}
          {setACount !== undefined ? ` (${setACount})` : ""}
        </span>
        <span className="tag tag-set-b">
          Set B → Group {groupLabel(rotation.set_b_group)}
          {setBCount !== undefined ? ` (${setBCount})` : ""}
        </span>
      </div>
      <HowItWorks label="How yearly rotation works">
        <p>
          Holiday groups alternate every year starting from{" "}
          <span className="display">{rotation.start_year}</span>. Holidays
          without a set are open to any staff member, and employees without a
          holiday group do not belong to Set A or Set B.
        </p>
        <p>
          The groups swap on January 1. With New Year&apos;s Eve and New
          Year&apos;s Day in different sets, one group works both. Put them in
          the same set to split them.
        </p>
      </HowItWorks>
    </section>
  );
}
