import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import type { RunSummary } from "../../api/types";
import { renderAt } from "../../test/utils";
import { RunRows } from "./RunRows";

const at = (day: number) => `2026-10-${String(day).padStart(2, "0")}T08:00:00Z`;

function run(number: number, overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: `run-${number}`, number, operation: "configure", action: "update-tools", resourceId: "guest-1", resourceKind: "guest",
    address: "home/pve01/bb", status: "succeeded", detail: null, reason: "schedule", commit: "e6b1282aa4d1c0ffee",
    createdAt: at(number), startedAt: at(number), finishedAt: `2026-10-${String(number).padStart(2, "0")}T08:02:31Z`,
    currentStep: null, waiting: null, steps: [], canCancel: false, changes: [], ...overrides,
  };
}

const show = (runs: RunSummary[]) => renderAt(<RunRows runs={runs} label="Runs" />, { path: "/", route: "/" });
const links = () => screen.queryAllByRole("link").map((l) => within(l).getByText(/#\d+$/).textContent);

it("folds neighbouring runs that found nothing new into one line that opens in place", async () => {
  const user = userEvent.setup();
  show([
    run(20, { changes: [{ name: "t3", before: "1", after: "2" }] }),
    run(19),
    run(18),
    run(17),
    run(16, { changes: [{ name: "codex", before: "1", after: "2" }] }),
    run(15),
  ]);
  const fold = screen.getByRole("button", { name: /3 runs of Update tools found nothing new/ });
  expect(fold).toHaveAttribute("aria-expanded", "false");
  expect(fold).toHaveTextContent("#17 to #19 · scheduled");
  expect(links()).toEqual(["Update tools #20", "Update tools #16", "Update tools #15"]);
  // A single run that found nothing new stays an ordinary row.
  expect(screen.getByRole("link", { name: /#15/ })).toHaveTextContent("nothing new");

  fold.focus();
  await user.keyboard("{Enter}");
  expect(fold).toHaveAttribute("aria-expanded", "true");
  expect(links()).toEqual(["Update tools #20", "Update tools #19", "Update tools #18", "Update tools #17", "Update tools #16", "Update tools #15"]);
  for (const n of [19, 18, 17]) expect(screen.getByRole("link", { name: new RegExp(`#${n}`) })).toHaveTextContent("nothing new");

  await user.click(fold);
  expect(fold).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: /#18/ })).not.toBeInTheDocument();
});

it("does not fold runs with another title, another reason, or that failed", () => {
  show([
    run(20),
    run(19, { action: "setup" }),
    run(18),
    run(17, { reason: "manual" }),
    run(16),
    run(15, { status: "failed", detail: "Failed." }),
    run(14),
  ]);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.getAllByRole("link")).toHaveLength(7);
});
