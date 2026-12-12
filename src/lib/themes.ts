export type ThemeCategory =
  | "Adaptive"
  | "Classic"
  | "Calm Clinical & Light"
  | "Focused Dark"
  | "Accessibility";

export interface ThemeDefinition {
  readonly id: ThemePreference;
  readonly name: string;
  readonly category: ThemeCategory;
  readonly description: string;
  readonly badge?: string;
  /** Preview colors: [wall, board, ink, highlight]. */
  readonly swatches: readonly [string, string, string, string];
  readonly colorScheme: "dark" | "light" | "system";
}

export const THEME_IDS = [
  "system",
  "dark",
  "light",
  "clinical-calm",
  "paper-sepia",
  "catppuccin-latte",
  "rose-pine-dawn",
  "solarized-light",
  "everforest-light",
  "nord",
  "catppuccin-mocha",
  "tokyo-night",
  "gruvbox-dark",
  "rose-pine",
  "solarized-dark",
  "dracula",
  "high-contrast-dark",
  "high-contrast-light",
  "colorblind-safe",
] as const;

export type ThemePreference = (typeof THEME_IDS)[number];

export const THEME_CATEGORIES: readonly ThemeCategory[] = [
  "Adaptive",
  "Classic",
  "Calm Clinical & Light",
  "Focused Dark",
  "Accessibility",
];

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: "system",
    name: "Follow Windows",
    category: "Adaptive",
    description: "Matches your Windows light or dark mode automatically.",
    badge: "Auto",
    swatches: ["#0f1820", "#16222c", "#e3e8eb", "#f4d35e"],
    colorScheme: "system",
  },
  {
    id: "dark",
    name: "Slate Dark",
    category: "Classic",
    description: "Default cool slate designed for calm daily scheduling.",
    badge: "Default",
    swatches: ["#0f1820", "#16222c", "#e8eef2", "#f4d35e"],
    colorScheme: "dark",
  },
  {
    id: "light",
    name: "Crisp Light",
    category: "Classic",
    description: "Clean daylight board with classic blueprint navy links.",
    swatches: ["#e3e8eb", "#fdfdfc", "#16202a", "#1b4e9b"],
    colorScheme: "light",
  },
  {
    id: "clinical-calm",
    name: "Clinical Calm",
    category: "Calm Clinical & Light",
    description:
      "Low-glare exam-room neutral with restful clinical teal accents.",
    badge: "Low Glare",
    swatches: ["#e4f0f0", "#f5fafa", "#14313a", "#0e7c86"],
    colorScheme: "light",
  },
  {
    id: "paper-sepia",
    name: "Warm Paper",
    category: "Calm Clinical & Light",
    description:
      "Soft book-paper cream and espresso ink for long schedule reviews.",
    badge: "Eye Comfort",
    swatches: ["#ebe0ca", "#faf3e3", "#3d3122", "#c98524"],
    colorScheme: "light",
  },
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    category: "Calm Clinical & Light",
    description: "Soothing pastel light palette with crisp sapphire accents.",
    swatches: ["#dce0e8", "#eff1f5", "#4c4f69", "#1e66f5"],
    colorScheme: "light",
  },
  {
    id: "rose-pine-dawn",
    name: "Rosé Pine Dawn",
    category: "Calm Clinical & Light",
    description: "Warm parchment and muted plum paired with deep pine.",
    swatches: ["#f2e9e1", "#faf4ed", "#575279", "#286983"],
    colorScheme: "light",
  },
  {
    id: "solarized-light",
    name: "Solarized Light",
    category: "Calm Clinical & Light",
    description: "Precision luminance ratios engineered to reduce glare.",
    swatches: ["#eee8d5", "#fdf6e3", "#073642", "#268bd2"],
    colorScheme: "light",
  },
  {
    id: "everforest-light",
    name: "Everforest Light",
    category: "Calm Clinical & Light",
    description: "Warm sage-neutral canvas that keeps eyes relaxed.",
    swatches: ["#e6e2cc", "#f3efe0", "#3c474d", "#8da101"],
    colorScheme: "light",
  },
  {
    id: "nord",
    name: "Nord Polar",
    category: "Focused Dark",
    description: "Arctic north-blue slate with snow-white ink and frost.",
    swatches: ["#242933", "#2e3440", "#eceff4", "#88c0d0"],
    colorScheme: "dark",
  },
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    category: "Focused Dark",
    description: "Velvety pastel dark theme with soft lavender-white ink.",
    swatches: ["#181825", "#1e1e2e", "#cdd6f4", "#89b4fa"],
    colorScheme: "dark",
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    category: "Focused Dark",
    description: "Deep midnight indigo with luminous blue highlights.",
    swatches: ["#16161e", "#1a1b26", "#c0caf5", "#7aa2f7"],
    colorScheme: "dark",
  },
  {
    id: "gruvbox-dark",
    name: "Gruvbox Warm",
    category: "Focused Dark",
    description: "Warm earthy charcoal with cream text and gold highlights.",
    swatches: ["#1d2021", "#282828", "#ebdbb2", "#fabd2f"],
    colorScheme: "dark",
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    category: "Focused Dark",
    description: "Cozy twilight plum with lilac ink and foam teal.",
    swatches: ["#14121d", "#191724", "#e0def4", "#9ccfd8"],
    colorScheme: "dark",
  },
  {
    id: "solarized-dark",
    name: "Solarized Dark",
    category: "Focused Dark",
    description: "Deep marine teal crafted for dim night-shift stations.",
    swatches: ["#00212b", "#002b36", "#e6e0cc", "#5bb0ec"],
    colorScheme: "dark",
  },
  {
    id: "dracula",
    name: "Dracula",
    category: "Focused Dark",
    description: "High-clarity dark charcoal with crisp violet and cyan.",
    swatches: ["#21222c", "#282a36", "#f8f8f2", "#bd93f9"],
    colorScheme: "dark",
  },
  {
    id: "high-contrast-dark",
    name: "High Contrast Dark",
    category: "Accessibility",
    description: "Maximum legibility on pure black with crisp borders.",
    badge: "WCAG AAA",
    swatches: ["#000000", "#050505", "#ffffff", "#ffd700"],
    colorScheme: "dark",
  },
  {
    id: "high-contrast-light",
    name: "High Contrast Light",
    category: "Accessibility",
    description: "Pure white surface, pure black ink, and bold 7:1+ borders.",
    badge: "WCAG AAA",
    swatches: ["#e6e6e6", "#ffffff", "#000000", "#004c99"],
    colorScheme: "light",
  },
  {
    id: "colorblind-safe",
    name: "Colorblind Safe",
    category: "Accessibility",
    description:
      "Okabe-Ito blue, teal, and vermilion palette safe for all CVD types.",
    badge: "CVD Safe · AAA",
    swatches: ["#e6ecf2", "#fafcfe", "#0072b2", "#b34700"],
    colorScheme: "light",
  },
];

/** Curated starter set shown inside the Welcome Guide (keeps onboarding focused). */
export const WELCOME_CURATED_THEME_IDS: readonly ThemePreference[] = [
  "dark",
  "clinical-calm",
  "paper-sepia",
  "nord",
  "catppuccin-mocha",
  "colorblind-safe",
];

/** Compact quick-pick set shown in the sidebar theme popover. */
export const QUICK_THEME_IDS: readonly ThemePreference[] = [
  "system",
  "dark",
  "light",
  "clinical-calm",
  "paper-sepia",
  "nord",
  "catppuccin-mocha",
  "colorblind-safe",
];

const THEME_ID_SET: ReadonlySet<string> = new Set(THEME_IDS);

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && THEME_ID_SET.has(value);
}

export function getThemeDefinition(id: ThemePreference): ThemeDefinition {
  return THEMES.find((t) => t.id === id) ?? THEMES[1]!;
}
