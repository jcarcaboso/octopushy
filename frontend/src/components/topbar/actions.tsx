import { useNavigate } from "react-router";
import { useConfigureGuest, useDeployService } from "../../api/queries";
import type { GuestSummary } from "../../api/types";
import { plural } from "../../lib/format";
import { paths } from "../../lib/paths";
import { ConfirmDialog } from "../ConfirmDialog";
import { ServiceIcon } from "../ServiceIcon";

/** Deploy a service from the command bar or the Down queue: the run it starts opens, as the service page's Deploy does. */
export function DeployDialog({ serviceId, name, onClose }: { serviceId: string; name: string; onClose: () => void }) {
  const deploy = useDeployService(serviceId);
  const navigate = useNavigate();
  return (
    <ConfirmDialog
      open
      title={`Deploy ${name}?`}
      confirmLabel="Deploy"
      pending={deploy.isPending}
      error={deploy.error}
      onClose={onClose}
      onConfirm={() =>
        deploy.mutate(undefined, {
          onSuccess: (started) => {
            onClose();
            navigate(paths.run(started.runId));
          },
        })
      }
    >
      <p>A run of {name}'s workflow starts from the current revision. It plans first, then applies as its approval policy says.</p>
    </ConfirmDialog>
  );
}

/** One of a machine's workflow actions, as the machine page's Configuration starts it; the run it starts opens. */
export function MachineActionDialog({ guest, action, description, destructive, onClose }: {
  guest: GuestSummary;
  action: string;
  description: string | null;
  /** The workflow declares the action destructive: it then waits for approval unless destructive is automatic. */
  destructive: boolean;
  onClose: () => void;
}) {
  const configure = useConfigureGuest(guest.id);
  const navigate = useNavigate();
  const running = guest.services.filter((s) => s.status !== "retired" && s.status !== "detached");
  return (
    <ConfirmDialog
      open
      title={`Run ${action} on ${guest.name}?`}
      confirmLabel={`Run ${action}`}
      pending={configure.isPending}
      error={configure.error}
      onClose={onClose}
      onConfirm={() =>
        configure.mutate(action, {
          onSuccess: (started) => {
            onClose();
            navigate(paths.run(started.runId));
          },
        })
      }
    >
      {description ? <p>{description}</p> : null}
      <p>
        A run of the {action} action of {guest.name}'s workflow starts now. It runs its playbook on the machine as its approval policy
        says.
      </p>
      {destructive ? <p className="blast__warn">The workflow marks {action} destructive: it waits for approval unless the destructive policy is automatic.</p> : null}
      {running.length > 0 ? (
        // The workflow does not say whether an action stops anything, so the dialog names what runs there and says "may".
        <div className="blast">
          <p className="blast__say">
            {plural(running.length, "service")} on {guest.name} may be interrupted while it runs
          </p>
          <ul className="blast__list" aria-label={`Services on ${guest.name}`}>
            {running.map((s) => (
              <li key={s.id} className="blast__chip">
                <ServiceIcon service={s} size="s" />
                {s.name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
