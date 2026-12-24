import { useId, useRef } from "react";
import {
  CURATED_SHIFT_COLORS,
  defaultMagnetColor,
  isShiftColor,
  magnetStyle,
} from "../lib/magnetColor";

/** The shift's card color in the classic layout: ready-made colors, any other color, or none, with a card to show it. */
export function BoardColorField({
  color,
  title,
  time,
  onChange,
}: {
  color: string | null;
  /** The card's title and time, as the classic layout shows them. */
  title: string;
  time: string;
  onChange: (color: string | null) => void;
}) {
  const helpId = useId();
  const hexInput = useRef<HTMLInputElement>(null);
  const invalidHex = Boolean(color && !isShiftColor(color));
  return (
    <div className="tpl-color">
      <div className="tpl-color-field">
        <div className="tpl-palette-head">
          <span className="tpl-palette-label">Ready-made colors</span>
          {color && (
            <button
              type="button"
              className="btn-link"
              onClick={() => {
                onChange(null);
                // This button goes away with the color.
                hexInput.current?.focus();
              }}
            >
              Use no color
            </button>
          )}
        </div>
        <div
          className="tpl-swatches"
          role="group"
          aria-label="Ready-made card colors"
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
                title={preset.name}
                aria-label={preset.name}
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
                hexInput.current = input;
                input?.setCustomValidity(
                  invalidHex ? "Enter a 6-digit hex color like #DBEAFE." : "",
                );
              }}
              value={color ?? ""}
              onChange={(e) => onChange(e.target.value || null)}
            />
            <input
              type="color"
              aria-label="Pick any color"
              value={
                isShiftColor(color) ? color.toLowerCase() : defaultMagnetColor()
              }
              onChange={(e) => onChange(e.target.value.toUpperCase())}
            />
          </span>
        </label>
        <p className="field-help" id={helpId}>
          {invalidHex
            ? "Enter a 6-digit hex color like #DBEAFE, or choose one above."
            : "Choose one above, pick any color, or leave it blank for a plain card."}
        </p>
      </div>
      <div className="tpl-color-preview" aria-hidden="true">
        <span className="fine-print">How the card looks</span>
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
