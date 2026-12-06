import { useMemo } from "react";
import { Link } from "react-router";
import { useInventory } from "../../api/queries";
import type { GuestSummary, RunSummary, ServiceSummary } from "../../api/types";
import { KindTile, MachineTile, type TileSize } from "../../components/KindTile";
import { ServiceIcon } from "../../components/ServiceIcon";
import { paths } from "../../lib/paths";
import { runTarget } from "../../lib/runs";

type Run = Pick<RunSummary, "address" | "resourceKind" | "resourceId">;

interface Place {
  /** The machine: the run's own, or the one a service runs on. */
  guest: GuestSummary | null;
  service: ServiceSummary | null;
  /** The node, by the id its panel takes (`nodeId` in lib/capacity) and the name the Nodes list shows. */
  node: { id: string; name: string } | null;
}

/** Where each machine, service and node of the inventory is, by its id, so a run can name and link them. */
function usePlaces(): Map<string, Place> {
  const { data } = useInventory();
  return useMemo(() => {
    const places = new Map<string, Place>();
    for (const lab of data?.labs ?? []) {
      for (const installation of lab.installations) {
        const several = installation.hosts.length > 1;
        const nodeOf = (guest: GuestSummary) => {
          const host = several ? installation.hosts.find((h) => h.name === guest.host) : undefined;
          return host
            ? { id: `${installation.id}~${host.name}`, name: host.name }
            : { id: installation.id, name: installation.hosts[0]?.name ?? installation.name };
        };
        places.set(installation.id, { guest: null, service: null, node: { id: installation.id, name: installation.hosts[0]?.name ?? installation.name } });
        for (const guest of installation.guests) {
          places.set(guest.id, { guest, service: null, node: nodeOf(guest) });
          for (const service of guest.services) places.set(service.id, { guest, service, node: nodeOf(guest) });
        }
      }
    }
    return places;
  }, [data]);
}

/** What a run is about, from the inventory when it lists it, else from the run's address alone. */
function useRunPlace(run: Run): Place {
  const places = usePlaces();
  return places.get(run.resourceId) ?? { guest: null, service: null, node: null };
}

/** The tile of what the run is about: the service's icon, the machine's VM or container tile, or the node's. */
export function RunTile({ run, size = "m" }: { run: Run; size?: TileSize }) {
  const place = useRunPlace(run);
  const target = runTarget(run);
  switch (run.resourceKind) {
    case "service":
      return <ServiceIcon service={{ name: target.name, icon: place.service?.icon ?? null }} size={size} />;
    case "guest":
      return <MachineTile type={place.guest?.type} kind={place.guest?.observed?.kind} size={size} />;
    case "installation":
      return <KindTile kind="node" size={size} label="Node" />;
    default:
      return <KindTile kind="run" size={size} />;
  }
}

/**
 * Where a run works, each a link to its side panel: a service's machine, a machine's node. `all` names the run's own
 * service or machine too, and a service's node, as the run's page does under its title.
 */
export function RunPlaces({ run, all = false }: { run: Run; all?: boolean }) {
  const place = useRunPlace(run);
  const target = runTarget(run);
  const links = [];
  if (run.resourceKind === "service") {
    if (all) {
      links.push(
        <Link key="service" className="where" to={paths.servicePeek(run.resourceId)}>
          <span aria-hidden="true">
            <ServiceIcon service={{ name: target.name, icon: place.service?.icon ?? null }} size="s" />
          </span>
          {target.name}
        </Link>,
      );
    }
    const name = place.guest?.name ?? target.host;
    if (name) {
      links.push(
        place.guest ? (
          <Link key="machine" className="where" to={paths.machinePeek(place.guest.id)}>
            <span aria-hidden="true">
              <MachineTile type={place.guest.type} kind={place.guest.observed?.kind} size="s" />
            </span>
            {name}
          </Link>
        ) : (
          <span key="machine" className="where">{name}</span>
        ),
      );
    }
  } else if (run.resourceKind === "guest" && all) {
    links.push(
      <Link key="machine" className="where" to={paths.machinePeek(run.resourceId)}>
        <span aria-hidden="true">
          <MachineTile type={place.guest?.type} kind={place.guest?.observed?.kind} size="s" />
        </span>
        {place.guest?.name ?? target.name}
      </Link>,
    );
  }
  // A service's node is one step further away: the list names its machine only.
  if (run.resourceKind !== "service" || all) {
    const node = place.node ?? (target.node ? { id: run.resourceKind === "installation" ? run.resourceId : null, name: target.node } : null);
    if (node) {
      links.push(
        node.id ? (
          <Link key="node" className="where" to={paths.nodePeek(node.id)}>
            <KindTile kind="node" size="s" />
            {node.name}
          </Link>
        ) : (
          <span key="node" className="where">
            <KindTile kind="node" size="s" />
            {node.name}
          </span>
        ),
      );
    }
  }
  return <>{links}</>;
}
