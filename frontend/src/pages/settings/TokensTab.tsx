import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, unwrap } from "../../api/client";
import { Callout } from "../../components/Callout";
import { CodeBlock } from "../../components/CodeBlock";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CopyButton } from "../../components/CopyButton";
import { RelativeTime } from "../../components/RelativeTime";
import { StateMark } from "../../components/StateMark";
import { ErrorMessage, Skeleton } from "../../components/States";
import { useNow } from "../../components/useNow";
import { TabHead } from "../system/TabHead";
import { lifeLeft, tokensKey, tokenState, tokenStates, useOperatorTokens } from "./tokens";

/** The one-time secret of a token just created, with its name. */
interface Created {
  name: string;
  token: string;
}

export function TokensTab() {
  const client = useQueryClient();
  const list = useOperatorTokens();
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [days, setDays] = useState(30);
  const [acknowledged, setAcknowledged] = useState(false);
  // Held only here: never in a query or mutation cache, never in browser storage.
  const [created, setCreated] = useState<Created | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [revoke, setRevoke] = useState<{ id: string; name: string } | null>(null);
  const { origin, protocol } = window.location;
  const plainHttp = protocol === "http:";
  const command = `octopushy operator login --server ${origin} --token-stdin${plainHttp ? "" : " --ca-file /path/to/public-ca.pem"}`;

  function close() {
    setAdding(false);
    setName("");
    setDays(30);
    setAcknowledged(false);
    setError(null);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!acknowledged) return;
    setPending(true);
    setError(null);
    try {
      const result = await unwrap(api.POST("/api/auth/operator-tokens", { body: { name, expiresInDays: days } }));
      setCreated({ name, token: result.token });
      close();
      await client.invalidateQueries({ queryKey: tokensKey });
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!revoke) return;
    setPending(true);
    setError(null);
    try {
      await unwrap(api.DELETE("/api/auth/operator-tokens/{id}", { params: { path: { id: revoke.id } } }));
      setRevoke(null);
      await client.invalidateQueries({ queryKey: tokensKey });
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="stack">
      <TabHead
        title="Tokens"
        lead={
          <>
            A token lets the <span className="mono">octopushy</span> CLI act as you, approvals included. It cannot create or
            manage other tokens.
          </>
        }
        actions={
          <button
            type="button"
            className="button button--primary"
            disabled={adding || created !== null}
            onClick={() => {
              setError(null);
              setAdding(true);
            }}
          >
            <Plus size={15} aria-hidden="true" />
            New token
          </button>
        }
      />
      {plainHttp ? (
        <Callout kind="warning" title="This address uses plain HTTP">
          A token travels unencrypted here, when it is created and on every CLI request. Anyone on the network path can read it
          and act as you until it expires or is revoked.
        </Callout>
      ) : null}
      {revoke ? null : <ErrorMessage error={error ?? list.error} />}
      <div className="tk-list">
        {created ? (
          <section className="once" aria-label="New token">
            <p>
              <strong>{created.name}</strong> was created. This token is shown only now: treat it like your password.
            </p>
            <div className="field">
              <label htmlFor="token-secret">Token</label>
              <div className="once__token">
                <input id="token-secret" className="mono" readOnly value={created.token} spellCheck={false} autoComplete="off" />
                <CopyButton text={created.token} label="Copy token" variant="secondary" />
              </div>
            </div>
            <CodeBlock code={command} label="Log in with the CLI" />
            <div className="button-row">
              <button type="button" className="button button--small" onClick={() => setCreated(null)}>
                I saved it
              </button>
              <span className="small muted">Pass it to the CLI on stdin, never as a command argument.</span>
            </div>
          </section>
        ) : null}
        {adding ? (
          <form
            className="tk-new"
            aria-label="New token"
            onSubmit={(event) => {
              void create(event);
            }}
          >
            <div className="field">
              <label htmlFor="token-name">Name</label>
              <input id="token-name" value={name} maxLength={80} required autoFocus onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="token-days">Expires after</label>
              <select id="token-days" value={days} onChange={(event) => setDays(Number(event.target.value))}>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={365}>365 days</option>
              </select>
            </div>
            <div className="button-row">
              <button type="submit" className="button button--primary" disabled={pending || !acknowledged}>
                Create
              </button>
              <button type="button" className="button" onClick={close}>
                Cancel
              </button>
            </div>
            <p className="small muted tk-new__wide">
              Creating a token approves no plan, trusts no installation and updates no machine. Infrastructure credentials stay in
              Octopushy.
            </p>
            <label className="checkbox tk-new__wide">
              <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
              <span>I authorize CLI access as my account for this token.</span>
            </label>
          </form>
        ) : null}
        {list.isPending ? (
          <div className="tk">
            <Skeleton width="100%" />
          </div>
        ) : list.data?.length === 0 ? (
          <p className="tk tk--empty muted">No tokens yet.</p>
        ) : (
          <ul className="tk-rows" aria-label="Tokens">
            {list.data?.map((token) => {
              const state = tokenState(token, now);
              const style = tokenStates[state];
              const off = state === "revoked" || state === "expired";
              return (
                <li key={token.id} className={off ? "tk tk--off" : "tk"}>
                  <span className="tk__main">
                    <span className="tk__name" title={token.name}>
                      {token.name}
                    </span>
                    <span className="tk__when">
                      {token.revokedAt ? (
                        <>
                          revoked <RelativeTime value={token.revokedAt} />
                        </>
                      ) : (
                        <>
                          {state === "expired" ? "expired" : "expires"} <RelativeTime value={token.expiresAt} />
                        </>
                      )}
                    </span>
                  </span>
                  <span className="tk__life" data-level={state === "expiring" ? "warning" : "ok"} aria-hidden="true">
                    <span style={{ width: `${Math.round(lifeLeft(token, now) * 100)}%` }} />
                  </span>
                  <StateMark status={style.status} label={style.label} variant={state === "active" ? "quiet" : "plain"} />
                  <span className="tk__action">
                    {token.revokedAt ? null : (
                      <button
                        type="button"
                        className="button button--small sys-danger-text"
                        aria-label={`Revoke ${token.name}`}
                        onClick={() => {
                          setError(null);
                          setRevoke(token);
                        }}
                      >
                        Revoke
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={revoke !== null}
        title={`Revoke ${revoke?.name ?? "this token"}?`}
        confirmLabel="Revoke token"
        danger
        pending={pending}
        error={error}
        onConfirm={() => {
          void remove();
        }}
        onClose={() => {
          setRevoke(null);
          setError(null);
        }}
      >
        <p>
          The CLI that uses it is refused from now on, and this cannot be undone: a new token is needed to log in again. This does
          not cancel work already approved or running.
        </p>
      </ConfirmDialog>
    </div>
  );
}
