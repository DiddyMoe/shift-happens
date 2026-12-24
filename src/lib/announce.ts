import { useEffect, useRef } from "react";
import type { Feedback } from "./recordFeedback";

/**
 * Screen reader announcements.
 *
 * A live region announces changes to its content, so it must already be in
 * the page, empty, before the text arrives. A notice that mounts with its text
 * already inside (`{message && <p role="status">…</p>}`) is announced by some
 * screen readers and missed by others. Visual notices therefore call
 * `announce` (or `useAnnouncement`) and carry no live role of their own, and
 * the text is read from one of two persistent, visually hidden regions here.
 *
 * A modal `<dialog>` makes the rest of the page inert, and inert content is
 * not announced, so each announcement moves its region into the top open modal
 * dialog first and fills it a moment later.
 */
type Politeness = "polite" | "assertive";

const regions = new Map<Politeness, HTMLElement>();
const timers = new Map<Politeness, number>();
/**
 * Messages waiting for the region to fill. Two notices can speak in the same
 * moment, such as an undo result and the sheet's "Checking…" line, so both
 * are read together rather than the second replacing the first.
 */
const queues = new Map<Politeness, string[]>();
/** Long enough for the accessibility tree to register the emptied region. */
const FILL_DELAY_MS = 150;

function regionFor(politeness: Politeness): HTMLElement {
  let region = regions.get(politeness);
  if (!region) {
    region = document.createElement("div");
    region.className = "visually-hidden";
    region.setAttribute("aria-live", politeness);
    region.setAttribute("aria-atomic", "true");
    regions.set(politeness, region);
  }
  return region;
}

function host(): HTMLElement {
  const modals = document.querySelectorAll<HTMLDialogElement>("dialog:modal");
  // Nested modals open later in document order, so the last one is on top.
  return modals[modals.length - 1] ?? document.body;
}

/** Moves `region` into the current host; returns whether it had to move. */
function place(region: HTMLElement): boolean {
  const parent = host();
  if (region.parentElement === parent) return false;
  parent.append(region);
  return true;
}

/** Empties the region, then fills it with the queue a moment later. */
function wait(politeness: Politeness) {
  const region = regionFor(politeness);
  place(region);
  // Emptying first lets the same text be announced again.
  region.textContent = "";
  window.clearTimeout(timers.get(politeness));
  timers.set(
    politeness,
    window.setTimeout(() => fill(politeness), FILL_DELAY_MS),
  );
}

function fill(politeness: Politeness) {
  timers.delete(politeness);
  const region = regionFor(politeness);
  // A modal that opened or closed since then left the region in an inert
  // or hidden spot. A dialog's own effect shows it after the effects of the
  // notices inside it run, so this happens for any notice present when a
  // dialog opens.
  if (place(region)) return wait(politeness);
  region.textContent = (queues.get(politeness) ?? []).join(" ");
  queues.delete(politeness);
}

/** Reads `message` aloud once. Errors that need action now use "assertive". */
export function announce(message: string, politeness: Politeness = "polite") {
  const text = message.trim();
  if (!text) return;
  const queue = queues.get(politeness);
  if (queue) {
    // Joins the fill already on its way, without putting it off.
    if (!queue.includes(text)) queue.push(text);
    return;
  }
  queues.set(politeness, [text]);
  wait(politeness);
}

const readFeedback = new WeakSet<Feedback>();

/**
 * Reads the result of a change aloud once, however many notices show it. The
 * board can read a result before the shift sheet opens with the same one, and
 * stepping to another shift opens a new sheet with it.
 */
export function announceFeedback(feedback: Feedback) {
  if (readFeedback.has(feedback)) return;
  readFeedback.add(feedback);
  announce(feedback.message, feedback.failed ? "assertive" : "polite");
}

/** Drops `message` if it has not been read yet, such as a brief "Loading…". */
export function withdraw(message: string, politeness: Politeness = "polite") {
  const queue = queues.get(politeness);
  const text = message.trim();
  if (!queue?.includes(text)) return;
  const rest = queue.filter((queued) => queued !== text);
  if (rest.length) return queues.set(politeness, rest);
  queues.delete(politeness);
  window.clearTimeout(timers.get(politeness));
  timers.delete(politeness);
}

/**
 * Announces `message` whenever `key` changes; the key defaults to the text.
 * Pass the feedback object as the key so a repeated "Saved." is read again.
 */
export function useAnnouncement(
  message: string | null | undefined,
  politeness: Politeness = "polite",
  key: unknown = message,
) {
  const announced = useRef<unknown>(undefined);
  const last = useRef<{ message: string; politeness: Politeness } | null>(null);
  useEffect(() => {
    if (!message) {
      // A notice that clears and comes back with the same text is new, and
      // one that cleared before it was read is no longer true.
      announced.current = undefined;
      if (last.current) withdraw(last.current.message, last.current.politeness);
      last.current = null;
      return;
    }
    if (Object.is(announced.current, key)) return;
    // New text from the same notice replaces its unread old text.
    if (last.current) withdraw(last.current.message, last.current.politeness);
    announced.current = key;
    last.current = { message, politeness };
    announce(message, politeness);
  }, [message, politeness, key]);
}
