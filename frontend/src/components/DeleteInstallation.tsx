import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useDeleteInstallation } from "../api/queries";
import type { InstallationSummary } from "../api/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { paths } from "../lib/paths";

export function DeleteInstallation({ installation }: { installation: InstallationSummary }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="button button--danger button--small" onClick={() => setOpen(true)}>
        <Trash2 size={15} aria-hidden="true" />
        Force delete server
      </button>
      {open ? <DeleteInstallationDialog installation={installation} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** The confirmation that deletes an installation's stored data, from its button or a node's menu. */
export function DeleteInstallationDialog({ installation, onClose }: { installation: InstallationSummary; onClose: () => void }) {
  const [address, setAddress] = useState("");
  const deletion = useDeleteInstallation();
  const navigate = useNavigate();
  return (
    <ConfirmDialog
      open
      title={`Force delete ${installation.name}?`}
      confirmLabel="Delete stored data"
      danger
      pending={deletion.isPending}
      disabled={address !== installation.address}
      error={deletion.error}
      onClose={() => { if (!deletion.isPending) onClose(); }}
      onConfirm={() => deletion.mutate({ id: installation.id, address }, {
        onSuccess: () => { onClose(); navigate(paths.nodes, { replace: true }); },
      })}
    >
      <p>
        Permanently delete this entire installation and all its nodes, VMs, containers, services, runs, logs,
        OpenTofu state, observations, uptime history, and Octopushy-managed keys from Octopushy.
        This cannot be undone.
      </p>
      <p>
        This does not connect to Proxmox or destroy anything on the server. User variables and shared credentials stay.
        Remove the installation's folder from Git and sync it first so it will not be imported again.
      </p>
      <label className="field">
        <span className="field__label">Type {installation.address} to confirm</span>
        <input value={address} onChange={(event) => setAddress(event.target.value)} autoComplete="off" spellCheck={false} />
      </label>
    </ConfirmDialog>
  );
}
