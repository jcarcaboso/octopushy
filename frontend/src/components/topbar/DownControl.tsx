import { ChevronRight, CircleCheck, CircleQuestionMark, CircleX, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { formatAge, uptimeOff, worstTone, type DownAction, type DownRow } from "../../lib/downNow";
import { homeSections, useDownNow } from "../../lib/labNow";
import { paths } from "../../lib/paths";
import { KindTile, MachineTile } from "../KindTile";
import { ServiceIcon } from "../ServiceIcon";
import { StateMark } from "../StateMark";
import { useNow } from "../useNow";
import { WakeDialog } from "../WakeHost";
import { DeployDialog } from "./actions";
import { Detached, Popover } from "./Popover";
import { triggerProps, usePopover } from "./popoverState";
import { useSync } from "./syncState";

function RowTile({ row }: { row: DownRow }) {
  if (row.service) return <ServiceIcon service={row.service} />;
  if (row.machine) return <MachineTile type={row.machine.type} kind={row.machine.observed?.kind} />;
  const kind = row.kind === "repo" ? "repo" : row.kind === "variable" ? "variable" : row.kind === "agent" ? "agent" : "node";
  return <KindTile kind={kind} />;
}

/** A row's one action: a link where it is dealt with, or the confirmation that does it. */
function ActionButton({ action, name }: { action: DownAction; name: string }) {
  const [open, setOpen] = useState(false);
  const sync = useSync();
  const label = `${action.label} ${name}`;
  switch (action.kind) {
    case "run":
      return (
        <Link className="button button--small" to={paths.run(action.runId)} aria-label={label}>
          {action.label}
        </Link>
      );
    case "link":
      return (
        <Link className="button button--small" to={action.to} aria-label={label}>
          {action.label}
        </Link>
      );
    case "sync":
      return (
        <button type="button" className="button button--small" onClick={sync.start} disabled={!sync.canStart}>
          {action.label}
        </button>
      );
    case "deploy":
    case "wake":
      return (
        <>
          <button type="button" className="button button--small" onClick={() => setOpen(true)} aria-label={label}>
            {action.label}
          </button>
          {open ? (
            <Detached>
              {action.kind === "deploy" ? <DeployDialog serviceId={action.serviceId} name={action.name} onClose={() => setOpen(false)} /> : null}
              {action.kind === "wake" ? <WakeDialog installationId={action.installationId} host={action.host} onClose={() => setOpen(false)} /> : null}
            </Detached>
          ) : null}
        </>
      );
  }
}

function Row({ row, child = false }: { row: DownRow; child?: boolean }) {
  const now = useNow();
  const since = formatAge(row.since, now);
  const cause = [row.cause, row.carried.length > 0 ? `with ${row.carried.join(", ")}` : null].filter(Boolean).join(" · ");
  return (
    <li>
      <div className={child ? "qrow qrow--child" : "qrow"}>
        <RowTile row={row} />
        <div className="qrow__main">
          <div className="qrow__top">
            {row.to ? (
              <Link className="qrow__name" to={row.to}>
                {row.name}
              </Link>
            ) : (
              <span className="qrow__name">{row.name}</span>
            )}
            <StateMark status={row.status} label={row.label} />
            {since ? (
              <span className="qrow__since" title={row.since ?? undefined}>
                {since}
              </span>
            ) : null}
          </div>
          <div className="qrow__cause" title={cause}>
            {cause}
          </div>
        </div>
        <div className="qrow__act">{row.action ? <ActionButton action={row.action} name={row.name} /> : null}</div>
      </div>
      {row.children.length > 0 ? (
        <ul className="qlist">
          {row.children.map((c) => (
            <Row key={c.key} row={c} child />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** The Down now rows: what, its state, since when, the cause on up to two lines, and one action. Home shows the same. */
export function DownList({ rows }: { rows: DownRow[] }) {
  return (
    <ul className="qlist" aria-label="Down now">
      {rows.map((row) => (
        <Row key={row.key} row={row} />
      ))}
    </ul>
  );
}

/** Down N, or All up: what is wrong now, from the checks and statuses. No dismiss: a row leaves when it clears. */
export function DownControl() {
  const { rows, ready, error } = useDownNow();
  const pop = usePopover();
  if (!ready && !error) return null;
  const known = ready;
  const tone = worstTone(rows);
  const Icon = !known ? CircleQuestionMark : rows.length === 0 ? CircleCheck : tone === "fail" ? CircleX : TriangleAlert;
  // Nothing is down that anything checked: then it says that nothing is checked, never All up.
  const unchecked = rows.length === 1 && rows[0].key === uptimeOff;
  return (
    <div className="gctl">
      {unchecked ? (
        <button type="button" className="pill pill--down" data-tone="caution" {...triggerProps(pop, homeSections.down)} aria-label="Down now: uptime not checked">
          <Icon size={16} aria-hidden="true" />
          <span>Not checked</span>
        </button>
      ) : rows.length > 0 ? (
        <button type="button" className="pill pill--down" data-tone={tone} {...triggerProps(pop, homeSections.down)} aria-label={`Down now: ${rows.length}`}>
          <Icon size={16} aria-hidden="true" />
          <span className="pill__w">Down</span>
          <b>{rows.length}</b>
        </button>
      ) : (
        <button type="button" className="pill pill--calm" {...triggerProps(pop, homeSections.down)} aria-label={known ? "Down now: all up" : "Down now: not known"}>
          <Icon size={16} aria-hidden="true" />
          <span>{known ? "All up" : "Not known"}</span>
        </button>
      )}
      <Popover pop={pop} label="Down now" className="pop--down">
        <div className="pop__head">
          <h2>Down now</h2>
          {rows.length > 0 ? <span className="pop__n">{rows.length}</span> : null}
          <Link className="pop__link" to={paths.events} onClick={() => pop.close()}>
            History
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        </div>
        {!known ? (
          <p className="pop__note">The inventory could not be read, so what is down is not known.</p>
        ) : rows.length > 0 ? (
          <DownList rows={rows} />
        ) : (
          <p className="pop__calm">
            <StateMark status="up" label="Everything is up" variant="quiet" />
          </p>
        )}
      </Popover>
    </div>
  );
}
