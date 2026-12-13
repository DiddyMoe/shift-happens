import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { StartupGate } from "./StartupGate";
import {
  applyShiftCardStyle,
  applyTheme,
  rememberedShiftCardStyle,
  rememberedTheme,
} from "./lib/theme";
import "./styles/index.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("The application root is missing.");
}

applyTheme(rememberedTheme());
applyShiftCardStyle(rememberedShiftCardStyle());
createRoot(root).render(
  <StrictMode>
    <StartupGate />
  </StrictMode>,
);
