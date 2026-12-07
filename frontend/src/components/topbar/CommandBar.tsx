import { useQueries } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  CornerDownLeft,
  OctagonX,
  Palette,
  Play,
  Power,
  RefreshCw,
  Rocket,
  Search,
  SlidersHorizontal,
  SquareArrowOutUpRight,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import { keys, useRuns } from "../../api/queries";
import type { RunDetail } from "../../api/types";
import { commands, machineCanTakeAction, searchCommands, type Command, type CommandAct, type CommandTile, type MachineAction } from "../../lib/commands";
import { useDownNow, useRunningRuns, useWaitingRuns } from "../../lib/labNow";
import { useViewPrefs } from "../../lib/viewPrefs";
import { KindTile, MachineTile } from "../KindTile";
import { RunDecisionDialog } from "../RunDecision";
import { ServiceIcon } from "../ServiceIcon";
import { WakeDialog } from "../WakeHost";
import { DeployDialog, MachineActionDialog } from "./actions";
import { useSync } from "./syncState";

const verbIcons: Record<Extract<CommandTile, { kind: "verb" }>["verb"], LucideIcon> = {
  sync: RefreshCw,
  approve: Check,
  reject: X,
  cancel: Ban,
  stop: OctagonX,
  deploy: Rocket,
  action: Play,
  wake: Power,
  theme: Palette,
  view: SlidersHorizontal,
};

function Tile({ tile }: { tile: CommandTile }) {
  switch (tile.kind) {
    case "service":
      return <ServiceIcon service={tile.service} />;
    case "machine":
      return <MachineTile type={tile.guest.type} kind={tile.guest.observed?.kind} size="s" />;
    case "node":
    case "run":
      return <KindTile kind={tile.kind} size="s" />;
    case "page":
      return <KindTile kind="plain" size="s" icon={SquareArrowOutUpRight} />;
    case "verb":
      return <KindTile kind="plain" size="s" icon={verbIcons[tile.verb]} />;
  }
}

/** What a command opens after the bar closes: the same confirmation its page would. */
type Pending = Exclude<CommandAct, { kind: "go" } | { kind: "sync" } | { kind: "theme" } | { kind: "view" }>;

/** The machines' workflow actions and which running runs can be force stopped: read while the bar is open, from each one's detail. */
function useDetails(open: boolean) {
  const { nodes } = useDownNow();
  const { runs: running } = useRunningRuns();
  const machines = open ? nodes.flatMap((node) => node.machines.filter((m) => machineCanTakeAction(m.guest, node, null)).map((m) => m.guest.id)) : [];
  const guests = useQueries({
    queries: machines.map((id) => ({
      queryKey: keys.guest(id),
      queryFn: () => unwrap(api.GET("/api/guests/{id}", { params: { path: { id } } })),
      staleTime: 15_000,
    })),
  });
  const runs = useQueries({
    queries: (open ? running : []).map((run) => ({
      queryKey: keys.run(run.id),
      queryFn: () => unwrap(api.GET("/api/runs/{id}", { params: { path: { id: run.id } } })) as Promise<RunDetail>,
      staleTime: 2_500,
    })),
  });
  const machineActions: Record<string, MachineAction[]> = {};
  for (const q of guests) {
    const c = q.data?.configuration;
    if (q.data && c && !c.refused) machineActions[q.data.guest.id] = c.actions.map((a) => ({ id: a.id, description: a.description ?? null, destructive: a.destructive }));
  }
  const forceStoppable: Record<string, boolean> = {};
  for (const q of runs) if (q.data) forceStoppable[q.data.run.id] = q.data.canForceStop;
  return { machineActions, forceStoppable };
}

/**
 * Search or run: `/` or Ctrl K. Jumps to a node, machine, service, run or page, and runs what can run now. Acting
 * opens the confirmation the page would.
 */
export function CommandBar() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const navigate = useNavigate();
  const prefs = useViewPrefs();
  const sync = useSync();
  const { nodes } = useDownNow();
  const { runs: waiting } = useWaitingRuns();
  const { runs: running } = useRunningRuns();
  // The same query as the Runs page's, limit included: the key does not name the limit. Asked only while the bar is open.
  const recent = useRuns(null, 100, open);
  const { machineActions, forceStoppable } = useDetails(open);

  const all = open
    ? commands({
        nodes,
        waiting,
        running,
        recent: recent.data,
        forceStoppable,
        machineActions,
        repository: sync.canStart ? sync.repository : undefined,
        view: prefs.view,
        theme: prefs.theme,
      })
    : [];
  const results = searchCommands(all, query);
  const selected = Math.min(at, Math.max(0, results.length - 1));

  const show = () => {
    setQuery("");
    setAt(0);
    setOpen(true);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable);
      const ctrlK = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k";
      const slash = event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (!ctrlK && !slash) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      setQuery("");
      setAt(0);
      setOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      input.current?.focus();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };

  const run = (command: Command | undefined) => {
    if (!command) return;
    const act = command.act;
    close(act.kind === "theme" || act.kind === "view" || act.kind === "sync");
    switch (act.kind) {
      case "go":
        navigate(act.to);
        return;
      case "sync":
        sync.start();
        return;
      case "theme":
        prefs.setTheme(act.theme);
        return;
      case "view":
        prefs.setView(act.view);
        return;
      default:
        setPending(act);
    }
  };

  const optionId = (i: number) => `${listId}-${i}`;
  // The confirmation is done: the focus goes back to the bar's button, as the input it came from is gone.
  const settle = () => {
    setPending(null);
    trigger.current?.focus();
  };

  return (
    <>
      <button ref={trigger} type="button" className="cmdk" onClick={show} aria-haspopup="dialog" aria-keyshortcuts="/ Control+K" aria-label="Search or run">
        <Search size={16} aria-hidden="true" />
        <span>Search or run</span>
        <kbd className="kbd">/</kbd>
      </button>
      <dialog
        ref={dialog}
        className="cmd"
        aria-label="Search or run"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onKeyDown={(event) => {
          // Escape closes it here, so the focus goes back to the button as with every other way out.
          if (event.key !== "Escape") return;
          event.preventDefault();
          close();
        }}
        onMouseDown={(event) => {
          // A press on the backdrop, outside the box, closes it.
          if (event.target === dialog.current) close();
        }}
      >
        {open ? (
          <div className="cmd__box">
            <div className="cmd__in">
              <Search size={18} aria-hidden="true" />
              <input
                ref={input}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={results.length > 0 ? optionId(selected) : undefined}
                aria-autocomplete="list"
                aria-label="Search or run"
                placeholder="Search or run"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAt(0);
                }}
                onKeyDown={(e) => {
                  const n = results.length;
                  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n > 0) {
                    e.preventDefault();
                    setAt((selected + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    run(results[selected]);
                  }
                }}
              />
              <kbd className="kbd">esc</kbd>
            </div>
            <ul className="cmd__list" id={listId} role="listbox" aria-label="Results">
              {results.length > 0 ? (
                results.map((r, i) => (
                  <li
                    key={r.id}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === selected}
                    onMouseMove={() => i !== selected && setAt(i)}
                    onClick={() => run(r)}
                  >
                    <Tile tile={r.tile} />
                    <span className="cmd__label">{r.label}</span>
                    <span className="cmd__hint">{r.hint}</span>
                  </li>
                ))
              ) : (
                <li className="cmd__none" role="presentation">
                  Nothing matches
                </li>
              )}
            </ul>
            <div className="cmd__foot" aria-hidden="true">
              <span>
                <kbd className="kbd">
                  <ArrowUp size={11} />
                </kbd>
                <kbd className="kbd">
                  <ArrowDown size={11} />
                </kbd>
                move
              </span>
              <span>
                <kbd className="kbd">
                  <CornerDownLeft size={11} />
                </kbd>
                go or run
              </span>
            </div>
          </div>
        ) : null}
      </dialog>
      {pending?.kind === "decide" ? <RunDecisionDialog kind={pending.decision} run={pending.run} onClose={settle} /> : null}
      {pending?.kind === "deploy" ? <DeployDialog serviceId={pending.service.id} name={pending.service.name} onClose={settle} /> : null}
      {pending?.kind === "action" ? (
        <MachineActionDialog guest={pending.guest} action={pending.action} description={pending.description} destructive={pending.destructive} onClose={settle} />
      ) : null}
      {pending?.kind === "wake" ? <WakeDialog installationId={pending.installationId} host={pending.host} onClose={settle} /> : null}
    </>
  );
}
