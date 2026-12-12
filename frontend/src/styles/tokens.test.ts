// The themes' contrast, computed from tokens.css as Deck's contrast.mjs did, and the logo palettes kept in step with
// lib/appearance.ts. Rules: text 4.5:1 on its surface; a state's word is drawn in its hue, so state hues are text too;
// kind marks and an input's edge 3:1; text and icons on a solid colour 4.5:1; every logo arm 3:1 on the ground.
// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, paletteArms, themeColours } from "../lib/appearance";
import { themes, type Theme } from "../lib/viewPrefs";

// Read from disk: the test run does not process stylesheets, so an import of tokens.css comes back empty.
const source = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const blocks = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selector: selector.trim(),
  props: Object.fromEntries([...body.matchAll(/(--[\w-]+|color-scheme)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()])),
}));

// The first block that sets --ground is Graphite and the base of every other theme.
const base = blocks.find((b) => b.props["--ground"])!;
function themeOf(id: Theme) {
  const own = id === "graphite" ? {} : blocks.find((b) => b.selector === `[data-theme="${id}"]`)!.props;
  const all: Record<string, string> = { ...base.props, ...own };
  const get = (key: string, depth = 0): string => {
    const value = all[key];
    const ref = /^var\((--[\w-]+)\)$/.exec(value ?? "");
    if (!value) throw new Error(`${id} has no ${key}`);
    return ref && depth < 9 ? get(ref[1], depth + 1) : value;
  };
  return { id, get, light: /light/.test(all["color-scheme"] ?? "") };
}
const all = themes.map(themeOf);

const SURFACES = ["--ground", "--surface-1", "--surface-2"];
const rules: [string, string, string[], number][] = [
  ...["--text", "--text-2", "--text-3"].map((t): [string, string, string[], number] => ["text", t, SURFACES, 4.5]),
  ...["--ok", "--wait", "--caution", "--fail", "--live", "--idle"].map((t): [string, string, string[], number] => ["state word", t, SURFACES, 4.5]),
  ...["--node", "--machine", "--service", "--run", "--variable", "--agent"].map((t): [string, string, string[], number] => ["kind mark", t, ["--ground", "--surface-1"], 3]),
  ["input edge", "--edge", ["--ground", "--surface-1"], 3],
  ...["--node", "--machine", "--service", "--run", "--variable", "--agent", "--repo", "--ok", "--caution", "--fail", "--live"].map(
    (t): [string, string, string[], number] => ["ink on a solid colour", "--ink", [t], 4.5],
  ),
  ["text on the plain tile", "--text", ["--plain"], 4.5],
  ["the yellow block", "--wait-ink", ["--wait-fill"], 4.5],
  ["on a text fill", "--on-text", ["--text"], 4.5],
  ["on an ink fill", "--on-ink", ["--ink"], 4.5],
  ["on the yellow block's ink", "--wait-on-ink", ["--wait-ink"], 4.5],
  ["a log", "--log-text", ["--log-bg"], 4.5],
  ["a log's error line", "--log-stderr-text", ["--log-bg"], 4.5],
];

describe("themes in tokens.css", () => {
  it("has every theme the app offers, Paper light and the others dark", () => {
    expect(all.map((t) => [t.id, t.light])).toEqual(themes.map((id) => [id, id === "paper"]));
  });

  it.each(all.map((t) => [t.id, t] as const))("%s meets every contrast rule", (_, theme) => {
    const broken: string[] = [];
    for (const [what, fg, bgs, min] of rules) {
      for (const bg of bgs) {
        const ratio = contrast(theme.get(fg), theme.get(bg));
        if (ratio < min) broken.push(`${what}: ${fg} on ${bg} is ${ratio.toFixed(2)}, needs ${min}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it.each(all.map((t) => [t.id, t] as const))("%s: every logo palette's arms reach 3:1 on the ground", (_, theme) => {
    for (const [name, p] of Object.entries(paletteArms)) {
      for (const arm of theme.light ? p.light : p.dark) {
        const colour = arm.startsWith("--") ? theme.get(arm) : arm;
        expect(contrast(colour, theme.get("--ground")), `${name} ${arm}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  // Inside a solid block every text token is the block's ink, so a nested component cannot draw grey on yellow.
  it("turns every text and state-word token to the block's ink inside a solid block", () => {
    const block = blocks.find((b) => b.selector.startsWith(":is(.vblock"))!;
    const texts = ["--text", "--text-2", "--text-3", "--text-muted", "--text-faint", "--link", "--code-text"];
    const words = ["--success-fg", "--danger-fg", "--warning-fg", "--info-fg", "--attention-fg", "--uncertain-fg", "--muted-fg", "--neutral-fg"];
    for (const token of [...texts, ...words]) expect(block.props[token], token).toBe("var(--ink)");
    expect(block.props["--on-text"]).toBe("var(--on-ink)");
  });

  it("matches the ground and text lib/appearance.ts knows each theme by", () => {
    for (const t of all) expect(themeColours[t.id]).toEqual({ ground: t.get("--ground"), text: t.get("--text"), light: t.light });
  });

  it("draws each logo palette as lib/appearance.ts holds it", () => {
    for (const [name, p] of Object.entries(paletteArms)) {
      const block = blocks.find((b) => b.selector.startsWith(`[data-palette="${name}"]`))!;
      const arms = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => block.props[`--logo-arm-${n}`]);
      const expected = p.dark.map((dark, i) => {
        const light = p.light[i];
        if (dark === light) return `var(${dark})`;
        return `light-dark(${light}, ${dark})`;
      });
      expect(arms, name).toEqual(expected);
    }
  });
});

describe("contrast", () => {
  it("is the WCAG ratio", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBe(1);
    expect(contrast("rgb(255, 255, 255)", "#000")).toBeCloseTo(21, 5);
  });
});
