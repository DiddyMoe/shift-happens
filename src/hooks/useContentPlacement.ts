import { useEffectEvent, useLayoutEffect, type RefObject } from "react";

/** The button or link of the app shell under a point, even while an open
 * dialog makes the shell ignore the pointer. */
function shellControlAt(x: number, y: number) {
  const controls = document.querySelectorAll<HTMLElement>(
    ".app-shell :is(a[href], button)",
  );
  return [...controls].find((control) => {
    if (control.closest(".main-content")) return false;
    const box = control.getBoundingClientRect();
    return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
  });
}

/**
 * Lays the dialog around `inside` over the page content, so it reads as a page
 * and the navigation beside it stays in view. A click on that navigation calls
 * `onLeave` with the control, which the dialog's owner can press once closed.
 */
export function useContentPlacement(
  inside: RefObject<HTMLElement | null>,
  onLeave: (control: HTMLElement) => void,
) {
  const leave = useEffectEvent(onLeave);
  useLayoutEffect(() => {
    const dialog = inside.current?.closest("dialog");
    const content = document.querySelector(".main-content");
    if (!dialog || !content) return;
    const place = () => {
      const { left, top, width, height } = content.getBoundingClientRect();
      // The shell has no size while its dialog prints.
      if (!width || !height) return;
      dialog.style.setProperty("--content-left", `${left}px`);
      dialog.style.setProperty("--content-top", `${top}px`);
      dialog.style.setProperty("--content-width", `${width}px`);
      dialog.style.setProperty("--content-height", `${height}px`);
    };
    const click = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const control = shellControlAt(event.clientX, event.clientY);
      if (control) leave(control);
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(content);
    dialog.addEventListener("click", click);
    return () => {
      resized.disconnect();
      dialog.removeEventListener("click", click);
    };
  }, [inside]);
}
