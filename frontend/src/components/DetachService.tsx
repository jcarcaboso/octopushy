import { Unlink } from "lucide-react";
import { useState } from "react";
import { useDetachService } from "../api/queries";
import { ConfirmDialog } from "./ConfirmDialog";

/** Detaches a service whose folder was deleted, forgetting it in Octopushy while leaving what it deployed on the guest. */
export function DetachService({ id, address, small = false }: { id: string; address: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const detach = useDetachService();
  return (
    <>
      <button type="button" className={small ? "button button--small" : "button"} onClick={() => {
        setTyped("");
        detach.reset();
        setOpen(true);
      }}>
        <Unlink size={small ? 13 : 15} aria-hidden="true" />
        Detach instead
      </button>
      <ConfirmDialog
        open={open}
        title={`Detach ${address}?`}
        confirmLabel="Detach, keep on guest"
        pending={detach.isPending}
        disabled={typed !== address}
        error={detach.error}
        onClose={() => { if (!detach.isPending) setOpen(false); }}
        onConfirm={() => detach.mutate({ id, address }, { onSuccess: () => setOpen(false) })}
      >
        <p>
          Octopushy forgets this service in place of removing it: any proposed removal is cancelled, and its OpenTofu
          state is deleted. Nothing runs on the guest, so what it deployed stays there. Its runs stay on record.
        </p>
        <label className="field">
          <span className="field__label">Type {address} to confirm</span>
          <input value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" spellCheck={false} />
        </label>
      </ConfirmDialog>
    </>
  );
}
