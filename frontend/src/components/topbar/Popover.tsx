import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { dialogOpen, type PopoverState } from "./popoverState";

/** Below this width a popover takes the width of the screen, less a margin. */
const PHONE = 720;

/**
 * A popover under the top bar, below its trigger: a flat step of graphite with a hairline edge, over a dimmed page.
 * It follows its trigger in the document, so Tab goes from the trigger into it. Escape closes it and gives the focus
 * back to the trigger; a press outside it closes it too, unless a confirmation it opened is up.
 */
export function Popover({ pop, label, className = "", dim = true, children }: {
  pop: PopoverState;
  label: string;
  className?: string;
  /** Dim the page under it, as Deck does for the counts and the sync. */
  dim?: boolean;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const [place, setPlace] = useState<{ top: number; right?: number; left?: number } | null>(null);
  const { open, anchor, close } = pop;

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const top = rect.bottom + 8;
      setPlace(window.innerWidth < PHONE ? { top, left: 8, right: 8 } : { top, right: Math.max(8, window.innerWidth - rect.right) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, anchor]);

  // The latest close, so the listeners below need not be added again on every render.
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  // Going anywhere closes it, as following one of its links does.
  const { key } = useLocation();
  const openedAt = useRef(key);
  useEffect(() => {
    if (open && key !== openedAt.current) closeRef.current();
    openedAt.current = key;
  }, [open, key]);

  useEffect(() => {
    if (!open) return;
    // Into the popover once, as it opens; Tab then goes through what it holds.
    panel.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (dialogOpen() || panel.current?.contains(target) || anchor.current?.contains(target)) return;
      closeRef.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || dialogOpen() || event.defaultPrevented) return;
      event.preventDefault();
      closeRef.current(true);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, anchor]);

  if (!open) return null;
  return (
    <>
      {dim ? <div className="pop-scrim" aria-hidden="true" /> : null}
      <section
        ref={panel}
        id={pop.id}
        className={`pop ${className}`}
        role="dialog"
        aria-label={label}
        data-overlay=""
        tabIndex={-1}
        style={place ? { top: place.top, right: place.right, left: place.left, maxHeight: `calc(100vh - ${place.top}px - 12px)` } : { visibility: "hidden" }}
      >
        {children}
      </section>
    </>
  );
}

/**
 * A confirmation opened from inside a popover, put at the end of the page so the popover's colours (the yellow of
 * Waiting, its buttons) do not reach it. React still sees it inside, so its events stay where they were.
 */
export function Detached({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}
