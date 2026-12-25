import { sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { dayProfile, profileClock, type Stretch } from "./weeklyNeeds";

const span = (stretch: Stretch) =>
  `${profileClock(stretch.from)}–${profileClock(stretch.to)}: ${stretch.people}`;

/** Daily staffing stretches in words, respecting the workplace workweek start. */
export function ProfileList({
  week,
  isShown,
  orderedDays = sundayFirst,
}: {
  week: readonly number[];
  isShown: (day: Weekday) => boolean;
  orderedDays?: readonly Weekday[];
}) {
  return (
    <dl className="wn-profile-list">
      {orderedDays.filter(isShown).map((day) => (
        <div key={day}>
          <dt>{weekdayLabels[day]}</dt>
          <dd>{dayProfile(week, day).map(span).join(", ")}</dd>
        </div>
      ))}
    </dl>
  );
}
