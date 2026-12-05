import { CircleCheck, CircleX, Minus } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { useBackupSchedule } from "../api/queries";
import { Badge } from "../components/Badge";
import { PageHeader } from "../components/PageHeader";
import { useNow } from "../components/useNow";
import { schedulePoll } from "../lib/backupSchedule";
import { BackupTab } from "./settings/backup/BackupTab";
import { TokensTab } from "./settings/TokensTab";
import { usable, useOperatorTokens } from "./settings/tokens";

/** The schedule's state on the Backup tab: off, on, or failing since its last run. */
function BackupState() {
  const { data } = useBackupSchedule(schedulePoll.everyMs);
  if (!data) return null;
  if (!data.enabled) return <Badge tone="muted" icon={Minus}>Off</Badge>;
  if (data.lastRun.consecutiveFailures > 0) return <Badge tone="danger" icon={CircleX}>Failing</Badge>;
  return <Badge tone="success" icon={CircleCheck}>On</Badge>;
}

function TokenCount() {
  const { data } = useOperatorTokens();
  const now = useNow();
  if (!data) return null;
  return <span className="tabs__count">{data.filter((token) => usable(token, now)).length}</span>;
}

export function SettingsPage() {
  const [params] = useSearchParams();
  const tab = params.get("tab") === "backup" ? "backup" : "tokens";
  return (
    <div className="settings">
      <PageHeader title="Settings" documentTitle={tab === "backup" ? "Backup · Settings" : "Tokens · Settings"} />
      <nav className="tabs settings__tabs" aria-label="Settings sections">
        <Link to={{ search: "" }} replace className="tabs__item" aria-current={tab === "tokens" ? "page" : undefined}>
          Tokens <TokenCount />
        </Link>
        <Link to={{ search: "?tab=backup" }} replace className="tabs__item" aria-current={tab === "backup" ? "page" : undefined}>
          Backup <BackupState />
        </Link>
      </nav>
      {tab === "backup" ? <BackupTab /> : <TokensTab />}
    </div>
  );
}
