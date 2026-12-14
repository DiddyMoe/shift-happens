import { WindowCloseGuard } from "./WindowCloseGuard";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router";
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
// WebView2 handles HTML drag-and-drop for shift cards. Keep files and links
// dropped from outside the app from navigating away from an open draft.
window.addEventListener("drop", (event) => {
  if (
    !(
      event.target instanceof HTMLInputElement && event.target.type === "file"
    ) &&
    event.dataTransfer?.types.some(
      (t) => t === "Files" || t === "text/uri-list",
    )
  )
    event.preventDefault();
});
// Keep desktop hash URLs while allowing editors to block navigation,
// including Back and Quick Jump, before their draft is unmounted.
const router = createHashRouter([{ path: "*", element: <StartupGate /> }]);
createRoot(root).render(
  <>
    <WindowCloseGuard />
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>
  </>,
);
