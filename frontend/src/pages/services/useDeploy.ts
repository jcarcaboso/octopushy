import { useNavigate } from "react-router";
import { useDeployService } from "../../api/queries";
import { paths } from "../../lib/paths";

/** Starts a deploy and goes to its run; the server's refusal stays readable in `error`. */
export function useDeploy(id: string) {
  const mutation = useDeployService(id);
  const navigate = useNavigate();
  return {
    deploy: () => mutation.mutate(undefined, { onSuccess: (started) => navigate(paths.run(started.runId)) }),
    pending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}
