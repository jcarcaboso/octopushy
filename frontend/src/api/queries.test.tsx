import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clientHolds, mockApi, problem, renderAt } from "../test/utils";
import { forgetSession, keys, useLogout, useRevealVariables, useRevealVariableVersion, useSetVariable, useVariables } from "./queries";

afterEach(() => vi.unstubAllGlobals());

function Variables() {
  useVariables();
  return null;
}

it("polls the variable store, so a key nobody set reaches Down now without the window regaining focus", async () => {
  mockApi({ "GET /api/variables": () => ({ entries: [], missing: [], system: [] }) });
  const { client } = renderAt(<Variables />, { path: "/", route: "/" });
  await waitFor(() => expect(client.getQueryData(keys.variables)).toBeDefined());
  expect(client.getQueryCache().find({ queryKey: keys.variables })?.observers[0]?.options.refetchInterval).toBe(30_000);
});

describe("revealed values", () => {
  function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return { client, wrapper };
  }

  it("reach the caller of a reveal and stay out of the mutation cache while the hook is mounted", async () => {
    mockApi({
      "POST /api/variables/reveal": () => ({ values: [{ key: "apps/app/db_password", value: "s3cret-db" }] }),
      "POST /api/variables/versions/reveal": () => ({ key: "apps/app/db_password", version: 1, value: "old-s3cret" }),
    });
    const { client, wrapper } = setup();
    const { result } = renderHook(() => ({ keys: useRevealVariables(), version: useRevealVariableVersion() }), { wrapper });
    await act(async () => {
      expect((await result.current.keys.mutateAsync(["apps/app/db_password"])).values[0].value).toBe("s3cret-db");
      expect((await result.current.version.mutateAsync({ key: "apps/app/db_password", version: 1 })).value).toBe("old-s3cret");
    });
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(clientHolds(client)).not.toContain("s3cret");
  });

  it("say when a reveal is under way and when it failed, and reset forgets the error", async () => {
    let answer: (r: Response) => void = () => {};
    mockApi({ "POST /api/variables/reveal": () => new Promise<Response>((resolve) => (answer = resolve)) });
    const { wrapper } = setup();
    const { result } = renderHook(() => useRevealVariables(), { wrapper });
    let request: Promise<unknown> = Promise.resolve();
    act(() => {
      request = result.current.mutateAsync(["a"]).catch(() => undefined);
    });
    await waitFor(() => expect(result.current.isPending).toBe(true));
    await act(async () => {
      answer(problem(403, "Not allowed"));
      await request;
    });
    expect(result.current.isPending).toBe(false);
    expect(result.current.error).toBeInstanceOf(Error);
    act(() => result.current.reset());
    expect(result.current.error).toBeNull();
  });

  it("are dropped with every other mutation when the session ends", async () => {
    mockApi({ "PUT /api/variables": () => ({ key: "apps/app/db_password", version: 3 }), "POST /api/auth/logout": () => undefined });
    const { client, wrapper } = setup();
    const { result } = renderHook(() => ({ set: useSetVariable(), logout: useLogout() }), { wrapper });
    await act(async () => {
      await result.current.set.mutateAsync({ key: "apps/app/db_password", visibility: "secret", value: "typed-s3cret", description: null });
    });
    expect(clientHolds(client)).toContain("typed-s3cret");
    await act(async () => {
      await result.current.logout.mutateAsync();
    });
    expect(clientHolds(client)).not.toContain("typed-s3cret");
    expect(client.getQueryData(keys.auth)).toMatchObject({ authenticated: false });
  });

  it("are dropped by forgetSession, which a 401 calls too", () => {
    const { client } = setup();
    client.getMutationCache().build(client, { mutationFn: async () => "x" }, { status: "success", data: "s3cret-from-a-401", variables: undefined, context: undefined, error: null, failureCount: 0, failureReason: null, isPaused: false, submittedAt: 0 });
    client.setQueryData(keys.variables, { entries: [] });
    forgetSession(client);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(client.getQueryData(keys.variables)).toBeUndefined();
  });
});
