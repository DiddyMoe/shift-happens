import { useState } from "react";
import { sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { dayProfile, profileClock, type Stretch } from "./weeklyNeeds";

const DAY = 24 * 60;

/** Minutes from 0600: day until 1500, evening until 1900, then night. */
const tones = [
  { tone: "is-day", from: 0, to: 9 * 60 },
  { tone: "is-evening", from: 9 * 60, to: 13 * 60 },
  { tone: "is-night", from: 13 * 60, to: DAY },
];

const span = (stretch: Stretch) =>
  `${profileClock(stretch.from)}–${profileClock(stretch.to)}: ${stretch.people}`;

const people = (count: number) =>
  `${count} ${count === 1 ? "person" : "people"}`;

/**
 * How many people are at work through one day. Every day is drawn to the same
 * height, `peak`, so the days can be compared.
 */
export function DayProfile({
  day,
  week,
  peak,
}: {
  day: Weekday;
  week: readonly number[];
  peak: number;
}) {
  const [minute, setMinute] = useState<number | null>(null);
  const profile = dayProfile(week, day);
  const counts = profile.map((stretch) => stretch.people);
  const most = Math.max(...counts);
  const least = Math.min(...counts);
  const top = Math.max(peak, 1);
  const here =
    minute === null
      ? undefined
      : profile.find((stretch) => minute < stretch.to);
  return (
    <figure
      className="wn-profile"
      onPointerMove={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const share = (event.clientX - box.left) / box.width;
        setMinute(Math.min(DAY - 1, Math.max(0, Math.floor(share * DAY))));
      }}
      onPointerLeave={() => setMinute(null)}
    >
      <svg
        viewBox={`0 0 ${DAY} ${top}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${weekdayLabels[day]}: ${
          least === most
            ? `${people(most)} at work all day`
            : `between ${least} and ${people(most)} at work, the most at ${profileClock(profile[counts.indexOf(most)]!.from)}`
        }`}
      >
        {profile.flatMap((stretch) =>
          tones
            .filter(({ from, to }) => stretch.from < to && stretch.to > from)
            .map(({ tone, from, to }) => {
              const x = Math.max(from, stretch.from);
              return (
                <rect
                  key={x}
                  className={`${tone}${stretch === here ? " is-here" : ""}`}
                  x={x}
                  y={top - stretch.people}
                  width={Math.min(to, stretch.to) - x}
                  height={stretch.people}
                />
              );
            }),
        )}
      </svg>
      <figcaption aria-hidden="true">
        {here
          ? span(here)
          : least === most
            ? people(most)
            : `${least} to ${most}`}
      </figcaption>
    </figure>
  );
}

/** The same numbers in words. */
export function ProfileList({
  week,
  isShown,
}: {
  week: readonly number[];
  isShown: (day: Weekday) => boolean;
}) {
  return (
    <dl className="wn-profile-list">
      {sundayFirst.filter(isShown).map((day) => (
        <div key={day}>
          <dt>{weekdayLabels[day]}</dt>
          <dd>{dayProfile(week, day).map(span).join(", ")}</dd>
        </div>
      ))}
    </dl>
  );
}
