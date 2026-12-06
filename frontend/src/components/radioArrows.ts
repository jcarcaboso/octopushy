import type { KeyboardEvent } from "react";

/**
 * A radio group's arrow keys, for a group of buttons with role="radio": each arrow moves to the next or previous one and
 * picks it, as a radio group does. Put it on the group's onKeyDown; give the checked one tabIndex 0 and the rest -1.
 */
export function radioArrows(event: KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const cards = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const at = cards.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  const next = cards[(at + step + cards.length) % cards.length];
  next.focus();
  next.click();
}
