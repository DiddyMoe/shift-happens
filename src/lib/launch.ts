import { routeByKey } from "./appManifest";

const KEY = "shifthappens.launched";

/**
 * Opens the app on the Inbox, once per launch. Session storage lasts for as
 * long as the window, so reloading the page keeps the screen you were on. Any
 * address other than the plain Schedule one is a screen you asked for.
 */
export function openOnInbox() {
  try {
    if (window.sessionStorage.getItem(KEY)) return;
    window.sessionStorage.setItem(KEY, "true");
  } catch {
    // Without session storage a reload also opens the Inbox.
  }
  if (["", "#", "#/"].includes(window.location.hash))
    window.history.replaceState(
      window.history.state,
      "",
      `#${routeByKey.inbox.path}`,
    );
}
