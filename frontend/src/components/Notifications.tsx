import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { useNotifications } from "../api/queries";
import type { NotificationItem } from "../api/types";
import { plural } from "../lib/format";
import { marks, pathOf } from "../lib/notifications";
import { paths } from "../lib/paths";
import { StatusMark } from "./Badge";

/** At most this many pop-ups at once; the rest of a burst is one line that opens the event history. */
const MAX_TOASTS = 3;
const TOAST_MS = 8_000;
/** Polls are ten seconds apart. A longer gap means the tab was away, and what happened meanwhile is not news any more. */
const AWAY_MS = 60_000;

/** One event as a line that leads to its run or resource, when it still has one. */
function Notice({ item, onFollow }: { item: NotificationItem; onFollow: () => void }) {
  const path = pathOf(item);
  const content = (
    <>
      <StatusMark status={marks[item.kind] ?? item.kind} decorative />
      <span className="notice__text">
        <span className="notice__title">{item.title}</span>
        {item.body ? <span className="notice__body">{item.body}</span> : null}
      </span>
    </>
  );
  return path ? (
    <Link to={path} className="notice" onClick={onFollow}>
      {content}
    </Link>
  ) : (
    <div className="notice">{content}</div>
  );
}

function Toast({ item, paused, onClose }: { item: NotificationItem; paused: boolean; onClose: (id: number) => void }) {
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => onClose(item.id), TOAST_MS);
    return () => clearTimeout(timer);
  }, [paused, onClose, item.id]);

  return (
    <li className="toast">
      <Notice item={item} onFollow={() => onClose(item.id)} />
      <button type="button" className="icon-button" aria-label={`Dismiss: ${item.title}`} onClick={() => onClose(item.id)}>
        <X size={15} aria-hidden="true" />
      </button>
      {/* The bar runs for as long as the timer above does. A pause restarts both, so it stands full meanwhile. */}
      <span
        className={paused ? "toast__timer" : "toast__timer toast__timer--running"}
        style={{ animationDuration: `${TOAST_MS}ms` }}
        aria-hidden="true"
      />
    </li>
  );
}

const noToasts: { shown: NotificationItem[]; more: number } = { shown: [], more: 0 };

/**
 * Pop-ups for the events that arrive while the page is open. Nothing pops up for what was already there on load or
 * happened while the tab was away: the event history under System keeps it all. What is wrong now is Down now's, in
 * the top bar, worked out from current state; these only say that something happened.
 */
export function Notifications() {
  const { data, dataUpdatedAt } = useNotifications();
  const items = data?.items ?? [];
  const [toasts, setToasts] = useState(noToasts);
  // The pop-ups wait while the pointer is on them or the focus is in them, whichever came first and whichever is left.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [last, setLast] = useState<{ at: number; ids: Set<number> } | null>(null);

  // Each answer from the server is compared with the one before it, while rendering: what it adds pops up.
  if (data && last?.at !== dataUpdatedAt) {
    setLast({ at: dataUpdatedAt, ids: new Set(items.map((item) => item.id)) });
    const fresh = last && dataUpdatedAt - last.at <= AWAY_MS ? items.filter((item) => !last.ids.has(item.id)) : [];
    if (fresh.length > 0) {
      const all = [...fresh, ...toasts.shown];
      setToasts({ shown: all.slice(0, MAX_TOASTS), more: toasts.more + Math.max(0, all.length - MAX_TOASTS) });
    }
  }

  const dismiss = useCallback((id: number) => {
    // A pop-up that goes takes the focus with it, and no blur says so.
    setFocused(false);
    setToasts((current) => {
      const shown = current.shown.filter((item) => item.id !== id);
      return shown.length > 0 ? { shown, more: current.more } : noToasts;
    });
  }, []);

  const clear = () => {
    setFocused(false);
    setToasts(noToasts);
  };

  return createPortal(
    <section
      className="toasts"
      aria-label="New events"
      aria-live="polite"
      // A touch leaves no pointer behind to leave again, so only a mouse holds them.
      onPointerEnter={(event) => setHovered(event.pointerType === "mouse")}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <ul>
        {toasts.shown.map((item) => (
          <Toast key={item.id} item={item} paused={hovered || focused} onClose={dismiss} />
        ))}
        {toasts.more > 0 ? (
          <li>
            <Link to={paths.events} className="toast toast--more" onClick={clear}>
              {plural(toasts.more, "more event")}
            </Link>
          </li>
        ) : null}
      </ul>
    </section>,
    document.body,
  );
}
