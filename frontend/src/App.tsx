import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { setUnauthorizedHandler } from "./api/client";
import { createQueryClient } from "./api/queryClient";
import { keys, signedOut } from "./api/queries";
import { Layout } from "./components/Layout";
import { RequireAuth } from "./components/RequireAuth";
import { AgentsPage } from "./pages/AgentsPage";
import { GuestPage } from "./pages/GuestPage";
import { ServicePage } from "./pages/ServicePage";
import { ServicesPage } from "./pages/ServicesPage";
import { InstallationPage } from "./pages/InstallationPage";
import { InventoryPage } from "./pages/InventoryPage";
import { LoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { OverviewPage } from "./pages/OverviewPage";
import { RepositoryPage } from "./pages/RepositoryPage";
import { RunPage } from "./pages/RunPage";
import { RunsPage } from "./pages/RunsPage";
import { SetupPage } from "./pages/SetupPage";
import { VariablesPage } from "./pages/VariablesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { WebhookPage } from "./pages/WebhookPage";
import { EditorPage } from "./pages/EditorPage";
import { ChangeEditorPage } from "./pages/ChangeEditorPage";
import { ChangePage } from "./pages/ChangePage";
import { DeployPage } from "./pages/DeployPage";
import { PageSkeleton } from "./components/States";

// Monaco is large, so the draft workspace and the editor load only when a draft is opened.
const DraftPage = lazy(() => import("./pages/DraftPage").then((m) => ({ default: m.DraftPage })));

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
        <Route index element={<OverviewPage />} />
        <Route path="inventory" element={<InventoryPage />} />
        <Route path="guests/:id" element={<GuestPage />} />
        <Route path="guests/:id/change" element={<ChangeEditorPage />} />
        <Route path="services" element={<ServicesPage />} />
        <Route path="services/:id" element={<ServicePage />} />
        <Route path="services/:id/change" element={<ChangeEditorPage />} />
        <Route path="changes/:id" element={<ChangePage />} />
        <Route path="deploy" element={<DeployPage />} />
        <Route path="installations/:id" element={<InstallationPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:id" element={<RunPage />} />
        <Route path="agents" element={<AgentsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        {/* The page tokens lived on before Settings; old bookmarks and links still land. */}
        <Route path="operator-access" element={<Navigate to="/settings" replace />} />
        <Route path="variables" element={<VariablesPage />} />
        <Route path="repository" element={<RepositoryPage />} />
        <Route path="editor" element={<EditorPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="notifications/webhook" element={<WebhookPage />} />
        <Route
          path="editor/:id"
          element={
            <Suspense fallback={<PageSkeleton rows={3} />}>
              <DraftPage />
            </Suspense>
          }
        />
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
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.auth[0] });
      client.setQueryData(keys.auth, signedOut);
    });
    return () => setUnauthorizedHandler(null);
  }, [client]);

  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
