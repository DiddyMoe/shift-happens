import { useId } from "react";
import {
  CURATED_SHIFT_COLORS,
  defaultMagnetColor,
  isShiftColor,
  magnetStyle,
} from "../lib/magnetColor";

/** The template's board color: curated presets, custom picker/hex, reset, and live magnet preview. */
export function BoardColorField({
  color,
  title,
  time,
  onChange,
}: {
  color: string | null;
  /** The magnet's title and time, as the board shows them. */
  title: string;
  time: string;
  onChange: (color: string | null) => void;
}) {
  const helpId = useId();
  const invalidHex = Boolean(color && !isShiftColor(color));
  return (
    <div className="tpl-color">
      <div className="tpl-color-field">
        <div className="tpl-palette-head">
          <span className="tpl-palette-label">Preset board colors</span>
          {color && (
            <button
              type="button"
              className="btn-link"
              onClick={() => onChange(null)}
            >
              Reset to neutral
            </button>
          )}
        </div>
        <div
          className="tpl-swatches"
          role="group"
          aria-label="Preset shift colors"
        >
          {CURATED_SHIFT_COLORS.map((preset) => {
            const active =
              color !== null &&
              color.toUpperCase() === preset.hex.toUpperCase();
            return (
              <button
                key={preset.hex}
                type="button"
                className={`tpl-swatch-btn${active ? " is-active" : ""}`}
                style={magnetStyle(preset.hex)}
                title={`${preset.name} (${preset.hex})`}
                aria-label={`${preset.name} (${preset.hex})`}
                aria-pressed={active}
                onClick={() => onChange(preset.hex)}
              >
                <span className="tpl-swatch-rail" aria-hidden="true" />
              </button>
            );
          })}
        </div>
        <label>
          Custom color (optional)
          <span className="tpl-color-row">
            <input
              placeholder="#DBEAFE"
              maxLength={32}
              aria-describedby={helpId}
              aria-invalid={invalidHex || undefined}
              ref={(input) => {
                input?.setCustomValidity(
                  invalidHex ? "Enter a 6-digit hex color like #DBEAFE." : "",
                );
              }}
              value={color ?? ""}
              onChange={(e) => onChange(e.target.value || null)}
            />
            <input
              type="color"
              aria-label="Pick a custom board color"
              value={
                isShiftColor(color) ? color.toLowerCase() : defaultMagnetColor()
              }
              onChange={(e) => onChange(e.target.value.toUpperCase())}
            />
          </span>
        </label>
        <p className="field-help" id={helpId}>
          {invalidHex
            ? "Enter a 6-digit hex color like #DBEAFE, or choose a preset above."
            : "Pick a preset, use the color picker, or leave blank for a neutral magnet."}
        </p>
      </div>
      <div className="tpl-color-preview" aria-hidden="true">
        <span className="fine-print">Preview on the board</span>
        <div className="magnet" style={magnetStyle(color)}>
          <span className="magnet-tab" aria-hidden="true" />
          <span className="magnet-title">
            <span>{title || "Shift preview"}</span>
          </span>
          <span className="magnet-time">{time}</span>
        </div>
      </div>
    </div>
  );
}
