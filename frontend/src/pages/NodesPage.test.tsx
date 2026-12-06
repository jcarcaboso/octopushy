import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installation, machine, nodesApi, pve01 } from "../test/nodes";
import { renderAt } from "../test/utils";
import { NodesPage } from "./NodesPage";

afterEach(() => vi.unstubAllGlobals());

function Where() {
  const { search } = useLocation();
  return <output data-testid="search">{search}</output>;
}

function renderNodes(route = "/nodes") {
  return renderAt(
    <>
      <NodesPage />
      <Where />
    </>,
    { path: "/nodes", route },
  );
}

const rowOf = async (name: string) => (await screen.findByRole("link", { name })).closest("[role='row']") as HTMLElement;
const rowNames = () =>
  screen.getAllByRole("row").slice(1).map((r) => r.querySelector("[data-row-link]")?.textContent);

describe("Nodes", () => {
  it("shows each node's use now and what its machines were given, with over-commit in words", async () => {
    nodesApi();
    renderNodes();

    const pve01 = await rowOf("pve01");
    expect(pve01).toHaveTextContent("CPU now23%");
    expect(pve01).toHaveTextContent("Memory now41 of 128 GiB");
    // bb 2, media 4, pbs 2 and the unmanaged Legacy App 2; the template is left out.
    expect(pve01).toHaveTextContent("Cores allocated10 of 16");
    expect(pve01).toHaveTextContent("Memory allocated24 of 128 GiB");
    expect(pve01).toHaveTextContent("Uptime38 d");

    const small = await rowOf("small");
    expect(small).toHaveTextContent("6 of 4");
    expect(within(small).getByText("2 over")).toBeInTheDocument();
  });

  it("names the machines that are not fine, each with its state in a word, each opening its panel", async () => {
    nodesApi();
    renderNodes();

    const pve01 = await rowOf("pve01");
    const bb = within(pve01).getByRole("link", { name: /^bb/ });
    expect(bb).toHaveAttribute("href", "/machines?peek=guest-bb");
    expect(bb).toHaveTextContent("Waiting for you");
    expect(within(pve01).getByRole("link", { name: /^media/ })).toHaveTextContent("Failed");
    expect(within(pve01).queryByRole("link", { name: /^pbs/ })).toBeNull();
  });

  it("names three machines that are not fine at most, and counts the rest in a link to the node's panel", async () => {
    const user = userEvent.setup();
    const busy = installation("busy", {
      guests: ["a", "b", "c", "d", "e"].map((name) => machine(name, "busy", 1, 1, { status: "failed" })),
    });
    nodesApi([busy]);
    renderNodes();
    const row = await rowOf("busy");
    expect(within(row).getAllByRole("link", { name: /^[a-e]Failed$/ })).toHaveLength(3);
    const more = within(row).getByRole("link", { name: "2 more on busy" });
    expect(more).toHaveTextContent("2 more");
    await user.click(more);
    expect(await screen.findByRole("region", { name: "busy" })).toBeInTheDocument();
    expect(screen.getByTestId("search")).toHaveTextContent("peek=inst-busy");
  });

  it("says an offline node is offline, since when it was last seen, and offers Wake", async () => {
    const user = userEvent.setup();
    nodesApi();
    renderNodes();

    const korriban = await rowOf("korriban");
    expect(korriban).toHaveTextContent("Offline");
    expect(korriban).toHaveTextContent(/Last seen/);
    // The worst first: the offline node leads the list.
    expect(rowNames()[0]).toBe("korriban");
    await user.click(within(korriban).getByRole("button", { name: "Wake korriban" }));
    expect(await screen.findByRole("dialog", { name: "Wake korriban?" })).toHaveTextContent("a8:a1:59:3c:0e:72");
  });

  it("says on its row that a node waits for trust", async () => {
    nodesApi([pve01(), installation("fresh", { trust: { endpoints: ["https://fresh.lan:8006/"], untrusted: ["https://fresh.lan:8006/"], trustedAt: null,
      trustedBy: null, managementChanged: false } })]);
    renderNodes();
    const fresh = await rowOf("fresh");
    expect(fresh).toHaveTextContent("Needs trust");
    expect(rowNames()[0]).toBe("fresh");
  });

  it("answers the size check on every row in one phrase, best fit first, from the address", async () => {
    nodesApi();
    renderNodes("/nodes?fit=4,8");

    const pve01 = await rowOf("pve01");
    expect(within(pve01).getByText("Best fit")).toBeInTheDocument();
    expect(within(await rowOf("small")).getByText("6 GiB short")).toBeInTheDocument();
    expect(within(await rowOf("korriban")).getAllByText("Offline").length).toBeGreaterThan(0);
    expect(rowNames()).toEqual(["pve01", "small", "korriban"]);
    expect(screen.getByLabelText("Room for")).toHaveValue("4");
    expect(screen.getByLabelText("Memory in GiB")).toHaveValue("8");
  });

  it("says cores over a node's total as a warning, never as a refusal", async () => {
    nodesApi();
    renderNodes("/nodes?fit=2,1");
    const small = await rowOf("small");
    expect(within(small).getByText("Fits, 4 cores over")).toBeInTheDocument();
    expect(within(await rowOf("pve01")).getByText("Best fit")).toBeInTheDocument();
  });

  it("keeps the size typed in, in the address", async () => {
    const user = userEvent.setup();
    nodesApi();
    renderNodes();
    await rowOf("pve01");
    await user.type(screen.getByLabelText("Room for"), "4");
    expect(screen.getByTestId("search")).toHaveTextContent("");
    await user.type(screen.getByLabelText("Memory in GiB"), "8");
    await waitFor(() => expect(screen.getByTestId("search")).toHaveTextContent("fit=4%2C8"));
    expect(within(await rowOf("pve01")).getByText("Best fit")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear the size" }));
    await waitFor(() => expect(screen.getByTestId("search")).toHaveTextContent(/^$/));
  });

  it("opens a healthy node's panel: its meters, its machines, New machine here", async () => {
    const user = userEvent.setup();
    nodesApi();
    renderNodes();
    await user.click(await screen.findByRole("link", { name: "pve01" }));

    const panel = await screen.findByRole("region", { name: "pve01" });
    expect(within(panel).getByLabelText("CPU and memory")).toHaveTextContent("CPU now23%16 cores");
    expect(within(panel).getByLabelText("CPU and memory")).toHaveTextContent("Cores allocated10 of 166 free");
    const machines = within(panel).getByRole("list", { name: "Machines on pve01" });
    expect(within(machines).getByRole("link", { name: "bb" })).toHaveAttribute("href", "/machines?peek=guest-bb");
    expect(within(machines).getByRole("link", { name: /#49/ })).toHaveAttribute("href", "/runs/run-49");
    expect(within(panel).getByRole("button", { name: "New machine here" })).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Open in Proxmox" })).toHaveAttribute("href", "https://pve01.lan:8006/");
    // One named tab per node: opening Proxmox again brings that tab back instead of opening another.
    expect(within(panel).getByRole("link", { name: "Open in Proxmox" })).toHaveAttribute("target", "proxmox-home-pve01-pve01");
    // noopener, which noreferrer implies, would open a new tab each time.
    expect(within(panel).getByRole("link", { name: "Open in Proxmox" })).not.toHaveAttribute("rel");
    expect(screen.getByTestId("search")).toHaveTextContent("peek=inst-pve01");
  });

  it("opens an offline node's panel with why first and Wake in it", async () => {
    const user = userEvent.setup();
    nodesApi();
    renderNodes("/nodes?peek=inst-korriban");
    const panel = await screen.findByRole("region", { name: "korriban" });
    const why = within(panel).getByRole("region", { name: "Offline" });
    expect(why).toHaveTextContent("no route to host");
    expect(within(panel).queryByRole("button", { name: "New machine here" })).toBeNull();
    await user.click(within(why).getByRole("button", { name: "Wake" }));
    expect(await screen.findByRole("dialog", { name: "Wake korriban?" })).toBeInTheDocument();
  });

  it("offers no New machine on a node that cannot take one: one to trust, observed only, or a host not declared", async () => {
    const trust = installation("trust", { trust: { endpoints: ["https://trust.lan:8006/"], untrusted: ["https://trust.lan:8006/"], trustedAt: null, trustedBy: null, managementChanged: false } });
    const watched = installation("watched", { managed: false });
    const fine = installation("fine");
    nodesApi([trust, watched, fine]);
    const { unmount } = renderNodes();
    for (const name of ["trust", "watched"]) expect(within(await rowOf(name)).queryByRole("button", { name: /New machine/ })).toBeNull();
    expect(within(await rowOf("fine")).getByRole("button", { name: /New machine/ })).toBeInTheDocument();
    unmount();
    renderNodes("/nodes?peek=inst-trust");
    const panel = await screen.findByRole("region", { name: "trust" });
    expect(within(panel).getByRole("button", { name: "Trust installation" })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "New machine here" })).toBeNull();
  });

  it("opens New machine over the list when the address asks, as /deploy now does", async () => {
    nodesApi(undefined, {
      "GET /api/deploy/targets": () => ({ baseCommit: "abc", blockedReason: null, templates: [], installations: [] }),
      "GET /api/workflows": () => ({ source: "repository", repository: null, workflows: [] }),
    });
    renderNodes("/nodes?new=machine");
    expect(await screen.findByRole("dialog", { name: "New machine" })).toBeInTheDocument();
  });
});
