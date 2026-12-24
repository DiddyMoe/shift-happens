import { NavLink } from "react-router";
import { routeByKey } from "../lib/appManifest";
import { useLayoutPreference } from "../lib/layout";

/**
 * Staff and Time off, the two pages behind "People" in the rail. The classic
 * sidebar lists both pages, so the tabs would only repeat it there.
 */
export function PeopleTabs() {
  const layout = useLayoutPreference();
  if (layout === "classic") return null;
  return (
    <nav className="segmented people-tabs" aria-label="People pages">
      <NavLink to={routeByKey.employees.path}>Staff</NavLink>
      <NavLink to={routeByKey.availability_pto.path}>Time off</NavLink>
    </nav>
  );
}
