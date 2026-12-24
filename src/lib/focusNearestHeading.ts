import type { MouseEvent } from "react";

function nearestHeading(control: HTMLElement) {
  for (let box = control.parentElement; box; box = box.parentElement) {
    const headings = box.querySelectorAll<HTMLElement>(
      ':is(h1, h2, h3)[tabindex="-1"]',
    );
    for (const heading of headings)
      if (heading.checkVisibility() && !heading.closest("[inert]"))
        return heading;
    if (box.matches("dialog, main")) return box;
  }
  return null;
}

/**
 * Moves focus off a button whose click removes it, so focus isn't lost: to the
 * closest heading that takes focus, or else to the dialog or page around it. A
 * mouse click doesn't scroll there.
 */
export function focusNearestHeading(event: MouseEvent<HTMLElement>) {
  nearestHeading(event.currentTarget)?.focus({
    preventScroll: event.detail > 0,
  });
}
