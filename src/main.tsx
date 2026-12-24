import { WindowCloseGuard } from "./WindowCloseGuard";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router";
import { StartupGate } from "./StartupGate";
import { openOnInbox } from "./lib/launch";
import { applyLayout, rememberedLayout } from "./lib/layout";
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

// Before a database has supplied a theme, the startup screens follow Windows.
applyTheme(rememberedTheme("system"));
applyShiftCardStyle(rememberedShiftCardStyle());
applyLayout(rememberedLayout());
// WebView2 handles HTML drag-and-drop for shift cards. Refuse files and links
// dragged in from outside: unless dragover is canceled the drop event never
// fires, and WebView2 navigates to the file, discarding any open draft.
function refuseOutsideDrop(event: DragEvent) {
  if (
    (event.target instanceof HTMLInputElement &&
      event.target.type === "file") ||
    !event.dataTransfer?.types.some(
      (t) => t === "Files" || t === "text/uri-list",
    )
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = "none";
}
window.addEventListener("dragover", refuseOutsideDrop, true);
window.addEventListener("drop", refuseOutsideDrop, true);
if (rememberedLayout() === "new") openOnInbox();
// Keep desktop hash URLs while allowing editors to block navigation,
// including Back and Find, before their draft is unmounted.
const router = createHashRouter([{ path: "*", element: <StartupGate /> }]);
createRoot(root).render(
  <>
    <WindowCloseGuard />
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>
  </>,
);
