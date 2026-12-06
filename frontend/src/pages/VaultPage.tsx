import { Search } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useInventory, useVariables } from "../api/queries";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { KindTile, MachineTile } from "../components/KindTile";
import { useListUrl, type SortState } from "../components/list";
import { PanelContext } from "../components/panel/context";
import { WhyNote } from "../components/panel/Section";
import { ServiceIcon } from "../components/ServiceIcon";
import { overlayOpen } from "../components/topbar/popoverState";
import { EmptyState, ErrorMessage, PageSkeleton } from "../components/States";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { allCredentials } from "../lib/credentials";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { VariablesPage } from "./VariablesPage";
import { GuardLink } from "./variables/GuardLink";
import { CredentialPanel } from "./vault/CredentialPanel";
import { CredentialRow } from "./vault/CredentialRow";
import { ownersOf, searchGroups, vaultGroups, type VaultGroup } from "./vault/groups";

const defaultSort: SortState = { by: "name", desc: false };

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

/** The Vault's head: its tile, its name, and in Advanced the Credentials and Keys tabs. */
function VaultHead({ keys, actions, advanced }: { keys: boolean; actions?: ReactNode; advanced: boolean }) {
  // Inside the Keys tab the links ask before they drop an edit that is not saved.
  const Tab = keys ? GuardLink : Link;
  return (
    <>
      <header className="list-head">
        <KindTile kind="variable" size="l" />
        <h1>Vault</h1>
        {actions ? <div className="list-head__actions">{actions}</div> : null}
      </header>
      {advanced ? (
        <nav className="tabs vault__tabs" aria-label="Vault">
          <Tab to={paths.vault} className="tabs__item" aria-current={keys ? undefined : "page"}>
            Credentials
          </Tab>
          <Tab to={`${paths.vault}?tab=keys`} className="tabs__item" aria-current={keys ? "page" : undefined}>
            Keys
          </Tab>
        </nav>
      ) : keys ? (
        <p className="vault__back">
          <GuardLink to={paths.vault}>All credentials</GuardLink>
        </p>
      ) : null}
    </>
  );
}

function GroupTile({ group }: { group: VaultGroup }) {
  const o = group.owner;
  if (!o) return <KindTile kind="plain" size="m" />;
  if (o.kind === "service") return <ServiceIcon service={o.service} size="m" />;
  if (o.kind === "machine") return <MachineTile type={o.machine.type} kind={o.machine.observed?.kind} size="m" />;
  if (o.kind === "node") return <KindTile kind="node" size="m" />;
  return <KindTile kind="plain" size="m" />;
}

const kindWord = { service: "Service", machine: "Machine", node: "Node", other: "Definition" } as const;

/**
 * The Vault: credentials under what uses them (each service, machine and node, then what nothing uses), with Copy and
 * Show on each row and the credential's panel beside the list. The store's own tree of keys is the Keys tab, shown in
 * Advanced; a link to a key or a folder (`?key=`, `?folder=`) opens it in either view.
 */
export function VaultPage() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const { advanced } = useViewPrefs();
  const keys = params.get("tab") === "keys" || params.has("key") || params.has("folder");
  if (keys) return <VariablesPage head={(actions) => <VaultHead keys actions={actions} advanced={advanced} />} />;
  return <Credentials advanced={advanced} />;
}

function Credentials({ advanced }: { advanced: boolean }) {
  useDocumentTitle("Vault");
  const variables = useVariables();
  const inventory = useInventory();
  const list = useListUrl(defaultSort);
  // Kept out of the address: a value pasted here by mistake must not reach the history.
  const [query, setQuery] = useState("");
  const [said, setSaid] = useState("");
  const say = useCallback((text: string) => setSaid(text), []);
  const listRef = useRef<HTMLDivElement>(null);
  const focusRow = useRef<string | null>(null);
  const focusPanel = useRef(false);
  const navigate = useNavigate();
  // An Update, Modify or Set in the panel holding typed text: closing, moving or leaving asks first, as the Keys tab does.
  const dirty = useRef(false);
  const [pendingLeave, setPendingLeave] = useState<{ run: () => void } | null>(null);
  const onDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  const leave = useCallback((step: () => void) => {
    if (dirty.current) setPendingLeave({ run: step });
    else step();
  }, []);

  const groups = useMemo(() => vaultGroups(variables.data, inventory.data), [variables.data, inventory.data]);
  const owners = useMemo(() => ownersOf(inventory.data), [inventory.data]);
  const shown = useMemo(() => searchGroups(groups, query), [groups, query]);
  const total = useMemo(() => new Set(groups.flatMap((g) => g.credentials.map((c) => c.key))).size, [groups]);
  const missing = useMemo(() => [...new Map(groups.flatMap((g) => g.credentials.filter((c) => c.missing).map((c) => [c.key, c] as const))).values()], [groups]);
  const existingKeys = useMemo(() => new Set(variables.data?.entries.map((e) => e.key) ?? []), [variables.data]);

  // The panel's credential: any key of the store but the server's own, including a plain one a link points at.
  const peeked = list.peek !== null ? allCredentials(variables.data, { plain: true }).find((c) => c.key === list.peek) : undefined;
  const open = peeked !== undefined;
  const rowKeyOf = (g: VaultGroup, key: string) => `${g.id}|${key}`;
  const order = shown.flatMap((g) => g.credentials.map((c) => ({ row: rowKeyOf(g, c.key), key: c.key })));

  useEffect(() => {
    if (!open) return;
    document.documentElement.setAttribute("data-peek", "");
    return () => document.documentElement.removeAttribute("data-peek");
  }, [open]);

  useLayoutEffect(() => {
    const id = focusRow.current;
    if (id === null) return;
    focusRow.current = null;
    const link = listRef.current?.querySelector<HTMLElement>(`[data-row-link="${CSS.escape(id)}"]`);
    link?.focus();
    link?.scrollIntoView?.({ block: "nearest" });
  });

  const openRow = (key: string) =>
    leave(() => {
      focusPanel.current = true;
      list.openPeek(key);
    });
  const closePanel = useCallback(
    () =>
      leave(() => {
        if (list.peek !== null) focusRow.current = order.find((o) => o.key === list.peek)?.row ?? null;
        list.closePeek();
      }),
    [leave, list, order],
  );

  // Reloading asks first while the panel holds an edit, and so does any link: a row's, an owner's, the sidebar's.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current) event.preventDefault();
    };
    const guard = (event: MouseEvent) => {
      if (!dirty.current || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.closest("dialog")) return;
      if (link.origin !== window.location.origin || link.target === "_blank" || link.hasAttribute("download")) return;
      event.preventDefault();
      event.stopPropagation();
      leave(() => void navigate(`${link.pathname}${link.search}${link.hash}`));
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guard, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guard, true);
    };
  }, [leave, navigate]);

  // `j` and `k` move through the rows and the panel follows, Escape closes the panel and returns focus to its row.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
      if (overlayOpen()) return;
      if (event.key === "Escape" && open) {
        event.preventDefault();
        closePanel();
        return;
      }
      if ((event.key !== "j" && event.key !== "k") || order.length === 0) return;
      event.preventDefault();
      const active = document.activeElement;
      const onRow = active instanceof HTMLElement && active.dataset.rowLink !== undefined ? active.dataset.rowLink : null;
      const at = onRow !== null ? order.findIndex((o) => o.row === onRow) : open ? order.findIndex((o) => o.key === list.peek) : -1;
      const step = event.key === "j" ? 1 : -1;
      const next = order[at < 0 ? (step > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + step))];
      if (open) {
        leave(() => {
          focusRow.current = next.row;
          list.openPeek(next.key, { replace: true });
        });
      } else {
        const link = listRef.current?.querySelector<HTMLElement>(`[data-row-link="${CSS.escape(next.row)}"]`);
        link?.focus();
        link?.scrollIntoView?.({ block: "nearest" });
        focusRow.current = null;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (variables.isPending) return <PageSkeleton rows={4} />;
  if (!variables.data) return <ErrorMessage error={variables.error} title="The vault could not be loaded" />;

  const searchBox = (
    <label className="vault__search">
      <Search size={16} aria-hidden="true" />
      <input type="search" placeholder="Search services, machines, keys" aria-label="Search credentials" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
    </label>
  );

  return (
    <div className="list-page vault">
      <VaultHead keys={false} advanced={advanced} actions={searchBox} />
      {inventory.error ? <ErrorMessage error={inventory.error} title="The inventory could not be loaded: credentials are shown under their addresses" /> : null}
      {missing.length > 0 && !query ? (
        <WhyNote
          status="not-set"
          word={missing.length === 1 ? "1 key is referenced and not set" : `${missing.length} keys are referenced and not set`}
          actions={
            <Link className="button button--small" to={list.peekHref(missing[0].key)} aria-label={`Set ${missing[0].label}`}>
              Set
            </Link>
          }
        >
          {missing.map((c) => c.label).join(", ")}
        </WhyNote>
      ) : null}
      <PanelContext.Provider
        value={{
          close: closePanel,
          pageHref: null,
          takeFocus: () => {
            const take = focusPanel.current;
            focusPanel.current = false;
            return take;
          },
        }}
      >
        <div className="vault__list" ref={listRef} data-open={open || undefined}>
          {total === 0 ? (
            <EmptyState compact title="No credentials yet">
              A credential is a secret a service's or a machine's definition asks for. Plain values are under Keys, in Advanced.
            </EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState compact title="Nothing matches">Searches services, machines and keys, never values.</EmptyState>
          ) : (
            shown.map((g) => {
              const head = `vault-g-${g.id}`;
              return (
                <section key={g.id} className="vgroup" aria-labelledby={head}>
                  <div className="vgroup__head">
                    <GroupTile group={g} />
                    <h2 id={head} className="vgroup__name">
                      {g.owner?.href ? (
                        <Link to={g.owner.href} title={`Open ${kindWord[g.owner.kind].toLowerCase()} ${g.name}`}>
                          {g.name}
                        </Link>
                      ) : (
                        <span className={g.owner?.kind === "other" ? "mono" : undefined}>{g.name}</span>
                      )}
                    </h2>
                    {g.owner?.kind === "service" ? <span className="vgroup__sub">{g.owner.machine.name}</span> : null}
                    {g.owner && advanced ? <span className="vgroup__sub mono">{g.owner.address}</span> : null}
                  </div>
                  <ul className="vrows" aria-labelledby={head}>
                    {g.credentials.map((c) => (
                      <CredentialRow
                        key={c.key}
                        c={c}
                        owner={g.owner ? g.name : null}
                        advanced={advanced}
                        rowKey={rowKeyOf(g, c.key)}
                        peekHref={list.peekHref(c.key)}
                        current={open && list.peek === c.key}
                        onOpen={() => (open && list.peek === c.key ? closePanel() : openRow(c.key))}
                        say={say}
                      />
                    ))}
                  </ul>
                </section>
              );
            })
          )}
        </div>
        {peeked ? (
          <CredentialPanel
            key={peeked.key}
            c={peeked}
            owners={owners}
            existingKeys={existingKeys}
            advanced={advanced}
            onRefresh={() => void variables.refetch()}
            say={say}
            onDirty={onDirty}
          />
        ) : null}
      </PanelContext.Provider>
      <span className="visually-hidden" aria-live="polite">
        {said}
      </span>
      <ConfirmDialog
        open={pendingLeave !== null}
        title="Drop the changes?"
        confirmLabel="Drop them"
        danger
        onClose={() => setPendingLeave(null)}
        onConfirm={() => {
          const step = pendingLeave?.run;
          setPendingLeave(null);
          dirty.current = false;
          step?.();
        }}
      >
        <p>The value you are editing is not saved yet. Leaving it drops your changes.</p>
      </ConfirmDialog>
    </div>
  );
}
