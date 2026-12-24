import { memo, type CSSProperties } from "react";
import type { PrintMark, PrintPage } from "../lib/exports";

/** A gray from 0 (black) to 1 (white). */
function shade(gray: number) {
  const level = Math.round(gray * 255);
  return `rgb(${level} ${level} ${level})`;
}

function Mark({ mark }: { mark: PrintMark }) {
  if (mark.kind === "text")
    return (
      <text
        x={mark.x}
        y={mark.y}
        fontSize={mark.size}
        fill={mark.ink}
        stroke={mark.bold ? mark.ink : undefined}
        strokeWidth={mark.bold || undefined}
      >
        {mark.text}
      </text>
    );
  const box = {
    x: mark.x,
    y: mark.y,
    width: mark.w,
    height: mark.h,
    rx: mark.r || undefined,
  };
  return mark.kind === "fill" ? (
    <rect {...box} fill={shade(mark.gray)} />
  ) : (
    <rect
      {...box}
      fill="none"
      stroke={shade(mark.gray)}
      strokeWidth={mark.line}
      strokeDasharray={mark.dash.length ? mark.dash.join(" ") : undefined}
    />
  );
}

/** One page, drawn from the same shapes the desktop writes into the PDF. */
export const PrintSheet = memo(function PrintSheet({
  page,
  width,
  height,
}: {
  page: PrintPage;
  width: number;
  height: number;
}) {
  return (
    <div
      className="wp-sheet"
      style={
        { "--page-width": width, "--page-height": height } as CSSProperties
      }
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={page.label}
      >
        {page.marks.map((mark, i) => (
          <Mark key={i} mark={mark} />
        ))}
      </svg>
    </div>
  );
});
