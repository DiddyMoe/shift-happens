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
  return (
    <button
      type="button"
      className={selected ? "theme-card is-active" : "theme-card"}
      aria-pressed={selected}
      onClick={() => onSelect(theme.id)}
    >
      <span
        className="theme-card-mini-ui"
        style={{ background: wall }}
        aria-hidden="true"
      >
        <span className="theme-mini-rail">
          <span className="theme-mini-bar" style={{ background: highlight }} />
          <span className="theme-mini-bar is-dim" style={{ background: ink }} />
          <span className="theme-mini-bar is-dim" style={{ background: ink }} />
        </span>
        <span className="theme-mini-board" style={{ background: board }}>
          <span className="theme-mini-head">
            <span className="theme-mini-title" style={{ background: ink }} />
            <span
              className="theme-mini-cta"
              style={{ background: highlight }}
            />
          </span>
          <span className="theme-mini-magnets">
            <span style={{ background: "#dbeafe" }} />
            <span style={{ background: "#ccfbf1" }} />
            <span style={{ background: "#fde68a" }} />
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
