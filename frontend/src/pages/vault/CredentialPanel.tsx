import { Ban, Check, Copy, Eye, EyeOff, Pencil, Replace } from "lucide-react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useCopyCredential } from "../../components/credentials/useCopyCredential";
import { KindTile, MachineTile } from "../../components/KindTile";
import { DetailSection, WhyNote } from "../../components/panel/Section";
import { PanelContext } from "../../components/panel/context";
import { SidePanel } from "../../components/panel/SidePanel";
import { RelativeTime } from "../../components/RelativeTime";
import { ServiceIcon } from "../../components/ServiceIcon";
import { copyable, useReveal, type Credential } from "../../lib/credentials";
import { paths } from "../../lib/paths";
import { EditValue } from "../variables/EditValue";
import { useValueEdit } from "../variables/useValueEdit";
import { NewEntryForm } from "../variables/NewEntryForm";
import { VersionsTab } from "../variables/VersionsTab";
import { CredentialState, EnvRows, type Say } from "./CredentialRow";
import { envPairs } from "./env";
import { definitionUsers, namesOf, ownerAt, type Owner } from "./groups";

function OwnerTile({ owner }: { owner: Owner }) {
  if (owner.kind === "service") return <ServiceIcon service={owner.service} size="s" />;
  if (owner.kind === "machine") return <MachineTile type={owner.machine.type} kind={owner.machine.observed?.kind} size="s" />;
  if (owner.kind === "node") return <KindTile kind="node" size="s" />;
  return <KindTile kind="plain" size="s" />;
}

/** An owner as a link that opens its own panel. */
function Where({ owner }: { owner: Owner }) {
  if (!owner.href) return <span className="where mono">{owner.name}</span>;
  return (
    <Link className="where" to={owner.href}>
      <OwnerTile owner={owner} />
      {owner.name}
    </Link>
  );
}

const noun: Record<Exclude<Owner["kind"], "other">, string> = { service: "service", machine: "machine", node: "node" };
const kindWord: Record<Owner["kind"], string> = { service: "Service", machine: "Machine", node: "Node", other: "" };

interface Props {
  c: Credential;
  owners: Map<string, Owner>;
  existingKeys: ReadonlySet<string>;
  advanced: boolean;
  onRefresh: () => void;
  say: Say;
  /** Whether an Update, Modify or Set holds typed text, so the page can ask before the panel closes or moves. */
  onDirty: (dirty: boolean) => void;
}

/**
 * A credential's panel: its value with Copy and Show, what uses it, its versions with the one in use, and Update,
 * Modify, making another version active and Revoke, all by the Variables page's own components and their rules. A key
 * not set opens its Set form.
 */
export function CredentialPanel({ c, owners, existingKeys, advanced, onRefresh, say, onDirty }: Props) {
  // Whatever it held goes with it.
  useEffect(() => () => onDirty(false), [onDirty]);
  const users = definitionUsers(c).map((u) => ownerAt(owners, u));
  const runs = c.usedBy.filter((u) => u.startsWith("run #"));
  const sub = users.length ? users.map((o) => <Where key={o.address} owner={o} />) : <span>Not used</span>;
  const tile = <KindTile kind="variable" size="l" />;

  if (c.missing || !c.entry) {
    return (
      <SidePanel title={c.label} tile={tile} state={<CredentialState c={c} advanced={advanced} />} sub={sub}>
        <MissingBody c={c} users={users} existingKeys={existingKeys} onDirty={onDirty} />
      </SidePanel>
    );
  }
  return <SetPanel c={c} entry={c.entry} users={users} runs={runs} sub={sub} tile={tile} advanced={advanced} onRefresh={onRefresh} say={say} onDirty={onDirty} />;
}

function MissingBody({ c, users, existingKeys, onDirty }: { c: Credential; users: Owner[]; existingKeys: ReadonlySet<string>; onDirty: (dirty: boolean) => void }) {
  const panel = useContext(PanelContext);
  const navigate = useNavigate();
  return (
    <>
      <WhyNote status="not-set" word="Referenced, not set">
        {users.length ? `${namesOf(users.map((o) => o.name))} ${users.length === 1 ? "asks" : "ask"} for it. The next run that needs it fails.` : "A definition asks for it."}
      </WhyNote>
      <div className="vpanel__set">
        <NewEntryForm
          initialKey={c.key}
          initialVisibility={c.mustBePlain ? "plain" : "secret"}
          backLabel="Vault"
          existingKeys={existingKeys}
          onOpen={(key) => void navigate(paths.credentialPeek(key), { replace: true })}
          onSaved={noop}
          onCancel={() => {
            onDirty(false);
            panel?.close();
          }}
          onDirty={onDirty}
        />
      </div>
    </>
  );
}

// Saved: the store refetches, and the same `?peek=` shows the credential, set.
const noop = () => {};

interface SetProps {
  c: Credential;
  entry: NonNullable<Credential["entry"]>;
  users: Owner[];
  runs: string[];
  sub: ReactNode;
  tile: ReactNode;
  advanced: boolean;
  onRefresh: () => void;
  say: Say;
  onDirty: (dirty: boolean) => void;
}

function SetPanel({ c, entry, users, runs, sub, tile, advanced, onRefresh, say, onDirty }: SetProps) {
  const reveal = useReveal();
  const { copy, copied } = useCopyCredential(reveal);
  const [open, setOpen] = useState(false);
  const draft = useValueEdit(entry);
  const edit = draft.edit;
  useEffect(() => onDirty(draft.changed), [draft.changed, onDirty]);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped to open a version's form in VersionsTab from the panel's own buttons.
  const [ask, setAsk] = useState<{ n: number; kind: "promote" | "revoke"; version: number } | null>(null);

  const secret = c.secret;
  const value = reveal.valueOf(c);
  const shown = secret ? open && value !== undefined : true;
  const env = shown ? envPairs(value) : null;
  const names = users.map((o) => (o.kind === "other" ? o.name : `${o.name} (${noun[o.kind]})`));
  const who = names.length ? namesOf(names) : null;
  const affected = {
    promote: who ? ` ${who} ${names.length === 1 ? "gets" : "get"} it on ${names.length === 1 ? "its" : "their"} next deploy.` : null,
    revoke: who ? ` ${who} cannot be given this version on ${names.length === 1 ? "its" : "their"} next deploy.` : null,
  };

  async function show() {
    if (shown) {
      setOpen(false);
      reveal.hide(c);
      say(`${c.label} hidden`);
      return;
    }
    const got = await reveal.reveal(c);
    if (got === undefined) return;
    setOpen(true);
    say(`Showing ${c.label}`);
  }

  async function modify() {
    setNotice(null);
    if (!secret) {
      draft.start("modify", entry.value ?? "");
      return;
    }
    setOpening(true);
    const got = await reveal.reveal(c);
    setOpening(false);
    // The value stays in the editor only: the panel's own reveal is dropped again unless it was shown.
    if (!open) reveal.hide(c);
    if (typeof got === "string") draft.start("modify", got);
  }

  const usable = entry.lines !== null;
  const canRevoke = !entry.revoked && usable;
  const actions = (
    <>
      {secret ? (
        <button type="button" className="button button--small" onClick={() => {
            setNotice(null);
            draft.start("update");
          }}>
          <Replace size={15} aria-hidden="true" /> Update
        </button>
      ) : null}
      {!secret || usable ? (
        <button type="button" className="button button--small" onClick={() => void modify()} disabled={opening || reveal.revealing(c)}>
          <Pencil size={15} aria-hidden="true" /> Modify
        </button>
      ) : null}
      {secret && canRevoke ? (
        <button
          type="button"
          className="button button--small button--danger-outline"
          onClick={() => setAsk({ n: (ask?.n ?? 0) + 1, kind: "revoke", version: entry.version })}
          aria-label={`Revoke ${c.label}, v${entry.version}`}
        >
          <Ban size={15} aria-hidden="true" /> Revoke
        </button>
      ) : null}
    </>
  );

  return (
    <SidePanel
      title={c.label}
      tile={tile}
      state={<CredentialState c={c} advanced={advanced} />}
      sub={
        <>
          {sub}
          <span>
            Saved <RelativeTime value={entry.updatedAt} />
          </span>
        </>
      }
      actions={actions}
    >
      {edit ? (
        <section className="psec" aria-label={edit.mode === "modify" ? "Modify" : "Update"}>
          <EditValue
            entry={entry}
            draft={draft}
            affected={affected.promote}
            onRefresh={onRefresh}
            onSaved={(candidate) => {
              reveal.hide(c);
              setOpen(false);
              setNotice(candidate === null ? `Saved and in use.` : `Saved as v${candidate}, a candidate. Make it active from Versions.`);
            }}
          />
        </section>
      ) : (
        <section className="psec">
          {entry.revoked ? (
            <WhyNote status="revoked" word="The version in use is revoked">
              New runs need another: make one active, or update the value.
            </WhyNote>
          ) : (
            <div className="vbox">
              <span className={shown && value !== null && value !== undefined && !env ? "vbox__val mono" : "vbox__val vbox__val--dots"}>
                {!shown || value === undefined ? "••••••••••••••••" : value === null ? "No usable version" : env ? `${env.length} keys` : value}
              </span>
              {secret && usable ? (
                <button type="button" className="button button--small vbtn" aria-pressed={shown} aria-label={`${shown ? "Hide" : "Show"} ${c.label}`} disabled={reveal.revealing(c)} onClick={() => void show()}>
                  {shown ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  <span>{shown ? "Hide" : "Show"}</span>
                </button>
              ) : null}
              {copyable(c) ? (
                <button type="button" className="button button--small button--primary vbtn" aria-label={`Copy ${c.label}`} disabled={reveal.revealing(c)} onClick={(event) => void copy(c, event.currentTarget)}>
                  {copied?.ok ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                  <span>{copied ? (copied.ok ? "Copied" : "Failed") : "Copy"}</span>
                </button>
              ) : null}
            </div>
          )}
          {env ? <EnvRows values={env} of={c.label} say={say} /> : null}
          {reveal.failed ? (
            <p className="vrow__error" role="alert">
              The value could not be revealed.
            </p>
          ) : null}
          {notice ? (
            <p className="vpanel__notice" role="status">
              {notice}
            </p>
          ) : null}
          {entry.newerVersion ? (
            <WhyNote
              status="candidate"
              word={advanced ? `v${entry.newerVersion} is a candidate` : "A new version is waiting"}
              actions={
                <button type="button" className="button button--small" onClick={() => setAsk({ n: (ask?.n ?? 0) + 1, kind: "promote", version: entry.newerVersion! })}>
                  Make it active
                </button>
              }
            >
              Saved, not in use yet.
            </WhyNote>
          ) : null}
        </section>
      )}
      <DetailSection title="Used by" count={users.length + runs.length}>
        {users.length + runs.length > 0 ? (
          <ul className="prows">
            {users.map((o) => (
              <li key={o.address}>
                {o.href ? (
                  <Link className="prow" to={o.href}>
                    <OwnerTile owner={o} />
                    <span className="prow__main">
                      <span className="prow__title">{o.name}</span>
                      {advanced ? <span className="prow__sub mono">{o.address}</span> : null}
                    </span>
                    <span className="prow__end">{kindWord[o.kind]}</span>
                  </Link>
                ) : (
                  <div className="prow">
                    <OwnerTile owner={o} />
                    <span className="prow__main">
                      <span className="prow__title mono">{o.name}</span>
                    </span>
                  </div>
                )}
              </li>
            ))}
            {runs.map((r) => (
              <li key={r}>
                <div className="prow">
                  <KindTile kind="run" size="s" />
                  <span className="prow__main">
                    <span className="prow__title">{r[0].toUpperCase() + r.slice(1)}</span>
                    <span className="prow__sub">Holds it while it runs</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="vpanel__quiet">Nothing uses it.</p>
        )}
      </DetailSection>
      {secret ? (
        <DetailSection title="Versions">
          <div className="vpanel__versions">
            <VersionsTab key={ask?.n ?? 0} entry={entry} onRefresh={onRefresh} affected={affected} initialAction={ask ? { kind: ask.kind, version: ask.version } : null} />
          </div>
        </DetailSection>
      ) : null}
      {advanced ? (
        <DetailSection title="Key" advanced>
          <div className="vpanel__key">
            <code className="mono">{c.key}</code>
            <Link className="button button--small" to={paths.vaultKey(c.key)}>
              Open in Keys
            </Link>
          </div>
        </DetailSection>
      ) : null}
    </SidePanel>
  );
}
