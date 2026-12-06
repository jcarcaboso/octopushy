// Test-only: never hot-reloaded, so it may hold a component beside the helper.
/* eslint-disable react-refresh/only-export-components */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { AppRoutes } from "../App";
import { ViewPrefsProvider } from "../components/ViewPrefsProvider";

/** Where the router is, for tests of redirects. */
function Location() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="location">{`${pathname}${search}${hash}`}</output>;
}

/** The whole app's routes at `route`, inside the shell. `location()` says where the router ended up. */
export function renderApp(route: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={client}>
      <ViewPrefsProvider>
        <MemoryRouter initialEntries={[route]}>
          <AppRoutes />
          <Location />
        </MemoryRouter>
      </ViewPrefsProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, client, location: () => screen.getByTestId("location").textContent };
}
