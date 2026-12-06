import { describe, expect, it } from "vitest";
import { classifyMark, eyeFor, lowColours, lowWords, paletteArms, prismNow, prismOnGraphite } from "./appearance";

const prism = [...prismOnGraphite];

describe("logo palettes", () => {
  it("has Prism, Mono, Reef, Ember and Tide, eight arms each for dark themes and Paper", () => {
    expect(Object.keys(paletteArms)).toEqual(["system", "mono", "reef", "ember", "tide"]);
    for (const p of Object.values(paletteArms)) {
      expect(p.dark).toHaveLength(8);
      expect(p.light).toHaveLength(8);
    }
    // Prism follows the theme's own hues, Mono its text.
    expect(paletteArms.system.dark[0]).toBe("--service");
    expect(new Set(paletteArms.mono.light)).toEqual(new Set(["--text"]));
  });

  it("starts Custom from Prism on Graphite when the page has no stylesheet to read", () => {
    expect(prismNow()).toEqual(prism);
  });
});

describe("custom colours that are hard to see", () => {
  it("are none for Graphite's Prism on the dark themes, but most of its arms on Paper", () => {
    const low = lowColours({ arms: prism, head: null });
    expect(low.map((x) => x.theme)).toEqual(["paper"]);
    expect(lowWords(low)).toEqual(["Hard to see on Paper: arms 1, 2, 4, 5, 6, 7 and 8, under 3:1"]);
  });

  it("name each theme and the head, in words", () => {
    const dark = "#202020";
    const low = lowColours({ arms: [dark, ...prism.slice(1, 7), "#fafafa"], head: "#101010" });
    expect(lowWords(low)).toEqual([
      "Hard to see on Graphite: arm 1 and the head, under 3:1",
      "Hard to see on Ink: arm 1 and the head, under 3:1",
      "Hard to see on Abyss: arm 1 and the head, under 3:1",
      "Hard to see on Plum: arm 1 and the head, under 3:1",
      "Hard to see on Paper: arms 2, 4, 5, 6, 7 and 8, under 3:1",
    ]);
  });

  it("never count a head left to the theme", () => {
    expect(lowColours({ arms: Array(8).fill("#ff7a66"), head: null }).every((x) => !x.head)).toBe(true);
  });
});

describe("eyes", () => {
  it("take whichever of ground and text stands out more against the head", () => {
    expect(eyeFor("#f2f1ec", "#151515", "#f2f1ec")).toBe("#151515");
    expect(eyeFor("#202020", "#151515", "#f2f1ec")).toBe("#f2f1ec");
  });
});

describe("a picture's mark", () => {
  const pixels = (n: number, rgba: [number, number, number, number], rest: [number, number, number, number] = [0, 0, 0, 0]) =>
    Array.from({ length: 100 }, (_, i) => (i < n ? rgba : rest)).flat();

  it("is dark for a dark drawing on a clear ground, light for a light one", () => {
    expect(classifyMark(pixels(40, [10, 10, 10, 255]))).toBe("dark");
    expect(classifyMark(pixels(40, [250, 250, 250, 255]))).toBe("light");
  });

  it("is mid for a coloured drawing, a full-bleed square, or nothing at all", () => {
    expect(classifyMark(pixels(40, [200, 60, 60, 255]))).toBe("mid");
    expect(classifyMark(pixels(100, [10, 10, 10, 255]))).toBe("mid");
    expect(classifyMark(pixels(0, [0, 0, 0, 0]))).toBe("mid");
  });
});
