import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Variable, Variables } from "../api/types";
import { mockApi } from "../test/utils";
import { allCredentials, copyable, credentialLabel, credentialsByUser, credentialsOf, isSystemKey, useReveal } from "./credentials";

const variable = (key: string, usedBy: string[], extra: Partial<Variable> = {}): Variable => ({
  key, visibility: "secret", description: null, version: 1, updatedAt: "2026-11-01T00:00:00Z", value: null, usedBy, latestVersion: 1,
  revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false, ...extra,
});

const app = "home/pve01/web/app";
const variables: Variables = {
  entries: [
    variable("home/pve01/web/app/web_password", [app]),
    variable("dns/technitium/api-token", [app, "home/pve01/dns/technitium", "run #12"]),
    variable("dns/zone", [app], { visibility: "plain", value: "home.example.org" }),
    variable("home/pve01/web/app/old_token", [app], { revoked: true }),
    variable("unused/key", []),
  ],
  missing: [
    { key: "home/pve01/web/app/s3_secret", usedBy: [app], mustBePlain: false },
    { key: "proxmox/pve01/ssh-host-key", usedBy: ["home/pve01"], mustBePlain: true },
    { key: "system/agent-ca/private-key", usedBy: [app], mustBePlain: false },
  ],
  system: [{ key: "system/agent-ca/certificate", visibility: "plain", updatedAt: "2026-11-01T00:00:00Z" }],
};

describe("credentials", () => {
  it("names a key by its last segment", () => {
    expect(credentialLabel("home/pve01/web/app/web_password")).toBe("Web password");
    expect(credentialLabel("dns/technitium/api-token")).toBe("API token");
    expect(credentialLabel("motd")).toBe("Motd");
    // Known acronyms stay in capitals, wherever they sit; a word that only starts like one does not.
    expect(credentialLabel("proxmox/pve01/ssh_key")).toBe("SSH key");
    expect(credentialLabel("ai-server-token")).toBe("AI server token");
    expect(credentialLabel("smtp-db-url")).toBe("SMTP DB URL");
    expect(credentialLabel("aim-token")).toBe("Aim token");
  });

  it("lists what a service's definition references: secrets set, then keys not set, never system keys", () => {
    const list = credentialsOf(variables, app);
    expect(list.map((c) => [c.label, c.missing])).toEqual([
      ["API token", false],
      ["Old token", false],
      ["Web password", false],
      ["S3 secret", true],
    ]);
    expect(list.some((c) => isSystemKey(c.key))).toBe(false);
    // A plain value is not a credential unless asked for.
    expect(credentialsOf(variables, app, { plain: true }).map((c) => c.label)).toContain("Zone");
  });

  it("knows what can be copied at once", () => {
    const list = credentialsOf(variables, app);
    expect(list.filter(copyable).map((c) => c.label)).toEqual(["API token", "Web password"]);
  });

  it("groups by user for the Vault, a shared key under each, runs left out", () => {
    const byUser = credentialsByUser(variables);
    expect(byUser.get("home/pve01/dns/technitium")!.map((c) => c.label)).toEqual(["API token"]);
    expect(byUser.get(app)!.length).toBe(4);
    expect([...byUser.keys()].some((k) => k.startsWith("run #"))).toBe(false);
    // A host key is plain; it is a credential only with plain values.
    expect(byUser.has("home/pve01")).toBe(false);
    expect(credentialsByUser(variables, { plain: true }).get("home/pve01")!.map((c) => c.label)).toEqual(["SSH host key"]);
  });

  it("has nothing without data", () => {
    expect(allCredentials(undefined)).toEqual([]);
    expect(credentialsOf(undefined, app)).toEqual([]);
  });
});

describe("useReveal", () => {
  afterEach(() => vi.unstubAllGlobals());

  function wrapper({ children }: { children: ReactNode }) {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }

  it("reveals a secret once, through the logged endpoint, and holds it for its version only", async () => {
    const { requests } = mockApi({ "POST /api/variables/reveal": () => ({ values: [{ key: "home/pve01/web/app/web_password", value: "hunter2" }] }) });
    const [password] = credentialsOf(variables, app).filter((c) => c.label === "Web password");
    const { result } = renderHook(() => useReveal(), { wrapper });
    expect(result.current.valueOf(password)).toBeUndefined();
    let value: string | null | undefined;
    await act(async () => {
      value = await result.current.reveal(password);
    });
    expect(value).toBe("hunter2");
    expect(result.current.valueOf(password)).toBe("hunter2");
    expect(requests.find((r) => r.method === "POST")!.body).toEqual({ keys: ["home/pve01/web/app/web_password"] });

    // Revealing again asks nothing more.
    await act(async () => {
      await result.current.reveal(password);
    });
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);

    // A new version is concealed again.
    expect(result.current.valueOf({ ...password, entry: { ...password.entry!, version: 2 } })).toBeUndefined();
    act(() => result.current.hide(password));
    expect(result.current.valueOf(password)).toBeUndefined();
  });

  it("gives a plain value without a request and refuses a system key", async () => {
    const { requests } = mockApi({});
    const zone = credentialsOf(variables, app, { plain: true }).find((c) => c.label === "Zone")!;
    const { result } = renderHook(() => useReveal(), { wrapper });
    expect(result.current.valueOf(zone)).toBe("home.example.org");
    const system = { ...zone, key: "system/agent-ca/private-key", secret: true };
    await act(async () => {
      expect(await result.current.reveal(system)).toBeUndefined();
    });
    expect(requests).toHaveLength(0);
  });

  it("says when a reveal failed", async () => {
    mockApi({});
    const [token] = credentialsOf(variables, app);
    const { result } = renderHook(() => useReveal(), { wrapper });
    await act(async () => {
      expect(await result.current.reveal(token)).toBeUndefined();
    });
    await waitFor(() => expect(result.current.failed).toBe(true));
  });
});
