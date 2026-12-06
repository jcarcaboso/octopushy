import { createContext, useContext } from "react";
import type { Repository } from "../../api/types";
import type { SyncView } from "../../pages/repository/useRepositorySync";

/** The one sync of the lab repository the whole shell shares: the top bar, the Down queue and the command bar start it. */
export interface SyncApi {
  repository: Repository | undefined;
  /** The server's progress, as the Repository page shows it (pages/repository/useRepositorySync). */
  progress: SyncView;
  /** Starts a sync, unless one runs or there is no repository. */
  start: () => void;
  /** Whether a sync can be started now. */
  canStart: boolean;
  /** Asking for the sync failed. */
  error: unknown;
  /** A sync started here has ended: the commit it began from, so a new one can be told apart. Cleared by `seen`. */
  ended: { baseCommit: string | null } | null;
  seen: () => void;
}

export const SyncContext = createContext<SyncApi | null>(null);

export function useSync(): SyncApi {
  const api = useContext(SyncContext);
  if (!api) throw new Error("useSync needs the SyncProvider of the shell above it.");
  return api;
}
