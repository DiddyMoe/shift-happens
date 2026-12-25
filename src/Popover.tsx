import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * A button that shows a small panel of choices in the top layer. It uses the
 * native `popover` attribute, so Escape and a click outside close it.
 *
 * Choosing a link or button in the panel closes it before the choice's own
 * click handler runs: focus moves to the button first, so a dialog opened by
 * the choice restores focus to the button rather than to a hidden item.
 */
export function Popover({
  label,
  ariaLabel,
  title,
  className = "btn",
  disabled = false,
  align = "right",
  side = "bottom",
  panelLabel,
  panelClassName,
  children,
}: {
  label: ReactNode;
  ariaLabel?: string | undefined;
  title?: string | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
  /** Which edge of the trigger the panel aligns to when `side="bottom"`. */
  align?: "left" | "right" | undefined;
  /** `"bottom"` opens below/above the trigger; `"right"` flies out beside a left rail. */
  side?: "bottom" | "right" | undefined;
  /** Names the panel for assistive technology. */
  panelLabel: string;
  panelClassName?: string | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const openedByPointer = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const place = useCallback(
    (measure = true) => {
      const anchor = button.current?.getBoundingClientRect();
      const element = panel.current;
      if (!anchor || !element) return;
      // Read size before writing position so scrolling needs only one layout.
      const box = measure ? element.getBoundingClientRect() : null;
      const bottomLimit = window.innerHeight - 38;
      const effectiveSide =
        side === "right" && window.innerWidth <= 560 ? "bottom" : side;
      if (effectiveSide === "right") {
        const preferredLeft = Math.round(anchor.right + 8);
        const maxLeft = box
          ? Math.max(8, Math.round(window.innerWidth - box.width - 8))
          : preferredLeft;
        const left = Math.min(preferredLeft, maxLeft);
        let top = Math.round(anchor.top);
        if (box && top + box.height > bottomLimit) {
          top = Math.max(8, Math.round(anchor.bottom - box.height));
        }
        if (box && top + box.height > bottomLimit) {
          top = Math.max(8, Math.round(bottomLimit - box.height));
        }
        element.style.left = `${left}px`;
        element.style.right = "auto";
        element.style.top = `${Math.floor(top)}px`;
        return;
      }
      let top = Math.round(anchor.bottom + 4);
      if (box && top + box.height > bottomLimit) {
        const above = anchor.top - box.height - 4;
        // A long menu can be taller than the space on either side.
        top = above >= 8 ? above : Math.max(8, bottomLimit - box.height);
      }
      element.style.top = `${Math.floor(top)}px`;
      if (align === "left") {
        const preferredLeft = Math.max(8, Math.round(anchor.left));
        const maxLeft = box
          ? Math.max(8, Math.round(window.innerWidth - box.width - 8))
          : preferredLeft;
        element.style.left = `${Math.min(preferredLeft, maxLeft)}px`;
        element.style.right = "auto";
      } else {
        const right = Math.max(8, Math.round(window.innerWidth - anchor.right));
        const alignLeft = box && window.innerWidth - right - box.width < 8;
        element.style.left = alignLeft ? "8px" : "auto";
        element.style.right = alignLeft ? "auto" : `${right}px`;
      }
    },
    [align, side],
  );
  function close() {
    button.current?.focus();
    if (panel.current?.matches(":popover-open")) panel.current.hidePopover();
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return;
    const target = event.target as HTMLElement | null;
    const isTextInput =
      target instanceof HTMLInputElement &&
      target.type !== "checkbox" &&
      target.type !== "radio";
    if (isTextInput && (event.key === "Home" || event.key === "End")) return;
    const items = Array.from(
      panel.current?.querySelectorAll<HTMLElement>(
        '.menu-item:not(:disabled):not([aria-disabled="true"]), .plan-picker-item:not(:disabled), [role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    if (items.length === 0) return;
    const idx = target ? items.indexOf(target) : -1;
    if (isTextInput && event.key === "ArrowDown") {
      event.preventDefault();
      items[0]?.focus();
      return;
    }
    // Opening with the pointer leaves focus on the panel, before every item.
    const onPanel = target === panel.current;
    if (isTextInput || (idx < 0 && !onPanel)) return;
    event.preventDefault();
    if (event.key === "Home") items[0]?.focus();
    else if (event.key === "End" || (onPanel && event.key === "ArrowUp"))
      items.at(-1)?.focus();
    else if (event.key === "ArrowDown")
      items[(idx + 1) % items.length]?.focus();
    else items[(idx - 1 + items.length) % items.length]?.focus();
  }
  useEffect(() => {
    if (!expanded) return;
    const anchor = button.current;
    const menu = panel.current;
    if (!anchor || !menu) return;
    let frame = 0;
    function reposition() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!panel.current?.matches(":popover-open")) return;
        place();
      });
    }
    const resize = new ResizeObserver(reposition);
    resize.observe(menu);
    for (let node: HTMLElement | null = anchor; node; node = node.parentElement)
      resize.observe(node);
    function onScroll(event: Event) {
      if (event.target instanceof Node && event.target.contains(anchor))
        reposition();
    }
    window.addEventListener("scroll", onScroll, true);
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting && menu.matches(":popover-open"))
        menu.hidePopover();
    });
    visibility.observe(anchor);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      visibility.disconnect();
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [expanded, place]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        disabled={disabled}
        aria-label={ariaLabel}
        title={title}
        aria-expanded={expanded}
        aria-controls={id}
        popoverTarget={id}
        onClick={(event) => {
          openedByPointer.current = event.detail > 0;
        }}
      >
        {label}
      </button>
      <div
        ref={panel}
        id={id}
        tabIndex={-1}
        popover="auto"
        role="group"
        aria-label={panelLabel}
        className={panelClassName ? `popover ${panelClassName}` : "popover"}
        onKeyDown={onKeyDown}
        onClickCapture={(event) => {
          const item =
            event.target instanceof Element
              ? event.target.closest("a[href], button")
              : null;
          if (
            item &&
            panel.current?.contains(item) &&
            !item.closest("[data-popover-keep-open]")
          )
            close();
        }}
        onBeforeToggle={(event) => {
          if (event.newState === "open") place(false);
        }}
        onToggle={(event) => {
          const open = event.newState === "open";
          setExpanded(open);
          if (open) {
            place();
            if (openedByPointer.current) {
              panel.current?.focus({ preventScroll: true });
            } else {
              panel.current
                ?.querySelector<HTMLElement>(
                  "a[href], button:enabled, input:enabled:not([type=hidden]), select:enabled, textarea:enabled, summary",
                )
                ?.focus();
            }
          } else if (
            !document.activeElement ||
            document.activeElement === document.body ||
            panel.current?.contains(document.activeElement)
          )
            button.current?.focus({ preventScroll: true });
        }}
      >
        {children}
      </div>
    </>
  );
}

/** The downward chevron on a button that opens a popover. */
export function MenuChevron() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m4 6 4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
