import { Link } from "react-router";

/** The call-off only fills shifts. The absence itself belongs on Time off. */
export function TimeOffLink({
  employeeId,
  name,
}: {
  employeeId: string;
  name: string;
}) {
  return (
    <Link to={`/availability-pto?employee=${encodeURIComponent(employeeId)}`}>
      Add time off for {name}
    </Link>
  );
}
