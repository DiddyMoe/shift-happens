import { memo, useState } from "react";
import { factEntries, hasFacts } from "../lib/findings";
import { validationCodeLabel, type Finding } from "../lib/validation";

// Only format and mount rule context for disclosures the manager opens.
export const FindingDetails = memo(function FindingDetails({
  finding,
  employeeNames,
}: {
  finding: Finding;
  employeeNames?: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  if (!employeeNames && !hasFacts(finding.context)) return null;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{employeeNames ? "Details" : "Rule details"}</summary>
      {open && (
        <dl className="facts">
          {employeeNames && (
            <div>
              <dt>Rule</dt>
              <dd>{validationCodeLabel(finding.code)}</dd>
            </div>
          )}
          {employeeNames && finding.employee_id && (
            <div>
              <dt>Staff</dt>
              <dd>
                {employeeNames.get(finding.employee_id) ?? "Unknown employee"}
              </dd>
            </div>
          )}
          {factEntries(finding.context).map(([label, text]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      )}
    </details>
  );
});
