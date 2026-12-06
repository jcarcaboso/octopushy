import { waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { mockApi, renderAt } from "../test/utils";
import { keys, useVariables } from "./queries";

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
