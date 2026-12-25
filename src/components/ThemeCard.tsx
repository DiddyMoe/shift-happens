import type { ThemeDefinition, ThemePreference } from "../lib/themes";

export function ThemeCard({
  theme,
  selected,
  onSelect,
  showActive = false,
}: {
  theme: ThemeDefinition;
  selected: boolean;
  onSelect: (id: ThemePreference) => void;
  showActive?: boolean;
}) {
  const [wall, board, ink, highlight] = theme.swatches;
  const isDark = theme.colorScheme === "dark";
  const isHighContrast = theme.id.startsWith("high-contrast");
  const isCvd = theme.id === "colorblind-safe";
  const isSystem = theme.id === "system";

  // Represent the unified time-of-day shift palette (Day / Evening / Night) inside each preview.
  const cards = isCvd
    ? [
        { bg: "#d6eef8", edge: "#0072b2" },
        { bg: "#fde6b8", edge: "#d55e00" },
        { bg: "#0d2238", edge: "#0d2238" },
      ]
    : isDark
      ? [
          { bg: "#a9c6ee", edge: "#dbe8fb" },
          { bg: "#5e4a9c", edge: "#b9a6ee" },
          { bg: "#07101a", edge: "#7d97ad" },
        ]
      : [
          { bg: "#d6e4f8", edge: "#2a5b9a" },
          { bg: "#c9b9ec", edge: "#4b3587" },
          { bg: "#22384b", edge: "#22384b" },
        ];

  return (
    <button
      type="button"
      className={selected ? "theme-card is-active" : "theme-card"}
      aria-pressed={selected}
      onClick={() => onSelect(theme.id)}
    >
      <span
        className="theme-card-mini-ui"
        style={{
          background: isSystem
            ? "linear-gradient(135deg, #0f1820 50%, #e3e8eb 50%)"
            : wall,
        }}
        aria-hidden="true"
      >
        <span className="theme-mini-rail">
          <span className="theme-mini-bar" style={{ background: highlight }} />
          <span className="theme-mini-bar is-dim" style={{ background: ink }} />
          <span className="theme-mini-bar is-dim" style={{ background: ink }} />
        </span>
        <span
          className="theme-mini-board"
          style={{
            background: isSystem
              ? "linear-gradient(135deg, #1b242c 50%, #f5f7f8 50%)"
              : board,
          }}
        >
          <span className="theme-mini-head">
            <span className="theme-mini-title" style={{ background: ink }} />
            <span
              className="theme-mini-cta"
              style={{ background: highlight }}
            />
          </span>
          <span className="theme-mini-magnets">
            {cards.map((card, index) => (
              <span
                key={index}
                style={{
                  background: card.bg,
                  borderLeft: `3px solid ${card.edge}`,
                  borderTop: isHighContrast ? `1px solid ${ink}` : undefined,
                  borderRight: isHighContrast ? `1px solid ${ink}` : undefined,
                  borderBottom: isHighContrast ? `1px solid ${ink}` : undefined,
                }}
              />
            ))}
          </span>
        </span>
      </span>
      <span className="theme-card-meta">
        <strong>{theme.name}</strong>
        {(theme.badge || (selected && showActive)) && (
          <span className="cluster">
            {theme.badge && <span className="tag">{theme.badge}</span>}
            {selected && showActive && (
              <span className="tag tag-current">Active</span>
            )}
          </span>
        )}
      </span>
      <span className="theme-card-desc">{theme.description}</span>
    </button>
  );
}
