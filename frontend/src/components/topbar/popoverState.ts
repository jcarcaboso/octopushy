import { useCallback, useId, useRef, useState, type RefObject } from "react";

/** An open native dialog: a confirmation opened from a popover keeps the popover while it is up. */
export const dialogOpen = () => Boolean(document.querySelector("dialog[open]"));

/**
 * Something is open over the page: a native dialog (a confirmation, the command bar) or a top bar popover. A page's own
 * keys (Escape closing its panel, j and k, o) step aside while one is.
 */
export const overlayOpen = () => Boolean(document.querySelector("dialog[open], [data-overlay]"));

export interface PopoverState {
  open: boolean;
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  show: () => void;
  close: (refocus?: boolean) => void;
  toggle: () => void;
}

/** Open or closed, the trigger button it hangs from, and its id for aria-controls. */
export function usePopover(): PopoverState {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) anchor.current?.focus();
  }, []);
  return { open, id, anchor, show: () => setOpen(true), close, toggle: () => setOpen((o) => !o) };
}

/**
 * What the trigger button needs: its ref, aria-expanded and aria-controls, and the toggle. With `section`, the id of a
 * page section holding the same rows (Home's), a press scrolls to that section while it is on the page instead.
 */
export const triggerProps = (pop: PopoverState, section?: string) => ({
  ref: pop.anchor,
  "aria-expanded": pop.open,
  "aria-controls": pop.id,
  onClick: () => {
    const target = section ? document.getElementById(section) : null;
    if (!target) return pop.toggle();
    pop.close();
    target.scrollIntoView?.({ block: "start", behavior: "smooth" });
    target.focus({ preventScroll: true });
  },
});

