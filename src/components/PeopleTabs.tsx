import { NavLink } from "react-router";
import { routeByKey } from "../lib/appManifest";

/** Staff and Time off, the two pages behind "People" in the navigation rail. */
export function PeopleTabs() {
  return (
    <nav className="segmented people-tabs" aria-label="People pages">
      <NavLink to={routeByKey.employees.path}>Staff</NavLink>
      <NavLink to={routeByKey.availability_pto.path}>Time off</NavLink>
    </nav>
  );
}
