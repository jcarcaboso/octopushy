import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Logo, type LogoColors } from "./Logo";
import { faviconSvg } from "./logoArt";

const strokes = (svg: Element) => [...svg.querySelectorAll("path")].map((path) => (path as SVGPathElement).style.stroke);

describe("Logo", () => {
  it("draws eight arms, each one of the theme's arm colours, above 24px", () => {
    render(<Logo size={30} />);
    const svg = screen.getByRole("img", { name: "Octopushy" });
    expect(svg).toHaveAttribute("data-variant", "mark");
    expect(new Set(strokes(svg))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--logo-arm-${n})`)));
  });

  it("draws four thick arms at 24px and under", () => {
    render(<Logo size={24} />);
    const svg = screen.getByRole("img", { name: "Octopushy" });
    expect(svg).toHaveAttribute("data-variant", "small");
    expect(strokes(svg)).toHaveLength(4);
    expect(new Set(strokes(svg))).toEqual(new Set(["var(--logo-arm-1)", "var(--logo-arm-4)", "var(--logo-arm-5)", "var(--logo-arm-8)"]));
  });

  it("takes a palette as a prop, and one colour in the mono form", () => {
    const colors: LogoColors = { arms: ["red", "orange", "yellow", "green", "blue", "indigo", "violet", "pink"], head: "white", eye: "black" };
    const { container, rerender } = render(<Logo size={40} colors={colors} label="" />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(strokes(svg)).toContain("violet");
    expect((svg.querySelector("circle") as SVGCircleElement).style.fill).toBe("white");

    rerender(<Logo size={40} mono="var(--text)" label="" />);
    expect(new Set(strokes(container.querySelector("svg")!))).toEqual(new Set(["var(--text)"]));
  });

  it("draws the favicon as the small logo on the theme's ground", () => {
    const colors: LogoColors = { arms: ["#a00001", "#a00002", "#a00003", "#a00004", "#a00005", "#a00006", "#a00007", "#a00008"], head: "#ffffff", eye: "#000000" };
    const svg = new DOMParser().parseFromString(faviconSvg(colors, "#f3f2ee"), "image/svg+xml");
    expect(svg.querySelector("rect")?.getAttribute("fill")).toBe("#f3f2ee");
    // Four arms: the outer and inner pairs of the eight.
    expect([...svg.querySelectorAll("path")].map((p) => p.getAttribute("stroke")).sort()).toEqual(["#a00001", "#a00004", "#a00005", "#a00008"]);
    expect([...svg.querySelectorAll("circle")].map((c) => c.getAttribute("fill"))).toEqual(["#ffffff", "#000000", "#000000"]);
  });
});
