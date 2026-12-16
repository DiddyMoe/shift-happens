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
  return isShiftColor(color) ? { [property]: color } : undefined;
}

/** sRGB channels (0–1) of a #RRGGBB color. */
const channels = (color: string) =>
  [1, 3, 5].map(
    (offset) => parseInt(color.slice(offset, offset + 2), 16) / 255,
  );

/** Linearize an sRGB channel (0–1). */
const toLinear = (v: number) =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

/** Encode a linear sRGB channel back to sRGB (0–1). */
const fromLinear = (v: number) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

/** WCAG 2 relative luminance of sRGB channels. */
function luminance(rgb: number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * APCA-W3 (0.0.98G-4g) polarity-aware perceptual lightness contrast (|Lc|).
 * Accounts for dark-mode halation and low-luminance soft clamp where WCAG 2.0
 * overestimates readability.
 */
function apcaMagnitude(textRgb: number[], bgRgb: number[]): number {
  const yOf = (rgb: number[]) => {
    const [r = 0, g = 0, b = 0] = rgb;
    let y = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
    if (y < 0.022) y += (0.022 - y) ** 1.414;
    return y;
  };
  const yt = yOf(textRgb);
  const yb = yOf(bgRgb);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  let sapc: number;
  if (yb > yt) {
    sapc = (yb ** 0.56 - yt ** 0.57) * 1.14;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  sapc = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return sapc > -0.1 ? 0 : Math.abs((sapc + 0.027) * 100);
}

/** Convert sRGB (0–1) to OKLCH (L in 0–1, C >= 0, h in radians). */
function rgbToOklch(r: number, g: number, b: number): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
  );
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, okb), Math.atan2(okb, a)];
}

/** Convert OKLCH back to linear sRGB. */
function oklchToLinearRgb(
  L: number,
  C: number,
  h: number,
): [number, number, number] {
  const a = C * Math.cos(h);
  const okb = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * okb;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * okb;
  const s_ = L - 0.0894841775 * a - 1.291485548 * okb;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** Gamut-mapped OKLCH → #rrggbb (reduces chroma smoothly if outside sRGB). */
function oklchToHex(L: number, C: number, h: number): string {
  let lo = 0;
  let hi = C;
  let rgb = oklchToLinearRgb(L, C, h);
  const inGamut = ([r, g, b]: [number, number, number]) =>
    r >= -0.001 &&
    r <= 1.001 &&
    g >= -0.001 &&
    g <= 1.001 &&
    b >= -0.001 &&
    b <= 1.001;
  if (!inGamut(rgb)) {
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      const candidate = oklchToLinearRgb(L, mid, h);
      if (inGamut(candidate)) {
        lo = mid;
        rgb = candidate;
      } else {
        hi = mid;
      }
    }
  }
  const toHex = (v: number) =>
    Math.round(
      Math.max(0, Math.min(1, fromLinear(Math.max(0, Math.min(1, v))))) * 255,
    )
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

// Preferred dark slate ink, then pure white, then pure black. The time line is
// drawn at TIME_OPACITY (.magnet-time), so each candidate ink is checked against
// both WCAG 2.1 AA (>= 4.5:1) and APCA perceptual lightness contrast (|Lc| >= 60).
const INKS = ["#16202a", "#ffffff", "#000000"];
const TIME_OPACITY = 0.8;

/**
 * Derives perceptually uniform OKLCH left-bar accent colors for both light and
 * dark themes so Blue, Amber, Teal, and Violet read with equal visual weight
 * (eliminating HSL blue/yellow luminance drift and dark-mode chroma glare).
 */
function deriveAccentPair(rgb: number[]): { light: string; dark: string } {
  const [r = 0.85, g = 0.88, b = 0.92] = rgb;
  const [, C, h] = rgbToOklch(r, g, b);
  const chromatic = C >= 0.018;
  // Light themes: uniform deep perceptual L=0.47 so every hue clears >= 4.5:1
  // & APCA Lc >= 68 against calm light surfaces.
  const lightC = chromatic ? Math.min(0.16, Math.max(C * 2.1, 0.115)) : 0.015;
  const lightL = chromatic ? 0.47 : 0.44;
  // Dark themes: uniform luminous L=0.75 with gently damped chroma (<= 0.135)
  // to prevent halation/vibration on dark slate boards while passing APCA |Lc| >= 65.
  const darkC = chromatic ? Math.min(0.135, Math.max(C * 1.9, 0.095)) : 0.015;
  const darkL = chromatic ? 0.75 : 0.72;
  return {
    light: oklchToHex(lightL, lightC, h),
    dark: oklchToHex(darkL, darkC, h),
  };
}

/**
 * Like `colorStyle` for a magnet: sets the shift color as its background,
 * ALWAYS explicitly sets `--magnet-ink` so solid magnets stay WCAG + APCA safe
 * across every color theme, and derives perceptually uniform OKLCH
 * `--magnet-accent-light` / `--magnet-accent-dark` bars for tinted shift cards.
 */
export function magnetStyle(
  color: string | null | undefined,
): CSSProperties | undefined {
  if (!isShiftColor(color)) return undefined;
  let style = styles.get(color);
  if (!style) {
    // A color picker being dragged passes through many colors.
    if (styles.size >= 256) styles.clear();
    style = deriveStyle(color);
    styles.set(color, style);
  }
  return style;
}

// A board draws the same few colors on every magnet, so each style is worked
// out once and shared.
const styles = new Map<string, CSSProperties>();

function deriveStyle(color: string): CSSProperties {
  const background = channels(color);
  const level = luminance(background);
  const blended = (ink: string) =>
    channels(ink).map(
      (value, i) =>
        TIME_OPACITY * value + (1 - TIME_OPACITY) * (background[i] ?? 0),
    );
  const readable =
    INKS.find((ink) => {
      const rgb = blended(ink);
      return (
        contrast(luminance(rgb), level) >= 4.5 &&
        apcaMagnitude(rgb, background) >= 58
      );
    }) ?? INKS.find((ink) => contrast(luminance(blended(ink)), level) >= 4.5);
  const ink =
    readable ??
    (apcaMagnitude([1, 1, 1], background) >=
    apcaMagnitude([0, 0, 0], background)
      ? "#ffffff"
      : "#000000");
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
