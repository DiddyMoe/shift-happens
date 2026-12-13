import type { CSSProperties } from "react";

const SHIFT_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** Curated harmonious magnet palette designed for readability across all 19 themes. */
export const CURATED_SHIFT_COLORS: readonly {
  readonly hex: string;
  readonly name: string;
}[] = [
  { hex: "#DBEAFE", name: "Sky Blue" },
  { hex: "#CCFBF1", name: "Clinical Teal" },
  { hex: "#D1FAE5", name: "Soft Mint" },
  { hex: "#FDE68A", name: "Warm Amber" },
  { hex: "#FED7AA", name: "Soft Peach" },
  { hex: "#FECDD3", name: "Gentle Rose" },
  { hex: "#EDE9FE", name: "Soft Lavender" },
  { hex: "#E0E7FF", name: "Periwinkle" },
  { hex: "#F3E8FF", name: "Light Orchid" },
  { hex: "#CFFAFE", name: "Ice Cyan" },
  { hex: "#ECFCCB", name: "Sage Lime" },
  { hex: "#E2E8F0", name: "Cool Slate" },
];

/** True for a manager-selected #RRGGBB shift color. */
export const isShiftColor = (
  color: string | null | undefined,
): color is string => typeof color === "string" && SHIFT_COLOR.test(color);

/**
 * Exposes a validated manager-selected #RRGGBB shift color to CSS as a custom
 * property. React applies it through the CSSOM, so no inline-style allowance
 * is needed in the production CSP. Anything else falls back to the neutral
 * magnet color defined in the stylesheet.
 */
export function colorStyle(
  property: "--magnet" | "--swatch",
  color: string | null | undefined,
): CSSProperties | undefined {
  return isShiftColor(color)
    ? ({ [property]: color } as CSSProperties)
    : undefined;
}

/** sRGB channels (0–1) of a #RRGGBB color. */
const channels = (color: string) =>
  [1, 3, 5].map(
    (offset) => parseInt(color.slice(offset, offset + 2), 16) / 255,
  );

/** WCAG 2 relative luminance of sRGB channels. */
function luminance(rgb: number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

// Preferred dark slate ink, then pure white, then pure black. The time line is
// drawn at TIME_OPACITY (.magnet-time), so each candidate ink is checked as
// that faded line against WCAG AA 4.5:1 text contrast.
const INKS = ["#16202a", "#ffffff", "#000000"];
const TIME_OPACITY = 0.8;

/** Convert sRGB channels (0–1) to HSL (h in 0–360, s/l in 0–1). */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return [h, s, l];
}

/** Convert HSL (h in 0–360, s/l in 0–1) back to #rrggbb. */
function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n + m)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Derives high-contrast left-bar accent colors for both light and dark themes
 * from any manager-chosen #RRGGBB pastel or vivid shift color.
 */
function deriveAccentPair(rgb: number[]): { light: string; dark: string } {
  const [r = 0.85, g = 0.88, b = 0.92] = rgb;
  const [h, s, l] = rgbToHsl(r, g, b);
  const chromatic = s >= 0.08;
  // On light themes: deepen lightness to <= 0.42 (>= 4.5:1 against light boards)
  // and boost pastel saturation so hue reads clearly at 4px width.
  const lightS = chromatic ? Math.min(0.86, Math.max(s, 0.56)) : 0.16;
  const lightL = chromatic
    ? h >= 42 && h <= 165
      ? Math.min(l, 0.36) // yellows/greens have higher perceptual luminance
      : Math.min(l, 0.43)
    : 0.38;
  // On dark themes: keep luminous (>= 4.5:1 against dark boards) & crisp.
  const darkS = chromatic ? Math.min(0.92, Math.max(s, 0.65)) : 0.18;
  const darkL = chromatic
    ? l > 0.78
      ? 0.68
      : Math.max(0.6, Math.min(0.76, l))
    : 0.66;
  return {
    light: hslToHex(h, lightS, lightL),
    dark: hslToHex(h, darkS, darkL),
  };
}

/**
 * Like `colorStyle` for a magnet: sets the shift color as its background,
 * ALWAYS explicitly sets `--magnet-ink` so solid magnets stay WCAG-safe across
 * every color theme, and derives accessible `--magnet-accent-light` /
 * `--magnet-accent-dark` bars for tinted shift cards.
 */
export function magnetStyle(
  color: string | null | undefined,
): CSSProperties | undefined {
  if (!isShiftColor(color)) return undefined;
  const background = channels(color);
  const level = luminance(background);
  const faded = (ink: string) =>
    luminance(
      channels(ink).map(
        (value, i) =>
          TIME_OPACITY * value + (1 - TIME_OPACITY) * (background[i] ?? 0),
      ),
    );
  const readable = INKS.find((ink) => contrast(faded(ink), level) >= 4.5);
  const ink =
    readable ??
    (contrast(1, level) >= contrast(0, level) ? "#ffffff" : "#000000");
  const accent = deriveAccentPair(background);
  return {
    "--magnet": color,
    "--magnet-ink": ink,
    "--magnet-accent-light": accent.light,
    "--magnet-accent-dark": accent.dark,
    ...(readable === undefined && { "--magnet-muted": "1" }),
  } as CSSProperties;
}

/**
 * Fallback neutral magnet color (#rrggbb) for color inputs that need a concrete
 * starting color without forcing synchronous layout/style recalculation.
 */
export function defaultMagnetColor(): string {
  return "#dfe5ea";
}
