import { QueryClientProvider } from "@tanstack/react-query";
import { Fragment, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams, useSearchParams } from "react-router";
import { setUnauthorizedHandler } from "./api/client";
import { createQueryClient } from "./api/queryClient";
import { forgetSession } from "./api/queries";
import { Layout } from "./components/Layout";
import { ViewPrefsProvider } from "./components/ViewPrefsProvider";
import { paths } from "./lib/paths";
import { RequireAuth } from "./components/RequireAuth";
import { AgentsPage } from "./pages/AgentsPage";
import { GuestPage } from "./pages/GuestPage";
import { ServicePage } from "./pages/ServicePage";
import { ServicesPage } from "./pages/ServicesPage";
import { NodePage } from "./pages/NodePage";
import { DeployRedirect, NodesPage } from "./pages/NodesPage";
import { MachinesPage } from "./pages/MachinesPage";
import { LoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { HomePage } from "./pages/HomePage";
import { RepositoryPage } from "./pages/RepositoryPage";
import { RunPage } from "./pages/RunPage";
import { RunsPage } from "./pages/RunsPage";
import { SetupPage } from "./pages/SetupPage";
import { VaultPage } from "./pages/VaultPage";
import { AppearancePage, BackupPage, SystemLayout, TokensPage } from "./pages/SystemPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { WebhookPage } from "./pages/WebhookPage";
import { EditorPage } from "./pages/EditorPage";
import { ChangeEditorPage } from "./pages/ChangeEditorPage";
import { ChangePage } from "./pages/ChangePage";
import { PageSkeleton } from "./components/States";

// Monaco is large, so the draft workspace and the editor load only when a draft is opened.
const DraftPage = lazy(() => import("./pages/DraftPage").then((m) => ({ default: m.DraftPage })));

/**
 * Sends an old address to its new place, keeping the query and the fragment, so bookmarks and links inside the old pages
 * still land. `to` gets the route's parameters.
 */
function Moved({ to }: { to: (params: Readonly<Partial<Record<string, string>>>) => string }) {
  const params = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={`${to(params)}${search}${hash}`} replace />;
}

/** Settings had Tokens and Backup as its own tabs; each is a System tab now. */
function MovedSettings() {
  const [params] = useSearchParams();
  return <Navigate to={params.get("tab") === "backup" ? paths.backup : paths.tokens} replace />;
}

/**
 * A page for one thing, started afresh when the address moves to another thing in place (a link from one service's page
 * to another's): without the key React keeps the page's state, so a secret revealed or a failed request's message on one
 * would stay on screen for the next.
 */
function PerId({ children }: { children: ReactNode }) {
  const { id } = useParams();
  return <Fragment key={id}>{children}</Fragment>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        {/* Until each page is rebuilt, the old one is mounted at its new address. */}
        <Route index element={<HomePage />} />
        <Route path="services" element={<ServicesPage />} />
        <Route path="services/:id" element={<PerId><ServicePage /></PerId>} />
        <Route path="services/:id/change" element={<ChangeEditorPage />} />
        <Route path="machines" element={<MachinesPage />} />
        <Route path="machines/:id" element={<PerId><GuestPage /></PerId>} />
        <Route path="machines/:id/change" element={<ChangeEditorPage />} />
        <Route path="nodes" element={<NodesPage />} />
        <Route path="nodes/:id" element={<PerId><NodePage /></PerId>} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:id" element={<PerId><RunPage /></PerId>} />
        <Route path="changes/:id" element={<PerId><ChangePage /></PerId>} />
        <Route path="vault" element={<VaultPage />} />
        <Route path="deploy" element={<DeployRedirect />} />
        <Route path="system" element={<SystemLayout />}>
          <Route index element={<RepositoryPage />} />
          <Route path="editor" element={<EditorPage />} />
          <Route
            path="editor/:id"
            element={
              <Suspense fallback={<PageSkeleton rows={3} />}>
                <DraftPage />
              </Suspense>
            }
          />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="events" element={<NotificationsPage />} />
          <Route path="events/webhook" element={<WebhookPage />} />
          <Route path="tokens" element={<TokensPage />} />
          <Route path="backup" element={<BackupPage />} />
          <Route path="appearance" element={<AppearancePage />} />
        </Route>

        {/* Old addresses. */}
        <Route path="inventory" element={<Moved to={() => paths.machines} />} />
        <Route path="guests/:id" element={<Moved to={(p) => paths.machine(p.id!)} />} />
        <Route path="guests/:id/change" element={<Moved to={(p) => paths.machineChange(p.id!)} />} />
        <Route path="installations/:id" element={<Moved to={(p) => paths.node(p.id!)} />} />
        <Route path="variables" element={<Moved to={() => paths.vault} />} />
        <Route path="repository" element={<Moved to={() => paths.repository} />} />
        <Route path="editor" element={<Moved to={() => paths.editor} />} />
        <Route path="editor/:id" element={<Moved to={(p) => paths.draft(p.id!)} />} />
        <Route path="agents" element={<Moved to={() => paths.agents} />} />
        <Route path="notifications" element={<Moved to={() => paths.events} />} />
        <Route path="notifications/webhook" element={<Moved to={() => paths.webhook} />} />
        <Route path="settings" element={<MovedSettings />} />
        <Route path="operator-access" element={<Moved to={() => paths.tokens} />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export function App() {
  const [client] = useState(createQueryClient);

  useEffect(() => {
    // A 401 from any call means the session ended: forget the data and sign in again.
    setUnauthorizedHandler(() => {
      void client.cancelQueries();
      forgetSession(client);
    });
    return () => setUnauthorizedHandler(null);
  }, [client]);

  return (
    <QueryClientProvider client={client}>
      <ViewPrefsProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </ViewPrefsProvider>
    </QueryClientProvider>
  );
}
