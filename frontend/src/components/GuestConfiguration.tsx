import type { FollowedSecret } from "../api/types";
import { Badge } from "./Badge";

/**
 * A store value the setup takes at its active version. A newer one than the onChange action last
 * started with is owed one run, which starts once nothing else holds the guest.
 */
export function FollowedSecretRow({ secret }: { secret: FollowedSecret }) {
  const version = (value: number | null | undefined) => (value == null ? "not set" : `v${value}`);
  return (
    <li>
      <span className="mono">{secret.key}</span>{" "}
      <span className="muted">
        active {version(secret.activeVersion)}, last attempted with {version(secret.startedVersion)}
      </span>{" "}
      {secret.pending && <Badge tone="neutral">Run pending</Badge>}
    </li>
  );
}
