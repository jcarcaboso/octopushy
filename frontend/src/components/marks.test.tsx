import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KindTile, MachineTile } from "./KindTile";
import { StateMark } from "./StateMark";

describe("KindTile", () => {
  it("is a block in its kind's hue, decoration unless it is given a name", () => {
    const { container } = render(<KindTile kind="node" size="l" />);
    const tile = container.querySelector(".tile")!;
    expect(tile).toHaveAttribute("data-kind", "node");
    expect(tile).toHaveClass("tile--l");
    expect(tile).toHaveAttribute("aria-hidden", "true");
    expect(tile.querySelector("svg")).toHaveAttribute("width", "22");
  });

  it("shows a letter instead of an icon", () => {
    const { container } = render(<KindTile kind="service" letter="fleet" label="Service" />);
    expect(screen.getByRole("img", { name: "Service" })).toHaveTextContent("F");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("names a machine VM or Container, from the definition or else from Proxmox", () => {
    render(
      <>
        <MachineTile type="vm" />
        <MachineTile type="container" />
        <MachineTile kind="lxc" />
        <MachineTile kind="qemu" />
      </>,
    );
    expect(screen.getAllByRole("img", { name: "VM" })).toHaveLength(2);
    const containers = screen.getAllByRole("img", { name: "Container" });
    expect(containers).toHaveLength(2);
    expect(containers[0]).toHaveAttribute("title", "Container");
    expect(containers[0].querySelector("svg")).toHaveClass("lucide-box");
    expect(screen.getAllByRole("img", { name: "VM" })[0].querySelector("svg")).toHaveClass("lucide-monitor");
  });
});

describe("StateMark", () => {
  it("shows Deck's word and tone with the state's icon", () => {
    const { container } = render(<StateMark status="awaiting-approval" />);
    const mark = container.querySelector(".st")!;
    expect(mark).toHaveTextContent("Waiting for you");
    expect(mark).toHaveAttribute("data-tone", "wait");
    expect(mark.querySelector("svg")).toHaveClass("lucide-hand");
  });

  it("uses one word per state: Failed, Down, Offline", () => {
    render(
      <>
        <StateMark status="failed" />
        <StateMark status="down" />
        <StateMark status="offline" variant="solid" />
      </>,
    );
    expect(screen.getByText("Failed").parentElement).toHaveAttribute("data-tone", "fail");
    expect(screen.getByText("Down").parentElement).toHaveAttribute("data-tone", "fail");
    const offline = screen.getByText("Offline").parentElement!;
    expect(offline).toHaveClass("st--solid");
    expect(offline.querySelector("svg")).toHaveClass("lucide-unplug");
  });

  it("spins for a running state, takes another label, and can be its icon alone", () => {
    const { container } = render(
      <>
        <StateMark status="running" />
        <StateMark status="slow" label="Fits, 1 core over" variant="quiet" />
        <StateMark status="uncertain" iconOnly />
      </>,
    );
    expect(container.querySelector('[data-status="running"] svg')).toHaveClass("spin");
    expect(screen.getByText("Fits, 1 core over").parentElement).toHaveClass("st--quiet");
    const alone = container.querySelector('[data-status="uncertain"]')!;
    expect(alone).toHaveAttribute("title", "Uncertain");
    expect(alone.querySelector(".visually-hidden")).toHaveTextContent("Uncertain");
  });

  it("shows an unknown state as its own words in the idle tone", () => {
    render(<StateMark status="waiting-for-capacity" />);
    expect(screen.getByText("Waiting for capacity").parentElement).toHaveAttribute("data-tone", "idle");
  });
});
