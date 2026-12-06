import { Settings } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { useBackupSchedule } from "../api/queries";
import { KindTile } from "../components/KindTile";
import { StateMark } from "../components/StateMark";
import { useNow } from "../components/useNow";
import { schedulePoll } from "../lib/backupSchedule";
import { paths } from "../lib/paths";
import { AppearanceTab } from "./settings/AppearanceTab";
import { BackupTab } from "./settings/backup/BackupTab";
import { TokensTab } from "./settings/TokensTab";
import { usable, useOperatorTokens } from "./settings/tokens";
import { TabHead } from "./system/TabHead";

/** The schedule's state on the Backup tab: off, on, or failing since its last run, as its mark with the word. */
function BackupState() {
  const { data } = useBackupSchedule(schedulePoll.everyMs);
  if (!data) return null;
  if (!data.enabled) return <StateMark status="cancelled" label="Off" iconOnly />;
  if (data.lastRun.consecutiveFailures > 0) return <StateMark status="failed" label="Failing" iconOnly />;
  return <StateMark status="active" label="On" iconOnly />;
}

function TokenCount() {
  const { data } = useOperatorTokens();
  const now = useNow();
  if (!data) return null;
  return <span className="sys-tab__n">{data.filter((token) => usable(token, now)).length}</span>;
}

const tabs = [
  { to: paths.repository, label: "Repository", end: true },
  { to: paths.editor, label: "Editor" },
  { to: paths.agents, label: "Agents" },
  { to: paths.events, label: "History" },
  { to: paths.tokens, label: "Tokens", extra: <TokenCount /> },
  { to: paths.backup, label: "Backup", extra: <BackupState /> },
  { to: paths.appearance, label: "Appearance" },
];

/**
 * The tab row. On a narrow screen it scrolls sideways: the chosen tab is brought into view, and a fade at either end says
 * there are more tabs that way.
 */
function Tabs() {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const [more, setMore] = useState<{ start: boolean; end: boolean }>({ start: false, end: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setMore((m) => (m.start === start && m.end === end ? m : { start, end }));
  }, []);
  useEffect(() => {
    const current = ref.current?.querySelector<HTMLElement>('[aria-current="page"]');
    current?.scrollIntoView?.({ block: "nearest", inline: "center" });
    measure();
  }, [pathname, measure]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);
  return (
    <nav
      ref={ref}
      className="sys-tabs"
      aria-label="System"
      data-more-start={more.start || undefined}
      data-more-end={more.end || undefined}
      onScroll={measure}
    >
      {tabs.map(({ to, label, end, extra }) => (
        <NavLink key={to} to={to} end={end} className="sys-tab">
          {label}
          {extra ? <> {extra}</> : null}
        </NavLink>
      ))}
    </nav>
  );
}

/** System: one head, the row of tabs, then the chosen tab's sections. */
export function SystemLayout() {
  return (
    <div className="system">
      <header className="sys-head">
        <KindTile kind="plain" icon={Settings} size="l" />
        <h1>System</h1>
      </header>
      <Tabs />
      <Outlet />
    </div>
  );
}

export function TokensPage() {
  return <TokensTab />;
}

export function AppearancePage() {
  return (
    <>
      <TabHead title="Appearance" />
      <AppearanceTab />
    </>
  );
}

export function BackupPage() {
  return (
    <>
      <TabHead title="Backup" />
      <BackupTab />
    </>
  );
}
