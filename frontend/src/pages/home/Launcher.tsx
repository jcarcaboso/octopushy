import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { KeyControl } from "../../components/credentials/KeyControl";
import { ServiceIcon } from "../../components/ServiceIcon";
import { StateMark } from "../../components/StateMark";
import { copyable, type Credential } from "../../lib/credentials";
import { paths } from "../../lib/paths";
import { usePins } from "../../lib/pins";
import { useViewPrefs } from "../../lib/viewPrefs";
import { tucked, type ServiceRow } from "../services/rows";
import { groupOrder, serviceFine, shortLabel } from "./model";

type Keys = ReadonlyMap<string, readonly Credential[]>;

/** A service on Home: its logo and name, its state when it is not fine, and at the right its link and its key. */
function ServiceTile({ row, keys }: { row: ServiceRow; keys: Keys }) {
  const { show } = useViewPrefs();
  const fine = serviceFine(row);
  const credentials = (keys.get(row.service.address) ?? []).filter(copyable);
  return (
    <li className="ltile hcard">
      <ServiceIcon service={row.service} size="l" />
      <div className="ltile__id">
        <Link className="ltile__name hcard__link" to={paths.servicePeek(row.id)}>
          {row.service.name}
        </Link>
        {!fine ? (
          <div className="ltile__st">
            <StateMark status={row.state} label={shortLabel(row)} />
          </div>
        ) : show("tech") && row.latency !== null ? (
          <div className="ltile__st ltile__st--quiet">{row.latency} ms</div>
        ) : null}
      </div>
      <div className="ltile__ctl row-ctl">
        {row.opens ? (
          <a className="icon-button" href={row.link!} target="_blank" rel="noreferrer" aria-label={`Open ${row.host}`} title={`Open ${row.host}`}>
            <ArrowUpRight size={17} aria-hidden="true" />
          </a>
        ) : null}
        {credentials.length > 0 ? <KeyControl credentials={credentials} name={row.service.name} /> : null}
      </div>
    </li>
  );
}

function Group({ label, rows, keys }: { label: string; rows: ServiceRow[]; keys: Keys }) {
  const id = useId();
  return (
    <div className="lgroup">
      <h3 className="lgroup__label" id={id}>
        {label}
      </h3>
      <ul className="launch" aria-labelledby={id}>
        {rows.map((row) => (
          <ServiceTile key={row.id} row={row} keys={keys} />
        ))}
      </ul>
    </div>
  );
}

const byName = (a: ServiceRow, b: ServiceRow) => a.service.name.localeCompare(b.service.name) || a.machine.name.localeCompare(b.machine.name);

/**
 * The pinned services, then every other service grouped by the domain of its first link. Simple tucks fine services
 * without a link behind one line, which unfolds them here until the page is left.
 */
export function Launcher({ rows, keys }: { rows: ServiceRow[]; keys: Keys }) {
  const { show } = useViewPrefs();
  const { pinned } = usePins();
  const [unfolded, setUnfolded] = useState(false);
  const pins = pinned.map((id) => rows.find((r) => r.id === id)).filter((r): r is ServiceRow => Boolean(r));
  const rest = rows.filter((r) => !pinned.includes(r.id)).sort(byName);
  const shown = show("nolink") || unfolded ? rest : rest.filter((r) => !tucked(r));
  const hidden = rest.length - shown.length;
  const domains = [...new Set(shown.map((r) => r.domain))].sort(groupOrder);
  return (
    <div className="launcher">
      {pins.length > 0 ? <Group label="Pinned" rows={pins} keys={keys} /> : null}
      {domains.map((domain) => (
        <Group key={domain} label={domain} rows={shown.filter((r) => r.domain === domain)} keys={keys} />
      ))}
      {hidden > 0 ? (
        <button type="button" className="morelink" onClick={() => setUnfolded(true)}>
          {hidden} more without a link
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
