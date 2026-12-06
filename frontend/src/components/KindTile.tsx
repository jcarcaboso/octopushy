import { Bot, Box, Circle, GitBranch, Globe, KeyRound, Monitor, Play, Server, type LucideIcon } from "lucide-react";
import { machineNoun } from "../lib/format";

/** The kinds of thing, one hue each (--node, --machine, ... in styles/tokens.css). */
export type Kind = "node" | "machine" | "service" | "run" | "variable" | "agent" | "repo" | "plain";

const kindIcons: Record<Kind, LucideIcon> = {
  node: Server,
  machine: Box,
  service: Globe,
  run: Play,
  variable: KeyRound,
  agent: Bot,
  repo: GitBranch,
  plain: Circle,
};

export type TileSize = "s" | "m" | "l" | "xl";

/** Deck's tile sizes, 22, 28, 40 and 56px (in components.css), and their icons' in pixels. */
const iconSizes: Record<TileSize, number> = { s: 13, m: 16, l: 22, xl: 30 };

interface Props {
  kind: Kind;
  size?: TileSize;
  /** Another icon than the kind's own. */
  icon?: LucideIcon;
  /** A letter instead of an icon, such as a service's initial. */
  letter?: string;
  /** The accessible name and tooltip; without one the tile is decoration beside a name that says it. */
  label?: string;
}

/** A solid block in the kind's hue with its icon in the ink colour. */
export function KindTile({ kind, size = "m", icon, letter, label }: Props) {
  const Icon = icon ?? kindIcons[kind];
  const a11y = label ? { role: "img", "aria-label": label, title: label } : { "aria-hidden": true };
  return (
    <span className={`tile tile--${size}`} data-kind={kind} {...a11y}>
      {letter ? letter.slice(0, 1).toUpperCase() : <Icon size={iconSizes[size]} strokeWidth={2} aria-hidden="true" />}
    </span>
  );
}

/**
 * A machine's tile: a screen for a VM, a cube for a container, named VM or Container. `type` is the definition's, `kind`
 * Proxmox's (qemu or lxc), as `machineNoun` takes them.
 */
export function MachineTile({ type, kind, size = "m", plain = false }: { type?: string | null; kind?: string | null; size?: TileSize; plain?: boolean }) {
  const vm = machineNoun(type, kind) === "VM";
  // `plain`: one Octopushy does not manage, in grey.
  return <KindTile kind={plain ? "plain" : "machine"} size={size} icon={vm ? Monitor : Box} label={vm ? "VM" : "Container"} />;
}
