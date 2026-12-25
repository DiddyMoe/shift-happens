import { formatHours } from "../lib/duration";
import type { TimeOfDay } from "../lib/employees";
import { minutesClock } from "../lib/localTime";

export interface DialSlice {
  readonly id: string;
  readonly label: string;
  /** Start minute from 00:00 (0..1440). */
  readonly startMin: number;
  /** End minute; may exceed 1440 for overnight shifts. */
  readonly endMin: number;
  readonly category: TimeOfDay;
  readonly paidMinutes?: number | null;
  readonly selected?: boolean;
  readonly open?: boolean;
  readonly subtitle?: string;
}

const CX = 140;
const CY = 140;
/** 07:00 sits at 12 o'clock (top) so day, evening, and night sweep naturally clockwise. */
const TOP_MINUTE = 7 * 60;

function angleForMinute(minute: number): number {
  const offset = (((minute - TOP_MINUTE) % 1440) + 1440) % 1440;
  return (offset / 1440) * 360 - 90;
}

function polar(radius: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [CX + radius * Math.cos(rad), CY + radius * Math.sin(rad)];
}

function arcPath(radius: number, startMin: number, endMin: number): string {
  const span = Math.min(1435, Math.max(15, endMin - startMin));
  const a1 = angleForMinute(startMin);
  const a2 = a1 + (span / 1440) * 360;
  const [x1, y1] = polar(radius, a1);
  const [x2, y2] = polar(radius, a2);
  const large = span > 720 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function wedgePath(
  innerR: number,
  outerR: number,
  startMin: number,
  endMin: number,
): string {
  const span = Math.min(1435, Math.max(15, endMin - startMin));
  const a1 = angleForMinute(startMin);
  const a2 = a1 + (span / 1440) * 360;
  const [ox1, oy1] = polar(outerR, a1);
  const [ox2, oy2] = polar(outerR, a2);
  const [ix2, iy2] = polar(innerR, a2);
  const [ix1, iy1] = polar(innerR, a1);
  const large = span > 720 ? 1 : 0;
  return [
    `M ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${large} 1 ${ox2.toFixed(2)} ${oy2.toFixed(2)}`,
    `L ${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${large} 0 ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    "Z",
  ].join(" ");
}

const CLOCK_MARKS = [7, 11, 15, 19, 23, 3];

const BAND_RANGE: Record<TimeOfDay, readonly [number, number]> = {
  day: [108, 92],
  evening: [88, 72],
  night: [68, 52],
};

const COLOR_VAR: Record<TimeOfDay, string> = {
  day: "var(--tod-day-line, var(--accent))",
  evening: "var(--tod-eve-line, var(--warn))",
  night: "var(--tod-nig-line, var(--ink-2))",
};

/**
 * Interactive 24-hour continuous circadian dial (Surface 10 Bold).
 * - Places 07:00 at 12 o'clock and highlights the 02:00–06:00 low-alertness band.
 * - Uses dynamic non-overlapping radii for 4+ shifts in a band.
 * - Full keyboard navigation (Tab + Enter/Space) on selectable arcs.
 * - Optional live playhead hand synced with Handoff scrubber.
 */
export function CircadianDial({
  slices,
  title = "24-hour circadian dial",
  coverageSummary,
  overlapMinutes = 0,
  activeMinute = null,
  stepLabel = "15m",
  onSelect,
  onStep,
}: {
  readonly slices: readonly DialSlice[];
  readonly title?: string | undefined;
  readonly coverageSummary?: string | undefined;
  readonly overlapMinutes?: number | undefined;
  readonly activeMinute?: number | null | undefined;
  readonly stepLabel?: string | undefined;
  readonly onSelect?: ((id: string) => void) | undefined;
  readonly onStep?:
    ((end: "start_time" | "end_time", direction: 1 | -1) => void) | undefined;
}) {
  const selected = slices.find((s) => s.selected) ?? null;

  // Distribute slices evenly across each band's radial lane so 4+ shifts never collide.
  const totals: Record<TimeOfDay, number> = { day: 0, evening: 0, night: 0 };
  for (const s of slices) totals[s.category] += 1;
  const seen: Record<TimeOfDay, number> = { day: 0, evening: 0, night: 0 };
  const positioned = slices.map((slice) => {
    const idx = seen[slice.category]++;
    const total = totals[slice.category];
    const [outer, inner] = BAND_RANGE[slice.category];
    const radius =
      total <= 1
        ? (outer + inner) / 2
        : outer - (idx / (total - 1)) * (outer - inner);
    const strokeWidth = slice.selected
      ? 9
      : total >= 5
        ? 4.5
        : total >= 4
          ? 5.5
          : 7;
    return { slice, radius, strokeWidth };
  });

  const lowPath = wedgePath(46, 114, 2 * 60, 6 * 60);
  const [lowX, lowY] = polar(78, angleForMinute(4 * 60));
  const playheadEnd =
    activeMinute !== null ? polar(114, angleForMinute(activeMinute)) : null;

  return (
    <div className="circadian-dial-card" role="region" aria-label={title}>
      <div className="circadian-dial-svg-wrap">
        <svg
          viewBox="0 0 280 280"
          className="circadian-dial-svg"
          role="img"
          aria-label={title}
        >
          {/* Base clock track */}
          <circle
            cx={CX}
            cy={CY}
            r={114}
            fill="var(--board)"
            stroke="var(--rule)"
            strokeWidth="1"
          />
          <circle
            cx={CX}
            cy={CY}
            r={46}
            fill="var(--board-2)"
            stroke="var(--rule)"
            strokeWidth="1"
          />

          {/* 02:00–06:00 low-alertness window */}
          <path d={lowPath} className="circadian-wocl-wedge" />
          <text
            x={lowX}
            y={lowY}
            textAnchor="middle"
            dominantBaseline="middle"
            className="circadian-wocl-label"
          >
            02–06
          </text>

          {/* 2-hour guide ticks */}
          {Array.from({ length: 12 }, (_, i) => (7 + i * 2) % 24).map((hr) => {
            const deg = angleForMinute(hr * 60);
            const [x1, y1] = polar(110, deg);
            const [x2, y2] = polar(116, deg);
            return (
              <line
                key={hr}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="var(--rule-strong)"
                strokeWidth="1"
              />
            );
          })}

          {/* Major 4-hour clock labels */}
          {CLOCK_MARKS.map((hr) => {
            const deg = angleForMinute(hr * 60);
            const [lx, ly] = polar(127, deg);
            return (
              <text
                key={hr}
                x={lx}
                y={ly}
                textAnchor="middle"
                dominantBaseline="middle"
                className="circadian-clock-label"
              >
                {String(hr).padStart(2, "0")}00
              </text>
            );
          })}

          {/* Shift arcs */}
          {positioned.map(({ slice, radius, strokeWidth }) => {
            const d = arcPath(radius, slice.startMin, slice.endMin);
            const stroke = slice.open
              ? "var(--open-line)"
              : COLOR_VAR[slice.category];
            const clockText = `${minutesClock(slice.startMin).replace(":", "")}–${minutesClock(slice.endMin).replace(":", "")}`;
            const aria = `${slice.label}, ${clockText}${slice.subtitle ? `, ${slice.subtitle}` : ""}`;
            return (
              <g key={slice.id}>
                {slice.selected && (
                  <path
                    d={d}
                    fill="none"
                    stroke="var(--highlight)"
                    strokeWidth={strokeWidth + 4}
                    strokeLinecap="round"
                    opacity="0.35"
                    pointerEvents="none"
                  />
                )}
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={slice.open ? "6 4" : undefined}
                  className={`circadian-arc is-${slice.category}${slice.selected ? " is-selected" : ""}${onSelect ? " is-clickable" : ""}`}
                  tabIndex={onSelect ? 0 : undefined}
                  role={onSelect ? "button" : undefined}
                  aria-label={onSelect ? aria : undefined}
                  aria-pressed={onSelect ? Boolean(slice.selected) : undefined}
                  onClick={onSelect ? () => onSelect(slice.id) : undefined}
                  onKeyDown={
                    onSelect
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelect(slice.id);
                          }
                        }
                      : undefined
                  }
                >
                  <title>
                    {slice.label} · {clockText}
                    {slice.subtitle ? ` · ${slice.subtitle}` : ""}
                  </title>
                </path>
              </g>
            );
          })}

          {/* Synchronized live playhead hand */}
          {playheadEnd && (
            <line
              x1={CX}
              y1={CY}
              x2={playheadEnd[0]}
              y2={playheadEnd[1]}
              stroke="var(--highlight)"
              strokeWidth="2"
              strokeLinecap="round"
              pointerEvents="none"
            />
          )}

          {/* Center readout */}
          <text
            x={CX}
            y={CY - 8}
            textAnchor="middle"
            className="circadian-center-main"
          >
            {activeMinute !== null
              ? minutesClock(activeMinute).replace(":", "")
              : selected
                ? selected.label.slice(0, 11)
                : `${slices.length} shift${slices.length === 1 ? "" : "s"}`}
          </text>
          <text
            x={CX}
            y={CY + 10}
            textAnchor="middle"
            className="circadian-center-sub"
          >
            {selected
              ? `${minutesClock(selected.startMin).replace(":", "")}–${minutesClock(selected.endMin).replace(":", "")}`
              : overlapMinutes > 0
                ? `${formatHours(overlapMinutes)} overlap`
                : "24h ring"}
          </text>
          {selected?.paidMinutes != null && (
            <text
              x={CX}
              y={CY + 24}
              textAnchor="middle"
              className="circadian-center-meta"
            >
              {formatHours(selected.paidMinutes)} paid
            </text>
          )}
        </svg>
      </div>

      <div className="circadian-dial-info">
        <h4>{title}</h4>
        <p className="fine-print">
          {coverageSummary ??
            "Shaded band marks 0200–0600 low alertness. Click or press Enter on any arc to inspect that shift."}
        </p>
        <div className="circadian-legend">
          <span>
            <i style={{ background: "var(--tod-day-line, var(--accent))" }} />{" "}
            Day
          </span>
          <span>
            <i style={{ background: "var(--tod-eve-line, var(--warn))" }} />{" "}
            Evening
          </span>
          <span>
            <i style={{ background: "var(--tod-nig-line, var(--ink-2))" }} />{" "}
            Night
          </span>
          <span>
            <i className="is-wocl" /> 0200–0600 low alertness
          </span>
        </div>

        {selected && onStep && (
          <div className="circadian-steppers">
            <span className="fine-print">
              Adjust <strong>{selected.label}</strong>:
            </span>
            <div className="cluster">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onStep("start_time", -1)}
              >
                Start −{stepLabel}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onStep("start_time", 1)}
              >
                Start +{stepLabel}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onStep("end_time", -1)}
              >
                End −{stepLabel}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onStep("end_time", 1)}
              >
                End +{stepLabel}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
