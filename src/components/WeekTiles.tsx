import type { ReactNode } from "react";

/** One mark on a tile: covered, needing attention, or nothing that day. */
export type WeekTick = "on" | "alert" | "off";

export interface WeekTile {
  /** The week's first date. */
  readonly key: string;
  /** Dates, for example "Jan 3 – 9". */
  readonly title: string;
  /** One short state, for example "1 open" or "Covered". */
  readonly sub: ReactNode;
  readonly alert?: boolean;
  /** Rows of seven days, top row first: day, evening and night on the board. */
  readonly ticks?: readonly (readonly WeekTick[])[];
  /** Belongs to a neighboring schedule. */
  readonly outside?: boolean;
  /** Read out in place of the title and state when they need more words. */
  readonly label?: string;
  readonly disabled?: boolean;
}

/** The strip of weeks above a calendar. The shown weeks are pressed. */
export function WeekTiles({
  tiles,
  shown,
  onSelect,
  label = "Go to a week",
}: {
  tiles: readonly WeekTile[];
  shown: (key: string) => boolean;
  onSelect: (key: string) => void;
  label?: string;
}) {
  return (
    <div
      className="week-tiles"
      role="group"
      aria-label={label}
      data-weeks={tiles.length}
    >
      {tiles.map((tile, index) => {
        const [from, to] = tile.title.split(" – ");
        return (
          <button
            key={tile.key}
            type="button"
            className={`week-tile${tile.outside ? " is-outside" : ""}${
              index > 0 && tiles[index - 1]?.outside !== tile.outside
                ? " is-edge"
                : ""
            }`}
            aria-pressed={shown(tile.key)}
            aria-label={tile.label}
            title={tile.title}
            disabled={tile.disabled}
            onClick={() => onSelect(tile.key)}
          >
            <span className="week-tile-text">
              <b>
                {from}
                {/* Left out on a narrow tile, rather than cut. */}
                {to && <span className="week-tile-to"> – {to}</span>}
              </b>
              <small className={tile.alert ? "is-alert" : undefined}>
                {tile.sub}
              </small>
            </span>
            {tile.ticks && (
              <span className="week-ticks" aria-hidden="true">
                {tile.ticks.map((row, rowIndex) => (
                  <span key={rowIndex}>
                    {row.map((tick, day) => (
                      <i key={day} data-tick={tick} />
                    ))}
                  </span>
                ))}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
