import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, toApiError } from "../../api/client";
import { keys } from "../../api/queries";
import type { components } from "../../api/schema";
import { Callout } from "../../components/Callout";
import { KeyValue } from "../../components/KeyValue";
import { Spinner } from "../../components/States";
import { restartPoll, restoreFailure } from "../../lib/backup";
import { formatAbsolute } from "../../lib/time";
import { UnsettledRuns } from "./UnsettledRuns";

export type RestoreSummary = components["schemas"]["RestoreSummaryDto"];

export function RestoreForm({ onRestored }: { onRestored: (summary: RestoreSummary) => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || !passphrase || !setupCode.trim()) return;
    setPending(true);
    setFailure(null);
    try {
      const { data, error, response } = await api.POST("/api/setup/restore", {
        params: { header: { "X-Octopushy-Setup-Code": setupCode.trim() } },
        // A multipart form, not JSON. The server reads the passphrase before the file, so it must come first.
        body: { passphrase, file: file as unknown as string },
        bodySerializer: (body) => {
          const form = new FormData();
          form.append("passphrase", body.passphrase);
          form.append("file", body.file as unknown as File);
          return form;
        },
      });
      // Once an account exists the endpoint is gone: setup is done, so sign in.
      if (response.status === 404) {
        await client.refetchQueries({ queryKey: keys.auth });
        navigate("/login", { replace: true });
        return;
      }
      if (!response.ok || !data) throw toApiError(response, error);
      onRestored(data);
    } catch (thrown) {
      setFailure(restoreFailure(thrown));
      setPending(false);
    }
  }

  return (
    <form className="form" onSubmit={(event) => void submit(event)} noValidate>
      <div className="field">
        <label htmlFor="restore-file">Backup file</label>
        <input id="restore-file" type="file" accept=".opyb" onChange={(event) => setFile(event.target.files?.[0] ?? null)} required />
        <div className="field__hint">
          An <span className="mono">.opyb</span> file downloaded from another installation.
        </div>
      </div>
      <div className="field">
        <label htmlFor="restore-passphrase">Passphrase</label>
        <input
          id="restore-passphrase"
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          autoComplete="off"
          required
        />
        <div className="field__hint">The one chosen when the backup was taken.</div>
      </div>
      <div className="field">
        <label htmlFor="restore-code">Setup code</label>
        <input
          id="restore-code"
          className="mono"
          value={setupCode}
          onChange={(event) => setSetupCode(event.target.value)}
          autoComplete="one-time-code"
          spellCheck={false}
          autoCapitalize="characters"
          required
        />
      </div>
      {failure ? <Callout kind="danger" title={failure} alert /> : null}
      <button
        type="submit"
        className="button button--primary button--block"
        disabled={pending || !file || !passphrase || !setupCode.trim()}
      >
        {pending ? "Restoring…" : "Restore the backup"}
      </button>
    </form>
  );
}

type Wait = "waiting" | "timed-out";

/** What was restored, while the server starts again; then the sign-in page. */
export function RestoreDone({ summary }: { summary: RestoreSummary }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [wait, setWait] = useState<Wait>("waiting");

  useEffect(() => {
    // The server stops once it answered, and its container starts it again. Until it has gone away, an answer is still
    // the old process.
    let away = false;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const until = Date.now() + restartPoll.giveUpMs;
    async function ask() {
      try {
        const { data, response } = await api.GET("/api/auth/state");
        if (stopped) return;
        if (response.ok && data && away) {
          client.setQueryData(keys.auth, data);
          navigate("/login", { replace: true });
          return;
        }
        if (!response.ok) away = true;
      } catch {
        away = true;
      }
      if (stopped) return;
      if (Date.now() >= until) setWait("timed-out");
      else timer = setTimeout(() => void ask(), restartPoll.everyMs);
    }
    timer = setTimeout(() => void ask(), restartPoll.everyMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client, navigate]);

  const omitted = summary.omittedKeys;
  return (
    <div className="stack">
      <Callout kind="success" title="The backup was restored" />
      <KeyValue
        items={[
          { term: "Taken", value: formatAbsolute(summary.createdAt) },
          { term: "By", value: summary.createdBy },
          { term: "Release", value: <span className="mono">{summary.appVersion}</span> },
          { term: "Secrets", value: summary.includesSecrets ? "Included" : "Left out" },
        ]}
      />
      {omitted.length > 0 ? (
        <Callout kind="warning" title="Enter these again">
          <p>The backup was taken without secrets. Enter secrets again on the Variables page and the Git credential on the Repository page, enroll the agents again and set the webhook again.</p>
          <ul className="stack stack--tiny">
            {omitted.map((key) => (
              <li key={key} className="mono small">
                {key}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {summary.unsettledRuns.length > 0 ? (
        <Callout kind="info" title="Runs not settled at backup time">
          <p>Their outcome is not in the backup. Check what they changed before approving new plans.</p>
          <UnsettledRuns runs={summary.unsettledRuns} links={false} />
        </Callout>
      ) : null}
      <p>
        Agents come back paused, so nothing runs until you resume one. OpenTofu state is as of the backup. The first sync proposes a
        provision run for each machine Octopushy manages: review its plan against the machine before you approve it.
      </p>
      <p>Everyone signs in again, with the same passwords.</p>
      {wait === "waiting" ? (
        <p className="muted" role="status">
          <Spinner label="Waiting" /> The server is starting again with what was restored.
        </p>
      ) : (
        <Callout kind="warning" title="The server has not come back">
          If it does not run under Compose, start it again yourself. Then <a href="/login">go to sign in</a>.
        </Callout>
      )}
    </div>
  );
}
