import { Box, ChevronsUpDown, Globe, House, KeyRound, LogOut, Menu, Play, Server, Settings, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useAuthState, useLogout } from "../api/queries";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { KindTile, type Kind } from "./KindTile";
import { Logo } from "./Logo";
import { Notifications } from "./Notifications";
import { CommandBar } from "./topbar/CommandBar";
import { DownControl } from "./topbar/DownControl";
import { RunningControl, WaitingControl } from "./topbar/RunControls";
import { SyncControl, SyncProvider } from "./topbar/SyncControl";
import { ViewControl } from "./topbar/ViewControl";

interface Item {
  to: string;
  label: string;
  kind: Kind;
  icon: LucideIcon;
  end?: boolean;
}

const main: Item[] = [
  { to: paths.home, label: "Home", kind: "plain", icon: House, end: true },
  { to: paths.services, label: "Services", kind: "service", icon: Globe },
  { to: paths.machines, label: "Machines", kind: "machine", icon: Box },
  { to: paths.nodes, label: "Nodes", kind: "node", icon: Server },
  { to: paths.runs, label: "Runs", kind: "run", icon: Play },
  { to: paths.vault, label: "Vault", kind: "variable", icon: KeyRound },
];

const system: Item = { to: paths.system, label: "System", kind: "plain", icon: Settings };

function NavItem({ to, label, kind, icon, end }: Item) {
  return (
    <li>
      <NavLink to={to} end={end}>
        <KindTile kind={kind} icon={icon} />
        <span>{label}</span>
      </NavLink>
    </li>
  );
}

/** The signed-in user, at the foot of the sidebar; signing out is one step behind the name. */
function Account() {
  const { data: auth } = useAuthState();
  const logout = useLogout();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div
      className="account"
      ref={ref}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        ref.current?.querySelector<HTMLButtonElement>(".account__toggle")?.focus();
      }}
    >
      <button type="button" className="account__toggle" aria-expanded={open} aria-controls="account-menu" onClick={() => setOpen(!open)}>
        <span className="account__avatar" aria-hidden="true">
          {auth?.username?.slice(0, 1).toUpperCase()}
        </span>
        <span className="account__name">{auth?.username}</span>
        <ChevronsUpDown size={16} aria-hidden="true" />
      </button>
      <div id="account-menu" className="account__menu" hidden={!open}>
        <button
          type="button"
          className="account__item"
          title="Signs this account out of every browser"
          onClick={() => logout.mutate(undefined, { onSettled: () => navigate("/login", { replace: true }) })}
          disabled={logout.isPending}
        >
          <LogOut size={16} aria-hidden="true" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

export function Layout() {
  const { toggleView } = useViewPrefs();
  const [menu, setMenu] = useState(false);
  const { pathname } = useLocation();
  const [shownFor, setShownFor] = useState(pathname);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);

  // On a phone the sidebar is a menu over the page; going anywhere closes it.
  if (shownFor !== pathname) {
    setShownFor(pathname);
    setMenu(false);
  }

  // The phone menu, once opened, has the focus; Escape gives it back to the menu button.
  useEffect(() => {
    if (!menu) return;
    // The first control that takes it: on a phone the brand link is hidden, and a hidden one does not.
    for (const el of sidebar.current?.querySelectorAll<HTMLElement>("a[href], button") ?? []) {
      el.focus();
      if (document.activeElement === el) break;
    }
  }, [menu]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && menu) {
        setMenu(false);
        menuButton.current?.focus();
      }
      if (event.key !== "A" || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      toggleView();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menu, toggleView]);

  return (
    <SyncProvider>
    <div className="shell" data-menu={menu ? "open" : undefined}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="side-col">
        <aside className="side" id="sidebar" aria-label="Sidebar" ref={sidebar}>
          <Link className="brand" to={paths.home}>
            <Logo size={30} label="" />
            <span>octopushy</span>
          </Link>
          <nav aria-label="Main" className="side__nav">
            <ul className="nav">
              {main.map((item) => (
                <NavItem key={item.to} {...item} />
              ))}
            </ul>
            <ul className="nav nav--foot">
              <NavItem {...system} />
            </ul>
          </nav>
          <Account />
        </aside>
      </div>
      <div className="main-col">
        <header className="gbar">
          <button
            type="button"
            className="gbar__menu"
            ref={menuButton}
            aria-label="Menu"
            aria-expanded={menu}
            aria-controls="sidebar"
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
          <Link className="gbar__logo" to={paths.home} aria-label="Home">
            <Logo size={24} label="" />
          </Link>
          <CommandBar />
          <div className="gbar__right">
            <SyncControl />
            <RunningControl />
            <WaitingControl />
            <DownControl />
            <ViewControl />
          </div>
        </header>
        <main id="main" className="content" tabIndex={-1}>
          <Outlet />
        </main>
        <Notifications />
      </div>
    </div>
    </SyncProvider>
  );
}
