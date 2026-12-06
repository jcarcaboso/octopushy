import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceIcon } from "./ServiceIcon";

afterEach(() => vi.restoreAllMocks());

const tileOf = (container: HTMLElement) => container.firstElementChild as HTMLElement;

describe("ServiceIcon", () => {
  it("shows the first letter on the solid service tile when there is no icon", () => {
    const { container } = render(<ServiceIcon service={{ name: "grafana", icon: null }} />);
    const tile = tileOf(container);
    expect(tile).toHaveClass("tile", "tile--s");
    expect(tile).not.toHaveClass("tile--logo");
    expect(tile).toHaveAttribute("data-kind", "service");
    expect(tile).toHaveTextContent(/^G$/);
    expect(tile).toHaveAttribute("aria-hidden", "true");
  });

  it.each([
    [{}, "tile--s"],
    [{ large: true }, "tile--l"],
    [{ size: "m" as const }, "tile--m"],
    [{ size: "xl" as const, large: true }, "tile--xl"],
  ])("takes a tile size from %o", (props, cls) => {
    const { container } = render(<ServiceIcon service={{ name: "app", icon: { url: "/api/icons/app.svg", source: "name" } }} {...props} />);
    expect(tileOf(container)).toHaveClass("tile", cls, "tile--logo");
  });

  it("puts the picture on a neutral plate in the service's ring until it is measured", () => {
    const { container } = render(<ServiceIcon service={{ name: "fleet", icon: { url: "/api/icons/fleet.svg", source: "name" } }} size="l" />);
    const tile = tileOf(container);
    expect(tile).toHaveAttribute("data-kind", "service");
    expect(tile).toHaveAttribute("data-mark", "mid");
    expect(tile.querySelector("img")).toHaveAttribute("src", "/api/icons/fleet.svg");
  });

  it("turns back into the letter when the picture fails, and tries a new picture again", () => {
    const service = (url: string) => ({ name: "jellyfin", icon: { url, source: "chosen" as const } });
    const { container, rerender } = render(<ServiceIcon service={service("/api/icons/gone.svg")} size="m" />);
    fireEvent.error(container.querySelector("img")!);
    expect(tileOf(container)).not.toHaveClass("tile--logo");
    expect(tileOf(container)).toHaveClass("tile--m");
    expect(tileOf(container)).toHaveTextContent("J");

    rerender(<ServiceIcon service={service("/api/icons/jellyfin.svg")} size="m" />);
    expect(container.querySelector("img")).toHaveAttribute("src", "/api/icons/jellyfin.svg");
  });

  it("keeps the neutral plate for a picture the page cannot read", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { container } = render(<ServiceIcon service={{ name: "samba", icon: { url: "/api/icons/samba.svg", source: "name" } }} />);
    fireEvent.load(container.querySelector("img")!);
    expect(tileOf(container)).toHaveAttribute("data-mark", "mid");
  });

  it("measures a picture once when it loads, and a dark drawing gets the light plate", () => {
    // 40% of the pixels a near-black drawing, the rest clear.
    const data = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 410; i += 1) data.set([12, 12, 12, 255], i * 4);
    const getImageData = vi.fn(() => ({ data }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: () => {}, getImageData } as unknown as CanvasRenderingContext2D);
    const service = { name: "gitea", icon: { url: "/api/icons/gitea.svg", source: "name" as const } };
    const first = render(<ServiceIcon service={service} />);
    fireEvent.load(first.container.querySelector("img")!);
    expect(tileOf(first.container)).toHaveAttribute("data-mark", "dark");

    // Another tile of the same picture knows at once.
    const second = render(<ServiceIcon service={service} size="xl" />);
    expect(tileOf(second.container)).toHaveAttribute("data-mark", "dark");
    fireEvent.load(second.container.querySelector("img")!);
    expect(getImageData).toHaveBeenCalledTimes(1);
  });
});
