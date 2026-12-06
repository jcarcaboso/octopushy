import type { GuestSummary, InstallationSummary, Inventory, ServiceSummary, Variables } from "../../api/types";
import { allCredentials, byLabel, type Credential } from "../../lib/credentials";
import { paths } from "../../lib/paths";

/** What uses a credential, by the resource address its definition is at. */
export type Owner =
  | { kind: "service"; address: string; name: string; service: ServiceSummary; machine: GuestSummary; href: string }
  | { kind: "machine"; address: string; name: string; machine: GuestSummary; href: string }
  | { kind: "node"; address: string; name: string; installation: InstallationSummary; href: string }
  /** An address the inventory does not know, such as a definition that is not valid. */
  | { kind: "other"; address: string; name: string; href: null };

/** One heading of the Vault and the credentials under it. A credential two things use is under both. */
export interface VaultGroup {
  /** The owner's address, or "unused". */
  id: string;
  /** Null for the credentials nothing uses. */
  owner: Owner | null;
  name: string;
  credentials: Credential[];
}

const kindOrder: Record<Owner["kind"], number> = { service: 0, machine: 1, node: 2, other: 3 };

/** Every service, machine and node of the inventory by its address. */
export function ownersOf(inventory: Inventory | undefined): Map<string, Owner> {
  const out = new Map<string, Owner>();
  for (const lab of inventory?.labs ?? []) {
    for (const installation of lab.installations) {
      out.set(installation.address, { kind: "node", address: installation.address, name: installation.name, installation, href: paths.nodePeek(installation.id) });
      for (const machine of installation.guests) {
        if (machine.lifecycle === "retired") continue;
        out.set(machine.address, { kind: "machine", address: machine.address, name: machine.name, machine, href: paths.machinePeek(machine.id) });
        for (const service of machine.services) {
          out.set(service.address, { kind: "service", address: service.address, name: service.name, service, machine, href: paths.servicePeek(service.id) });
        }
      }
    }
  }
  return out;
}

/** The thing at `address`, or an `other` owner named by the address. */
export function ownerAt(owners: Map<string, Owner>, address: string): Owner {
  return owners.get(address) ?? { kind: "other", address, name: address, href: null };
}

/** What a credential's definitions are at; runs in progress are left out. */
export const definitionUsers = (c: Credential) => c.usedBy.filter((u) => !u.startsWith("run #"));

/**
 * The Vault's groups: each service, then each machine, then each node with the secrets its definition references, then
 * addresses the inventory does not know, then what nothing uses. Keys referenced and not set are among them. `system/`
 * keys never are (allCredentials leaves them out), nor plain values, which live in the Keys tab.
 */
export function vaultGroups(variables: Variables | undefined, inventory: Inventory | undefined): VaultGroup[] {
  const owners = ownersOf(inventory);
  const byOwner = new Map<string, Credential[]>();
  const unused: Credential[] = [];
  for (const c of allCredentials(variables)) {
    const users = definitionUsers(c);
    if (users.length === 0) unused.push(c);
    for (const u of users) byOwner.set(u, [...(byOwner.get(u) ?? []), c]);
  }
  const groups: VaultGroup[] = [...byOwner.entries()].map(([address, credentials]) => {
    const owner = ownerAt(owners, address);
    return { id: address, owner, name: owner.name, credentials: credentials.sort(byLabel) };
  });
  groups.sort((a, b) => kindOrder[a.owner!.kind] - kindOrder[b.owner!.kind] || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (unused.length > 0) groups.push({ id: "unused", owner: null, name: "Not used", credentials: unused.sort(byLabel) });
  return groups;
}

/**
 * The groups a search keeps: a group whose name (or, for a service, its machine's) matches keeps all its credentials;
 * otherwise only those whose label or key matches. Never searches values.
 */
export function searchGroups(groups: VaultGroup[], query: string): VaultGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  const hit = (text: string | null | undefined) => (text ?? "").toLowerCase().includes(q);
  return groups
    .map((g) => {
      const named = hit(g.name) || (g.owner?.kind === "service" && hit(g.owner.machine.name));
      return named ? g : { ...g, credentials: g.credentials.filter((c) => hit(c.label) || hit(c.key)) };
    })
    .filter((g) => g.credentials.length > 0);
}

/** "outline", "outline and plane", "outline, plane and dns". */
export function namesOf(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
