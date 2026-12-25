import { Link } from "react-router";

/** Links to Time off pre-filled with the absent employee and optional dates. */
export function TimeOffLink({
  employeeId,
  name,
  startDate,
  endDate,
}: {
  employeeId: string;
  name: string;
  startDate?: string | undefined;
  endDate?: string | undefined;
}) {
  const params = new URLSearchParams({ employee: employeeId });
  if (startDate) params.set("start", startDate);
  if (endDate) params.set("end", endDate);
  return (
    <Link to={`/availability-pto?${params.toString()}`}>
      Add time off for {name}
    </Link>
  );
}
