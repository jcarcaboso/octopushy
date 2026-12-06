import { CircleX, GitBranch, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useRepository, useRuns, useSyncRepository } from "../../api/queries";
import type { RunSummary } from "../../api/types";
import { formatAge } from "../../lib/downNow";
import { plural, shortCommit } from "../../lib/format";
import { paths } from "../../lib/paths";
import { runProgress, runTarget, runTitle } from "../../lib/runs";
import { useRepositorySync } from "../../pages/repository/useRepositorySync";
import { KindTile } from "../KindTile";
import { RunDecisionDialog } from "../RunDecision";
import { ErrorMessage } from "../States";
import { StateMark } from "../StateMark";
import { useNow } from "../useNow";
import { Detached, Popover } from "./Popover";
import { triggerProps, usePopover } from "./popoverState";
import { SyncContext, useSync, type SyncApi } from "./syncState";

/** The steps of a sync, in order, as the server names them (RepositorySyncPhases), and as pages/repository/sync shows them. */
const syncPhases = [
  ["fetch", "Fetch"],
  ["workflows", "Workflows"],
  ["validate", "Validate"],
  ["apply", "Apply"],
] as const;

/** Holds the shell's one sync: the Sync button, the Down queue's "Sync again" and the command bar all start this one. */
export function SyncProvider({ children }: { children: ReactNode }) {
  const [watching, setWatching] = useState(false);
  const { data: repository } = useRepository({ fast: watching });
  const sync = useSyncRepository();
  const progress = useRepositorySync(repository);
  const [mine, setMine] = useState<{ baseCommit: string | null; seen: boolean } | null>(null);
  const [ended, setEnded] = useState<{ baseCommit: string | null } | null>(null);

  // A sync started here: once its progress has shown and gone, it has ended (adjusted while rendering, as useRepositorySync does).
  if (mine && progress.live && !mine.seen) setMine({ ...mine, seen: true });
  if (mine?.seen && !progress.live) {
    setMine(null);
    setEnded({ baseCommit: mine.baseCommit });
  }

  useEffect(() => {
    if (!watching) return;
    const timer = setTimeout(() => setWatching(false), 30_000);
    return () => clearTimeout(timer);
  }, [watching]);

  const canStart = Boolean(repository?.url) && !progress.live && !sync.isPending;
  const value = useMemo<SyncApi>(
    () => ({
      repository,
      progress,
      canStart,
      error: sync.error,
      ended,
      seen: () => {
        setEnded(null);
        sync.reset();
      },
      start: () => {
        if (!canStart) return;
        setEnded(null);
        setMine({ baseCommit: repository?.revision?.commit ?? null, seen: false });
        progress.request();
        // Look often until the server reports the sync; then the repository query polls every second by itself.
        setWatching(true);
        sync.mutate(undefined, {
          onError: () => {
            progress.cancel();
            setMine(null);
          },
        });
      },
    }),
    [repository, progress, canStart, sync, ended],
  );
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

/** The four phases as a track: done, the one under way, still to come. */
function Track({ phase }: { phase: string }) {
  const at = syncPhases.findIndex(([name]) => name === phase);
  return (
    <span className="track" aria-hidden="true">
      {syncPhases.map(([name], i) => (
        <span key={name} className={`track__segment ${i < at ? "track__segment--success" : i === at ? "track__segment--now" : "track__segment--todo"}`} />
      ))}
    </span>
  );
}

/** The runs a commit led to: those the revision started, newest first. */
function useLedTo(commit: string | null | undefined): RunSummary[] | null {
  const { data } = useRuns(null);
  if (!data || !commit) return null;
  return data.filter((run) => run.commit === commit && run.reason === "revision");
}

function LedTo({ commit, fresh }: { commit: string; fresh: boolean }) {
  const runs = useLedTo(commit);
  const [deciding, setDeciding] = useState<RunSummary | null>(null);
  if (!runs) return null;
  return (
    <>
      <div className="pop__label">{runs.length === 0 ? "No runs from this commit" : fresh ? `${plural(runs.length, "run")} proposed` : "Led to"}</div>
      {runs.length > 0 ? (
        <ul className="pop__list">
          {runs.slice(0, 6).map((run) => {
            const waiting = run.status === "awaiting-approval";
            const approval = runProgress(run).approval;
            return (
              <li key={run.id} className="prow">
                <StateMark status={run.status} iconOnly />
                <Link className="prow__main" to={paths.run(run.id)}>
                  <span className="prow__title">
                    {runTitle(run)} {runTarget(run).name}
                  </span>
                  {runProgress(run).note ? <span className="prow__sub">{runProgress(run).note}</span> : null}
                </Link>
                <Link className="button button--small" to={paths.run(run.id)}>
                  {waiting ? "Review" : "Open"}
                </Link>
                {waiting && approval?.planSha256 ? (
                  <button type="button" className="button button--small button--primary" onClick={() => setDeciding(run)}>
                    Approve
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {deciding ? (
        <Detached>
          <RunDecisionDialog kind="approve" run={deciding} onClose={() => setDeciding(null)} />
        </Detached>
      ) : null}
    </>
  );
}

function SyncPopoverBody({ api }: { api: SyncApi }) {
  const now = useNow();
  const repository = api.repository!;
  const revision = repository.revision;
  const fetched = formatAge(repository.lastFetchAt, now);
  // The server refused the sync asked for here, from the bar, the Down queue or the command bar.
  const refused = api.error ? <ErrorMessage error={api.error} title="The sync was not started" /> : null;
  if (repository.lastFetchError) {
    return (
      <>
        {refused}
        <div className="pop__head">
          <StateMark status="failed" label="Fetch failed" />
        </div>
        <pre className="pop__log">{repository.lastFetchError}</pre>
        <p className="pop__note">
          {revision ? (
            <>
              Still on <span className="mono">{shortCommit(revision.commit)}</span>
              {fetched ? `, fetched ${fetched} ago` : ""}.
            </>
          ) : (
            "No revision loaded yet."
          )}
        </p>
        <div className="pop__foot">
          <button type="button" className="button button--small button--primary" onClick={api.start} disabled={!api.canStart}>
            <RefreshCw size={15} aria-hidden="true" />
            Sync again
          </button>
          <Link className="button button--small" to={paths.repository}>
            Source
          </Link>
        </div>
      </>
    );
  }
  const fresh = Boolean(api.ended && revision && revision.commit !== api.ended.baseCommit);
  const nothingNew = Boolean(api.ended && !fresh);
  return (
    <>
      {refused}
      <div className="pop__head">
        <KindTile kind="repo" size="s" />
        <h2>{repository.branch}</h2>
        <span className="pop__aside">
          {nothingNew ? "No new commits · " : fresh ? "New commit · " : ""}
          {fetched ? `fetched ${fetched} ago` : "not fetched yet"}
        </span>
      </div>
      {revision ? (
        <>
          <p className="pop__commit">
            <span className="mono">{shortCommit(revision.commit)}</span> {revision.subject}
          </p>
          {!revision.valid ? (
            <p className="pop__note">
              <StateMark status="invalid" label={plural(revision.errorCount, "error")} /> in this revision.{" "}
              <Link to={paths.repository}>Open it</Link>
            </p>
          ) : null}
          <LedTo commit={revision.commit} fresh={fresh} />
        </>
      ) : (
        <p className="pop__note">No revision loaded yet.</p>
      )}
      {repository.workflowsTrust?.pending ? (
        <p className="pop__note">
          <StateMark status="awaiting-approval" label="A new workflows source waits for your trust" />{" "}
          <Link to={paths.repository}>Review</Link>
        </p>
      ) : null}
      <div className="pop__foot">
        <Link className="button button--small button--ghost" to={paths.repository}>
          Commits
        </Link>
        <Link className="button button--small button--ghost" to={paths.editor}>
          Editor
        </Link>
      </div>
    </>
  );
}

/**
 * Repository sync in the top bar: the commit and how long ago it was fetched, which opens what it led to, and Sync.
 * While a sync runs, its phases in place. A missing repository or a failed fetch shows here.
 */
export function SyncControl() {
  const api = useSync();
  const pop = usePopover();
  const now = useNow();
  const { repository, progress, ended } = api;
  const { show } = pop;

  // A sync started here opens what it led to when it ends.
  useEffect(() => {
    if (ended) show();
  }, [ended, show]);
  // A refused sync opens the server's answer, once for each refusal, wherever it was asked for.
  const refusal = useRef<unknown>(null);
  useEffect(() => {
    if (!api.error || api.error === refusal.current) return;
    refusal.current = api.error;
    show();
  }, [api.error, show]);

  if (!repository) return null;
  if (!repository.url) {
    return (
      <Link to={paths.repository} className="sync sync__info" data-state="none" aria-label="Repository: No repository">
        <StateMark status="not-set" label="No repository" />
      </Link>
    );
  }
  if (progress.live) {
    const phase = syncPhases.find(([name]) => name === progress.live!.phase)?.[1] ?? progress.live.phase;
    return (
      <div className="sync" data-state="running" role="status" aria-label={`Syncing: ${phase}`}>
        <LoaderCircle size={15} className="spin" aria-hidden="true" />
        <span className="sync__phase">{phase}</span>
        <Track phase={progress.live.phase} />
      </div>
    );
  }
  const failed = Boolean(repository.lastFetchError);
  const commit = repository.revision?.commit ?? repository.headCommit;
  const age = formatAge(repository.lastFetchAt, now);
  return (
    <div className="sync" data-state={failed ? "failed" : "idle"}>
      <button
        type="button"
        className="sync__info"
        {...triggerProps(pop)}
        onClick={() => {
          if (pop.open) api.seen();
          pop.toggle();
        }}
        aria-label={failed ? "Repository: Fetch failed" : `Repository: ${repository.branch} at ${shortCommit(commit)}${age ? `, fetched ${age} ago` : ""}`}
        title={failed ? "The last fetch failed" : `${repository.branch}${age ? `, fetched ${age} ago` : ""}`}
      >
        {failed ? <CircleX size={15} aria-hidden="true" /> : <GitBranch size={15} aria-hidden="true" />}
        {failed ? <span>Fetch failed</span> : <span className="mono sync__commit">{shortCommit(commit) || "—"}</span>}
        {!failed && age ? <span className="sync__age">{age}</span> : null}
      </button>
      <button type="button" className="sync__go" onClick={api.start} disabled={!api.canStart} title="Sync the repository">
        <RefreshCw size={15} aria-hidden="true" />
        <span>Sync</span>
      </button>
      <Popover pop={{ ...pop, close: (refocus) => { api.seen(); pop.close(refocus); } }} label="Repository" className="pop--sync">
        <SyncPopoverBody api={api} />
      </Popover>
    </div>
  );
}
