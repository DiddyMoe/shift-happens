import { useLayoutEffect, useRef, type ReactNode } from "react";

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
  const strip = useRef<HTMLDivElement>(null);
  const shownKeys = tiles
    .filter((tile) => shown(tile.key))
    .map((tile) => tile.key)
    .join();
  // A long schedule has more weeks than fit. Only the strip itself moves, not
  // the page or the focus, and only when other weeks are shown or its width
  // changes, as when the side panel opens. Until then it stays where the
  // manager scrolled it.
  useLayoutEffect(() => {
    const box = strip.current;
    if (!box || !shownKeys) return;
    const reveal = () => {
      if (box.scrollWidth <= box.clientWidth) return;
      const pressed = box.querySelectorAll('[aria-pressed="true"]');
      const first = pressed[0];
      const last = pressed[pressed.length - 1];
      if (!first || !last) return;
      const room = 4; // The ring around a shown week
      const edges = box.getBoundingClientRect();
      const after = last.getBoundingClientRect().right + room - edges.right;
      if (after > 0) box.scrollLeft += after;
      // Last, so that the first week wins when they do not all fit.
      const before = edges.left + room - first.getBoundingClientRect().left;
      if (before > 0) box.scrollLeft -= before;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(box);
    return () => resize.disconnect();
  }, [shownKeys, tiles.length]);

  return (
    <div
      ref={strip}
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
