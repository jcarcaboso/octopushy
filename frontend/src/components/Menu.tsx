import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import type { OutsideLink } from "../lib/inventory";

const MenuContext = createContext<{ close: () => void } | null>(null);

interface MenuProps {
  /** The trigger's accessible name and tooltip, such as "More for fleet". */
  label: string;
  /** What the trigger shows; an icon-only trigger has `label` as its name. */
  trigger: ReactNode;
  /** The trigger's class: `icon-button` (default) or `button button--small`. */
  className?: string;
  /** A heading inside the popover, such as the service's name. */
  heading?: ReactNode;
  /** The items, rendered only while open: MenuItem, MenuLink, MenuSeparator, or any content. */
  children: ReactNode;
}

/** The left edge of the box that clips `element`: its nearest ancestor that does not let content overflow sideways. */
function clipLeft(element: HTMLElement) {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (getComputedStyle(at).overflowX !== "visible") return at.getBoundingClientRect().left;
  }
  return 0;
}

const items = (menu: HTMLElement | null) => Array.from(menu?.querySelectorAll<HTMLElement>("[role='menuitem']:not([aria-disabled='true'])") ?? []);

/**
 * A button that opens a short menu under it. Arrow keys move between the items, Escape and Tab close it, and focus
 * goes back to the button; a click outside closes it too. Its items render only while it is open, so what they read
 * (a change form, say) is asked for only then.
 */
export function Menu({ label, trigger, className = "icon-button", heading, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [start, setStart] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  // Opens upwards when there is no room under the button, again when items that read something arrive and it grows.
  // It lines up with the button's right edge, or with its left one when that would push it out of what clips it (the
  // side panel, say, with its actions on the left).
  useLayoutEffect(() => {
    const list = menu.current;
    if (!open || !list || !button.current) return;
    const place = () => {
      if (!button.current) return;
      const at = button.current.getBoundingClientRect();
      const below = window.innerHeight - at.bottom;
      setUp(list.offsetHeight + 12 > below && at.top > below);
      setStart(at.right - list.offsetWidth < clipLeft(list) + 8);
    };
    place();
    items(list)[0]?.focus();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(list);
    return () => observer.disconnect();
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return;
    const list = items(menu.current);
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      list[(at + step + list.length) % list.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? list[0] : list[list.length - 1])?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="menu-wrap" ref={wrap} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
      >
        {trigger}
      </button>
      {open ? (
        <div className="menu" data-up={up || undefined} data-start={start || undefined} id={id} ref={menu} role="menu" aria-label={label}>
          {heading ? <div className="menu__head">{heading}</div> : null}
          <MenuContext.Provider value={{ close }}>{children}</MenuContext.Provider>
        </div>
      ) : null}
    </div>
  );
}

interface ItemProps {
  icon?: ReactNode;
  children: ReactNode;
  /** Shown after the label, quieter. */
  hint?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** Keep the menu open after the press. */
  keepOpen?: boolean;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}

export function MenuItem({ icon, children, hint, danger, disabled, keepOpen, onSelect }: ItemProps) {
  const menu = useContext(MenuContext);
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={danger ? "menu__item menu__item--danger" : "menu__item"}
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        if (disabled) return;
        onSelect(event);
        if (!keepOpen) menu?.close();
      }}
    >
      {icon}
      <span className="menu__label">{children}</span>
      {hint ? <span className="menu__hint">{hint}</span> : null}
    </button>
  );
}

export function MenuLink({ icon, children, to, external, target, danger }: {
  icon?: ReactNode;
  children: ReactNode;
  to: string;
  external?: boolean;
  /** Another site, opened as lib/inventory's proxmoxLink says. */
  target?: OutsideLink;
  danger?: boolean;
}) {
  const menu = useContext(MenuContext);
  const className = danger ? "menu__item menu__item--danger" : "menu__item";
  if (target) {
    return (
      <a role="menuitem" tabIndex={-1} className={className} href={to} {...target} onClick={() => menu?.close()}>
        {icon}
        <span className="menu__label">{children}</span>
      </a>
    );
  }
  if (external) {
    return (
      <a role="menuitem" tabIndex={-1} className={className} href={to} target="_blank" rel="noreferrer" onClick={() => menu?.close()}>
        {icon}
        <span className="menu__label">{children}</span>
      </a>
    );
  }
  return (
    <Link role="menuitem" tabIndex={-1} className={className} to={to} onClick={() => menu?.close()}>
      {icon}
      <span className="menu__label">{children}</span>
    </Link>
  );
}

export function MenuSeparator() {
  return <div className="menu__sep" role="separator" />;
}
