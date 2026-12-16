import { HowItWorks } from "../RecordControls";
import type { RotationPreview as Rotation } from "../lib/holidays";
import { groupLabel } from "./labels";

/** Which employee group works each holiday set in the chosen year. */
export function RotationPreview({ rotation }: { rotation: Rotation }) {
  return (
    <section aria-labelledby="rotation-title">
      <h2 id="rotation-title">{rotation.year} rotation</h2>
      <p className="hol-rotation-summary">
        <strong>Group {groupLabel(rotation.set_a_group)}</strong> works{" "}
        <strong>Set A</strong> holidays ·{" "}
        <strong>Group {groupLabel(rotation.set_b_group)}</strong> works{" "}
        <strong>Set B</strong> holidays
      </p>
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
