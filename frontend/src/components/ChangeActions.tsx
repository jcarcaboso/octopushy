import { Link } from "react-router";
import { useChanges } from "../api/queries";
import { StatusBadge } from "./Badge";
import { Card } from "./Card";
import { RelativeTime } from "./RelativeTime";

/** The newest changes made to a resource from its forms. */
export function RecentChanges({ resourceId }: { resourceId: string }) {
  const { data } = useChanges(resourceId);
  if (!data || data.length === 0) return null;
  return (
    <Card title="Changes" id="changes">
      <ul className="change-list">
        {data.map((change) => (
          <li key={change.id} className="change-list__item">
            <StatusBadge status={change.status} />
            <span className="stack stack--tiny">
              <Link to={`/changes/${change.id}`}>{change.message}</Link>
              <span className="muted small">
                {change.author} · <RelativeTime value={change.createdAt} />
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
