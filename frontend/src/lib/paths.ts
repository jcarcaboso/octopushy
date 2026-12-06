/**
 * Where each page lives. Links and redirects build their paths here, so a page that moves changes in one place.
 * Ids are put in as they come: the API's ids are path-safe.
 */
export const paths = {
  home: "/",
  services: "/services",
  service: (id: string) => `/services/${id}`,
  serviceChange: (id: string) => `/services/${id}/change`,
  machines: "/machines",
  machine: (id: string) => `/machines/${id}`,
  machineChange: (id: string) => `/machines/${id}/change`,
  nodes: "/nodes",
  node: (id: string) => `/nodes/${id}`,
  runs: "/runs",
  run: (id: string) => `/runs/${id}`,
  change: (id: string) => `/changes/${id}`,
  vault: "/vault",
  deploy: "/deploy",
  system: "/system",
  repository: "/system",
  editor: "/system/editor",
  draft: (id: string) => `/system/editor/${id}`,
  agents: "/system/agents",
  events: "/system/events",
  webhook: "/system/events/webhook",
  tokens: "/system/tokens",
  backup: "/system/backup",
  appearance: "/system/appearance",
  /** A list with one row's side panel open. */
  servicePeek: (id: string) => `/services?peek=${encodeURIComponent(id)}`,
  machinePeek: (id: string) => `/machines?peek=${encodeURIComponent(id)}`,
  nodePeek: (id: string) => `/nodes?peek=${encodeURIComponent(id)}`,
  /** The Vault with a credential's panel open, by its store key; for a key not set, its Set form. */
  credentialPeek: (key: string) => `/vault?peek=${encodeURIComponent(key).replaceAll("%2F", "/")}`,
  /** The store key in the Vault's Keys tab, its entry pane open. */
  vaultKey: (key: string) => `/vault?key=${encodeURIComponent(key).replaceAll("%2F", "/")}`,
} as const;
