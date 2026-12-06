import { useCallback, useState } from "react";
import { useRevealVariables } from "../api/queries";
import type { MissingVariable, Variable, Variables } from "../api/types";
import { humanize } from "./format";

/**
 * Credentials of a thing: the secrets of the variable store that a service's or a machine's definition references.
 *
 * Built only from what GET /api/variables gives: each entry's `usedBy` names the definitions at the branch head that
 * reference it (by resource address) and the runs in progress that hold it; `missing` lists keys referenced and not set.
 * Keys under `system/` belong to the server and never appear here.
 */
export interface Credential {
  /** The store key, such as `home/pve01/web/app/web_password`. */
  key: string;
  /** The key's last segment in words: "Web password". */
  label: string;
  /** The entry, or null for a key that is referenced and not set. */
  entry: Variable | null;
  /** Referenced by a definition and not in the store. */
  missing: boolean;
  /** A secret is concealed until revealed; a plain value is in the entry. */
  secret: boolean;
  /** The version in use is revoked: nothing to copy until a new one is set. */
  revoked: boolean;
  /** What references it: resource addresses, and `run #N` for a run in progress. */
  usedBy: readonly string[];
  /** A host key, which runs take only from a plain entry. */
  mustBePlain: boolean;
}

/** Keys the server keeps for itself; never shown, revealed or offered on an operator page. */
export const isSystemKey = (key: string) => key.startsWith("system/");

/** "home/pve01/web/app/web_password" → "Web password". */
export function credentialLabel(key: string): string {
  return humanize(key.slice(key.lastIndexOf("/") + 1))
    .split(" ")
    .map((word) => (acronyms.has(word.toUpperCase()) ? word.toUpperCase() : word))
    .join(" ");
}

/** Words a label keeps in capitals: "API token", "SSH key", not "Api token". */
const acronyms = new Set(["API", "SSH", "AI", "S3", "DB", "OIDC", "URL", "TLS", "DNS", "ID", "CA", "SMTP"]);

function fromEntry(entry: Variable): Credential {
  return {
    key: entry.key, label: credentialLabel(entry.key), entry, missing: false, secret: entry.visibility === "secret",
    revoked: entry.revoked, usedBy: entry.usedBy, mustBePlain: entry.mustBePlain,
  };
}

function fromMissing(missing: MissingVariable): Credential {
  return {
    key: missing.key, label: credentialLabel(missing.key), entry: null, missing: true, secret: !missing.mustBePlain, revoked: false,
    usedBy: missing.usedBy, mustBePlain: missing.mustBePlain,
  };
}

export interface CredentialOptions {
  /** Also plain values (an e-mail address, a zone name). Off: a credential is a secret, or a key not set. */
  plain?: boolean;
}

/** Every credential in the store, `system/` keys left out: the entries, then the keys referenced and not set. */
export function allCredentials(variables: Variables | undefined, { plain = false }: CredentialOptions = {}): Credential[] {
  if (!variables) return [];
  const set = variables.entries.filter((e) => !isSystemKey(e.key) && (plain || e.visibility === "secret")).map(fromEntry);
  const missing = variables.missing.filter((m) => !isSystemKey(m.key) && (plain || !m.mustBePlain)).map(fromMissing);
  return [...set, ...missing];
}

/** Set ones first by label, then the ones not set. */
export const byLabel = (a: Credential, b: Credential) =>
  Number(a.missing) - Number(b.missing) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key);

/**
 * The credentials a thing uses, by its resource address (a service's or a machine's `address`): what its definition at
 * the branch head references.
 */
export function credentialsOf(variables: Variables | undefined, address: string, options: CredentialOptions = {}): Credential[] {
  return allCredentials(variables, options).filter((c) => c.usedBy.includes(address)).sort(byLabel);
}

/** Credentials by the address of each thing that uses them; a key used by two things is under both. Runs are left out. */
export function credentialsByUser(variables: Variables | undefined, options: CredentialOptions = {}): Map<string, Credential[]> {
  const out = new Map<string, Credential[]>();
  for (const c of allCredentials(variables, options)) {
    for (const user of c.usedBy) {
      if (user.startsWith("run #")) continue;
      out.set(user, [...(out.get(user) ?? []), c]);
    }
  }
  for (const list of out.values()) list.sort(byLabel);
  return out;
}

/** What a copy control can copy at once: set and not revoked. */
export const copyable = (c: Credential) => !c.missing && !c.revoked && c.entry !== null;

/** A revealed value with the version it belongs to, so a value replaced since is concealed again. */
type Revealed = Record<string, { version: number; value: string | null }>;

export interface Reveal {
  /** The value: a plain one at once, a secret once revealed. null when there is none that may be used, undefined while concealed. */
  valueOf: (c: Credential) => string | null | undefined;
  /** Reveals through the logged endpoint and resolves with the value; undefined when that failed. */
  reveal: (c: Credential) => Promise<string | null | undefined>;
  hide: (c: Credential) => void;
  revealing: (c: Credential) => boolean;
  /** The last reveal failed. */
  failed: boolean;
}

/**
 * Show and Copy for credentials, by the Variables page's rules: a secret is revealed through POST /api/variables/reveal
 * (which the server logs), the value is held in this component's state only, keyed by the version it belongs to, and
 * never in the query cache; `system/` keys are refused.
 */
export function useReveal(): Reveal {
  const mutation = useRevealVariables();
  const [revealed, setRevealed] = useState<Revealed>({});
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);

  const valueOf = useCallback((c: Credential) => {
    if (!c.entry || isSystemKey(c.key)) return undefined;
    if (!c.secret) return c.entry.value;
    const held = revealed[c.key];
    return held && held.version === c.entry.version ? held.value : undefined;
  }, [revealed]);

  const { mutateAsync } = mutation;
  const reveal = useCallback(async (c: Credential) => {
    const held = valueOf(c);
    if (held !== undefined || !c.entry || isSystemKey(c.key)) return held;
    const version = c.entry.version;
    setPending((current) => new Set([...current, c.key]));
    try {
      const body = await mutateAsync([c.key]);
      const value = body.values.find((v) => v.key === c.key)?.value ?? null;
      setFailed(false);
      setRevealed((current) => ({ ...current, [c.key]: { version, value } }));
      return value;
    } catch {
      setFailed(true);
      return undefined;
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(c.key);
        return next;
      });
    }
  }, [valueOf, mutateAsync]);

  const hide = useCallback((c: Credential) => {
    setRevealed((current) => {
      const next = { ...current };
      delete next[c.key];
      return next;
    });
  }, []);

  const revealing = useCallback((c: Credential) => pending.has(c.key), [pending]);
  return { valueOf, reveal, hide, revealing, failed };
}
