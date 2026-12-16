import { localTimeMinutes, parseLocalTime } from "../lib/localTime";

const DAY_MINUTES = 1440;
const dayPercent = (minutes: number) => `${(minutes / DAY_MINUTES) * 100}%`;

/**
 * A shift's bar on a 24-hour `.tpl-clock-track`. An overnight shift runs to
 * midnight and continues from the start of the track.
 */
export function ClockSegments({ start, end }: { start: string; end: string }) {
  const from = parseLocalTime(start);
  const to = parseLocalTime(end);
  if (!from.ok || !to.ok) return null;
  const startMin = localTimeMinutes(from.value);
  const endMin = localTimeMinutes(to.value);
  const wraps = endMin <= startMin;
  return (
    <>
      <span
        className="tpl-clock-seg"
        style={{
          left: dayPercent(startMin),
          width: dayPercent((wraps ? DAY_MINUTES : endMin) - startMin),
        }}
      />
      {wraps && endMin > 0 && (
        <span
          className="tpl-clock-seg is-wrap"
          style={{ left: 0, width: dayPercent(endMin) }}
        />
      )}
    </>
  );
}
