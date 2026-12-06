import { ChevronDown, GitCommitHorizontal, Pencil, RefreshCw, Save } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useRepository, useRevision, useRevisions, useSyncRepository, useTrustWorkflowSource, useUpdateRepository } from "../api/queries";
import type { Repository, Revision } from "../api/types";
import { Callout } from "../components/Callout";
import { IssueList } from "../components/IssueList";
import { Commit } from "../components/Mono";
import { KindTile } from "../components/KindTile";
import { RelativeTime } from "../components/RelativeTime";
import { StateMark } from "../components/StateMark";
import { EmptyState, ErrorMessage, PageSkeleton, Skeleton } from "../components/States";
import { WorkflowsSource } from "../components/WorkflowsSource";
import { plural } from "../lib/format";
import { SyncRow } from "./repository/sync";
import { TabHead } from "./system/TabHead";
import { useRepositorySync, type SyncView } from "./repository/useRepositorySync";

type Kind = "none" | "token" | "ssh";

/** How many revisions the history shows before it is asked for the rest. */
const recent = 15;

const intervals = [
  { seconds: 10, label: "10 s" },
  { seconds: 60, label: "60 s" },
  { seconds: 300, label: "5 min" },
  { seconds: 3_600, label: "1 h" },
];

/** The settings as they are saved now, to send back with the one that changes. */
function saved(repository: Repository) {
  return {
    url: repository.url,
    branch: repository.branch,
    pollSeconds: repository.pollSeconds,
    credentialKind: repository.credentialKind,
    credentialUsername: repository.credentialUsername,
    credentialSecret: null,
  };
}

function credentialSummary(repository: Repository): string {
  if (repository.credentialKind === "none") return "No credential";
  const what = repository.credentialKind === "ssh" ? "SSH key" : "Token";
  return `${what} ${repository.credentialSet ? "set" : "not set"}`;
}

/** "2 errors, 1 warning", or nothing for a valid revision without warnings. */
function issueSummary(revision: Revision): string {
  const parts = [
    revision.errorCount > 0 ? plural(revision.errorCount, "error") : revision.valid ? null : "Has errors",
    revision.warningCount > 0 ? plural(revision.warningCount, "warning") : null,
  ];
  return parts.filter(Boolean).join(", ");
}

/** Whether the repository is read as it should be: its state as a mark, then when it was last checked. */
function FetchStatus({ repository }: { repository: Repository }) {
  const [status, label] = !repository.url
    ? ["unchecked", "Not connected"]
    : repository.workflowsTrust?.pending
      ? ["awaiting-approval", "Waiting for trust"]
    : repository.lastFetchError
      ? ["failed", "Last fetch failed"]
      : repository.lastFetchAt
        ? ["in-sync", "In sync"]
        : ["pending", "Not fetched yet"];
  return (
    <>
      <StateMark status={status} label={label} />
      {repository.lastFetchAt ? (
        <span>
          Checked <RelativeTime value={repository.lastFetchAt} />
        </span>
      ) : null}
    </>
  );
}

function WorkflowTrust({ repository, onConfirmed }: { repository: Repository; onConfirmed: () => void }) {
  const trust = useTrustWorkflowSource();
  const state = repository.workflowsTrust;
  const pending = state?.pending;
  // A newly discovered pair must never inherit an acknowledgement of the previous one.
  const proposal = JSON.stringify([state?.sourceId, state?.pendingCommit, pending]);
  const [acknowledged, setAcknowledged] = useState("");
  if (!pending || !state?.pendingCommit) return null;
  return (
    <Callout kind="warning" title="Waiting for trust">
      <div className="stack">
        <p>{state.confirmed ? "The commit proposes a different workflows source. Existing work keeps its confirmed source." : "Finish connecting the repository: confirm its workflows source before the first fetch."}</p>
        <dl>
          <dt>Proposed URL</dt><dd className="mono break">{pending.repository}</dd>
          <dt>Credential key</dt><dd className="mono break">{pending.credentialKey ?? "None (the lab credential is reused only under the existing transport and host rules)"}{pending.credentialVersion != null ? `, version ${pending.credentialVersion}` : ""}</dd>
          {state.confirmed ? <><dt>Confirmed URL</dt><dd className="mono break">{state.confirmed.repository}</dd><dt>Confirmed credential key</dt><dd className="mono break">{state.confirmed.credentialKey ?? "None"}{state.confirmed.credentialVersion != null ? `, version ${state.confirmed.credentialVersion}` : ""}</dd></> : null}
        </dl>
        {state.blockedReason ? <p>{state.blockedReason}</p> : (
          <>
            <label className="checkbox">
              <input type="checkbox" checked={acknowledged === proposal} onChange={(e) => setAcknowledged(e.target.checked ? proposal : "")} />
              I confirm this URL and credential key may be used to fetch workflows.
            </label>
            <button type="button" className="button" disabled={acknowledged !== proposal || trust.isPending}
              onClick={() => trust.mutate({ sourceId: state.sourceId, commit: state.pendingCommit!, repository: pending.repository, credentialKey: pending.credentialKey, credentialVersion: pending.credentialVersion }, { onSuccess: onConfirmed })}>
              Confirm workflows source
            </button>
          </>
        )}
        <ErrorMessage error={trust.error} />
      </div>
    </Callout>
  );
}

function SourceForm({ repository, onSaved, onCancel }: { repository: Repository; onSaved: (next: Repository) => void; onCancel?: () => void }) {
  const update = useUpdateRepository();
  const [url, setUrl] = useState(repository.url ?? "");
  const [branch, setBranch] = useState(repository.branch);
  const [kind, setKind] = useState<Kind>((["none", "token", "ssh"].includes(repository.credentialKind) ? repository.credentialKind : "none") as Kind);
  const [username, setUsername] = useState(repository.credentialUsername ?? "");
  const [secret, setSecret] = useState("");
  const credentialSet = repository.credentialSet;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!branch.trim()) return;
    update.mutate(
      {
        ...saved(repository),
        url: url.trim() || null,
        branch: branch.trim(),
        credentialKind: kind,
        credentialUsername: kind === "token" ? username.trim() || null : null,
        credentialSecret: kind !== "none" && secret ? secret : null,
      },
      { onSuccess: onSaved },
    );
  }

  return (
    <form className="form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="repo-url">URL</label>
        <input
          id="repo-url"
          className="mono"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://git.example.org/homelab/lab.git"
          spellCheck={false}
          autoCapitalize="off"
          aria-describedby="repo-url-hint"
        />
        <div id="repo-url-hint" className="field__hint">
          HTTPS, SSH, or a path on the server. Leave empty to disconnect.
        </div>
      </div>
      <div className="field">
        <label htmlFor="repo-branch">Branch</label>
        <input id="repo-branch" className="mono" value={branch} onChange={(e) => setBranch(e.target.value)} required spellCheck={false} />
      </div>
      <fieldset className="field">
        <legend>Credential</legend>
        <div className="radio-row radio-row--inline">
          {(["none", "token", "ssh"] as const).map((k) => (
            <label className="radio" key={k}>
              <input type="radio" name="credential-kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
              <span>{k === "none" ? "None" : k === "token" ? "Token (HTTPS)" : "SSH key"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {kind === "token" ? (
        <div className="field">
          <label htmlFor="repo-user">User name</label>
          <input id="repo-user" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
      ) : null}
      {kind !== "none" ? (
        <div className="field">
          <label htmlFor="repo-secret">
            {kind === "token" ? "Token" : "Private key"}{" "}
            {credentialSet ? <StateMark status="active" label="Set" variant="quiet" /> : <StateMark status="not-set" variant="quiet" />}
          </label>
          {kind === "token" ? (
            <input
              id="repo-secret"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoComplete="new-password"
              placeholder={credentialSet ? "Leave empty to keep the saved credential" : ""}
              aria-describedby="repo-secret-hint"
            />
          ) : (
            <textarea
              id="repo-secret"
              className="mono"
              rows={4}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={credentialSet ? "Leave empty to keep the saved key" : "-----BEGIN OPENSSH PRIVATE KEY-----"}
              aria-describedby="repo-secret-hint"
            />
          )}
          <div id="repo-secret-hint" className="field__hint">
            Write-only: it is stored as a secret and never shown again.
          </div>
        </div>
      ) : null}
      <ErrorMessage error={update.error} />
      <div className="button-row">
        <button type="submit" className="button button--primary" disabled={update.isPending || !branch.trim()}>
          <Save size={15} aria-hidden="true" />
          {update.isPending ? "Saving…" : "Save"}
        </button>
        {onCancel ? (
          <button type="button" className="button" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Where the lab repository is read from, as the first row of the tab: its address, branch and credential, its state, and
 * the two things to do with it. The form opens under the row only to change it.
 */
function Source({ repository, onSaved, sync }: { repository: Repository; onSaved: () => void; sync: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const open = editing || !repository.url;
  return (
    <section className="repo-src" aria-labelledby="repo-source">
      <h2 id="repo-source" className="visually-hidden">
        Source
      </h2>
      <div className="repo-src__row">
        <KindTile kind="repo" size="l" />
        <div className="repo-src__main">
          <span className="repo-src__url mono">{repository.url ?? "No repository yet"}</span>
          <span className="repo-src__sub">
            <span className="mono">{repository.branch}</span>
            <span>{credentialSummary(repository)}</span>
            <FetchStatus repository={repository} />
          </span>
        </div>
        <div className="repo-src__actions">
          {repository.url && !editing ? (
            <button type="button" className="button" onClick={() => setEditing(true)}>
              <Pencil size={15} aria-hidden="true" />
              Edit
            </button>
          ) : null}
          {sync}
        </div>
      </div>
      {open ? (
        <div className="repo-src__form">
          <SourceForm
            repository={repository}
            onSaved={() => {
              setEditing(false);
              onSaved();
            }}
            onCancel={repository.url ? () => setEditing(false) : undefined}
          />
        </div>
      ) : null}
    </section>
  );
}

/** How often the repository is checked: the one setting worth keeping in view. A usual interval saves when it is chosen. */
function CheckInterval({ repository }: { repository: Repository }) {
  const update = useUpdateRepository();
  const [other, setOther] = useState(false);
  const [seconds, setSeconds] = useState(String(repository.pollSeconds));
  const custom = other || !intervals.some((interval) => interval.seconds === repository.pollSeconds);
  const value = Number(seconds);
  const valid = Number.isInteger(value) && value >= 10 && value <= 86_400;
  const save = (pollSeconds: number) => update.mutate({ ...saved(repository), pollSeconds }, { onSuccess: () => setOther(false) });

  return (
    <section className="repo-side__section" aria-labelledby="repo-interval">
      <h2 id="repo-interval" className="repo-side__heading">
        Check every
      </h2>
      <div className="choice" role="group" aria-labelledby="repo-interval">
        {intervals.map((interval) => (
          <button
            key={interval.seconds}
            type="button"
            className="choice__item"
            aria-pressed={!custom && repository.pollSeconds === interval.seconds}
            disabled={update.isPending}
            onClick={() => (interval.seconds === repository.pollSeconds ? setOther(false) : save(interval.seconds))}
          >
            {interval.label}
          </button>
        ))}
        <button
          type="button"
          className="choice__item"
          aria-pressed={custom}
          disabled={update.isPending}
          onClick={() => {
            setSeconds(String(repository.pollSeconds));
            setOther(true);
          }}
        >
          Other
        </button>
      </div>
      {custom ? (
        <form
          className="repo-interval"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) save(value);
          }}
        >
          <input
            type="number"
            min={10}
            max={86_400}
            className="input--narrow num"
            value={seconds}
            onChange={(e) => setSeconds(e.target.value)}
            aria-label="Seconds between checks"
            aria-invalid={!valid || undefined}
            aria-describedby="repo-interval-hint"
          />
          <button type="submit" className="button" disabled={update.isPending || !valid || value === repository.pollSeconds}>
            {update.isPending ? "Saving…" : "Save"}
          </button>
          <div id="repo-interval-hint" className={valid ? "field__hint" : "field__error"}>
            Seconds, from 10 to once a day (86400).
          </div>
        </form>
      ) : null}
      <ErrorMessage error={update.error} />
    </section>
  );
}

function CurrentRevision({ repository }: { repository: Repository }) {
  const revision = repository.revision;
  const issues = revision ? issueSummary(revision) : "";
  return (
    <section className="repo-side__section" aria-labelledby="repo-current">
      <h2 id="repo-current" className="repo-side__heading">
        Current revision
      </h2>
      {revision ? (
        <>
          <span className="repo-current__commit">
            <GitCommitHorizontal size={16} aria-hidden="true" />
            <Commit commit={revision.commit} length={10} />
          </span>
          <span>{revision.subject ?? <span className="muted">(no subject)</span>}</span>
          <span className="muted small">
            {revision.author ? `${revision.author}, loaded ` : "Loaded "}
            <RelativeTime value={revision.loadedAt} />
          </span>
          {issues ? (
            <StateMark status={revision.valid ? "degraded" : "invalid"} label={issues} />
          ) : (
            <StateMark status="in-sync" label="Valid" variant="quiet" />
          )}
        </>
      ) : (
        <span className="muted">{repository.url ? "None yet: the first fetch loads one." : "None yet."}</span>
      )}
    </section>
  );
}

function RevisionIssues({ id }: { id: string }) {
  const { data, error, isPending } = useRevision(id);
  if (isPending) return <Skeleton height={32} />;
  if (!data) return <ErrorMessage error={error} />;
  return <IssueList issues={data.issues} emptyText="This revision has no issues." />;
}

function History({ latestId, connected, branch, sync }: { latestId: string | null; connected: boolean; branch: string; sync: SyncView }) {
  const { data, error, isPending } = useRevisions();
  const [params, setParams] = useSearchParams();
  const [all, setAll] = useState(false);
  const selected = params.get("revision");

  if (isPending) return <Skeleton height={120} />;
  if (!data) return <ErrorMessage error={error} title="The revision history could not be loaded" />;
  const shown = sync.live ?? sync.upToDate;
  if (data.length === 0 && !shown) {
    return (
      <EmptyState compact title="No revisions loaded yet">
        {connected ? "The first fetch loads one." : "Save a repository URL under Source to load the first revision."}
      </EmptyState>
    );
  }
  // A linked revision further back than the recent ones still has to be on the page.
  const far = data.findIndex((r) => r.id === selected) >= recent;
  const rows = all || far ? data : data.slice(0, recent);

  return (
    <div>
      <div className="revs">
        <div className="revs__inner">
          <div className="revs__head" aria-hidden="true">
            <span>Commit</span>
            <span>Change</span>
            <span>Author</span>
            <span>Loaded</span>
            <span>Definition</span>
          </div>
          <ul className="revs__list" aria-label="Revision history">
            {shown ? (
              <SyncRow
                sync={shown}
                done={!sync.live}
                nothingNew={Boolean(shown.commit) && shown.commit === sync.baseCommit}
                branch={branch}
              />
            ) : null}
            {rows.map((r, index) => {
              const issues = issueSummary(r);
              const open = r.id === selected && issues !== "";
              // The same commit twice means its workflows resolved differently; only then does the digest tell them apart.
              const twin = rows[index - 1]?.commit === r.commit || rows[index + 1]?.commit === r.commit;
              return (
                <li key={r.id} className={r.id === sync.freshId ? "revs__item revs__item--fresh" : "revs__item"}>
                  <div className="revs__row">
                    <span>
                      <Commit commit={r.commit} />
                      {twin && r.workflowsDigest ? (
                        <span className="muted small" title={`A revision is its commit and what its workflow references resolved to (${r.workflowsDigest})`}>
                          {" "}
                          + <code className="mono">{r.workflowsDigest.slice(0, 7)}</code>
                        </span>
                      ) : null}
                    </span>
                    <span className="revs__change">
                      <span className="revs__subject" title={r.subject ?? undefined}>
                        {r.subject ?? <span className="muted">—</span>}
                      </span>
                      {r.id === latestId ? <span className="sys-chip" data-tone="live">Current</span> : null}
                      {r.id === sync.freshId ? <span className="sys-chip" data-tone="ok">New</span> : null}
                      {r.isCurrentSource ? null : <span className="sys-chip">Previous source</span>}
                    </span>
                    <span className="muted small">{r.author ?? "—"}</span>
                    <span className="muted small nowrap">
                      <RelativeTime value={r.loadedAt} />
                    </span>
                    <span>
                      {issues ? (
                        <button
                          type="button"
                          className="rev-issues"
                          aria-expanded={open}
                          aria-label={issues}
                          onClick={() => setParams(open ? {} : { revision: r.id }, { replace: true })}
                        >
                          <StateMark status={r.valid ? "degraded" : "invalid"} label={issues} />
                          <ChevronDown size={14} aria-hidden="true" />
                        </button>
                      ) : (
                        <StateMark status="in-sync" label="Valid" variant="quiet" />
                      )}
                    </span>
                  </div>
                  {open ? (
                    <div className="revs__issues">
                      <RevisionIssues id={r.id} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      {data.length > recent ? (
        <div className="revs__foot">
          <span>Showing the last {rows.length} revisions</span>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              if (far) setParams({}, { replace: true });
              setAll(rows.length <= recent);
            }}
          >
            {rows.length > recent ? `Show only the last ${recent}` : `Show the last ${data.length}`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function RepositoryPage() {
  const [watching, setWatching] = useState(false);
  const { data, error, isPending } = useRepository({ fast: watching });
  const sync = useSyncRepository();
  const [params] = useSearchParams();
  const progress = useRepositorySync(data);

  useEffect(() => {
    if (!watching) return;
    const t = setTimeout(() => setWatching(false), 30_000);
    return () => clearTimeout(t);
  }, [watching]);

  if (isPending) return <PageSkeleton rows={2} />;
  if (!data) return <ErrorMessage error={error} title="The repository settings could not be loaded" />;

  const workflows = data.workflows ?? null;
  const tab = workflows && params.get("tab") === "workflows" ? "workflows" : "history";
  const syncButton = (
    <button
      type="button"
      className="button button--primary"
      disabled={!data.url || sync.isPending || progress.live !== null}
      onClick={() => {
        progress.request();
        // Look often until the server reports the sync; then the repository query polls every second by itself.
        setWatching(true);
        sync.mutate(undefined, { onError: progress.cancel });
      }}
    >
      <RefreshCw size={15} aria-hidden="true" className={progress.live ? "spin" : undefined} />
      {progress.live ? "Syncing…" : "Sync now"}
    </button>
  );
  return (
    <div className="sys-repo">
      <TabHead title="Repository" />
      <Source repository={data} onSaved={() => setWatching(true)} sync={syncButton} />
      <ErrorMessage error={sync.error} />
      <WorkflowTrust repository={data} onConfirmed={() => setWatching(true)} />
      {data.lastFetchError ? (
        <Callout kind="danger" title="The last fetch failed">
          <span className="mono small break">{data.lastFetchError}</span>
        </Callout>
      ) : null}
      <div className="repo">
        <div className="repo__main">
          <nav className="sys-subtabs" aria-label="Repository sections">
            <Link to={{ search: "" }} replace className="sys-subtab" aria-current={tab === "history" ? "page" : undefined}>
              Commits
            </Link>
            {workflows ? (
              <Link to={{ search: "?tab=workflows" }} replace className="sys-subtab" aria-current={tab === "workflows" ? "page" : undefined}>
                Workflows <span className="sys-subtab__n">{workflows.workflows.length}</span>
              </Link>
            ) : null}
          </nav>
          {tab === "workflows" && workflows ? (
            <WorkflowsSource workflows={workflows} />
          ) : (
            <History latestId={data.revision?.id ?? null} connected={Boolean(data.url)} branch={data.branch} sync={progress} />
          )}
        </div>
        <aside className="repo-side" aria-label="Repository settings">
          <CheckInterval repository={data} />
          <CurrentRevision repository={data} />
        </aside>
      </div>
    </div>
  );
}
