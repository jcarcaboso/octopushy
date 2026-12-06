export type RunDecisionKind = "approve" | "reject" | "cancel" | "stop";

/** What each decision on a run says, on the Runs page, the run page and in the top bar. */
export const decisionCopy = {
  approve: { verb: "Approve", confirm: "Approve", body: "Approving applies what this run planned or previewed, exactly as recorded." },
  reject: { verb: "Reject", confirm: "Reject the run", body: "The run is cancelled and nothing is applied." },
  cancel: {
    verb: "Cancel",
    confirm: "Cancel the run",
    body: "Steps that have not started are skipped. A change that is being applied is never interrupted.",
  },
  stop: {
    verb: "Force stop",
    confirm: "Force stop the run",
    body:
      "Ask the agent to stop the running tool, without waiting for it. The run becomes uncertain: check the guest and saved " +
      "state before closing the run or planning again. This does not roll back changes or stop work already sent to Proxmox.",
  },
} as const;

/** The second paragraph of Force stop, for agents that cannot stop a tool. */
export const forceStopCaveat =
  "Older agents keep the tool running. An offline agent cannot receive the stop request. In either case, stop the tool on the agent yourself if needed.";
