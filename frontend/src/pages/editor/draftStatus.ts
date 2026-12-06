/** A draft's status as its state mark: the status from components/status.ts and the word for it. */
const statuses: Record<string, { status: string; label: string }> = {
  open: { status: "pending", label: "Open" },
  conflicted: { status: "moved", label: "Conflicted" },
  stale: { status: "retired", label: "Stale" },
  published: { status: "applied", label: "Published" },
};

export function draftStatus(status: string) {
  return statuses[status] ?? { status, label: status };
}
