import type { LogoColors } from "../components/Logo";
import { themes, themeNames, type CustomLogo, type LogoPalette, type Theme } from "./viewPrefs";

/**
 * The logo's palettes, from Deck's LOGO_PALETTES: eight arms from the left outer arm to the right outer one, for the
 * dark themes and for Paper. "--name" is the theme's own token. styles/tokens.css draws them ([data-palette] blocks);
 * tokens.test.ts keeps the two in step.
 */
export const paletteArms: Record<Exclude<LogoPalette, "custom">, { dark: readonly string[]; light: readonly string[] }> = {
  system: {
    dark: ["--service", "--variable", "--node", "--machine", "--run", "--ok", "--agent", "--wait"],
    light: ["--service", "--variable", "--node", "--machine", "--run", "--ok", "--agent", "--wait"],
  },
  mono: { dark: Array<string>(8).fill("--text"), light: Array<string>(8).fill("--text") },
  reef: {
    dark: ["#ff7a66", "#ffa14a", "#ffd166", "#5be3b0", "#3fd0e0", "#4ea8ff", "#a58bff", "#ff7eb6"],
    light: ["#cf2a12", "#a4540a", "#866200", "#137650", "#11727c", "#1765c4", "#6a45e8", "#c41f63"],
  },
  ember: {
    dark: ["#ff5c5c", "#ff7a3d", "#ff9a2e", "#ffbe3b", "#ffd84d", "#ff6f91", "#f062c0", "#ff8a65"],
    light: ["#c8261f", "#b83e0c", "#9c5306", "#8a5f00", "#7c6600", "#c41f4a", "#b51e86", "#bd3b14"],
  },
  tide: {
    dark: ["#6e8bff", "#4ea8ff", "#38c6f4", "#2dd4e0", "#2fd6b3", "#4fe39a", "#8c8cff", "#b08cff"],
    light: ["#3555e0", "#1765c4", "#0a6f92", "#11727a", "#137362", "#167446", "#5050e0", "#7340e0"],
  },
};

/** Each theme's ground and text, as in styles/tokens.css (tokens.test.ts checks), for the words under Custom. */
export const themeColours: Record<Theme, { ground: string; text: string; light: boolean }> = {
  graphite: { ground: "#151515", text: "#f2f1ec", light: false },
  ink: { ground: "#000000", text: "#f2f1ec", light: false },
  abyss: { ground: "#0a1120", text: "#eef2f8", light: false },
  plum: { ground: "#181220", text: "#f5f0f7", light: false },
  paper: { ground: "#f3f2ee", text: "#1c1b18", light: true },
};

/** Prism's arms on Graphite: what Custom starts from when the page cannot read the theme's own hues. */
export const prismOnGraphite = ["#ff5fa8", "#c070ff", "#8478ff", "#2e9bff", "#19c6e6", "#3ddc84", "#bfe043", "#ffc833"] as const;

// ---------- Contrast, WCAG 2 ----------

function rgb(colour: string): [number, number, number] {
  const c = colour.trim();
  if (c.startsWith("#")) {
    let h = c.slice(1);
    if (h.length === 3) h = [...h].map((x) => x + x).join("");
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  const n = (c.match(/[\d.]+/g) ?? ["0", "0", "0"]).slice(0, 3).map(Number);
  return [n[0], n[1], n[2]];
}

/** Relative luminance of a #hex or rgb() colour. */
export function luminance(colour: string | [number, number, number]): number {
  const [r, g, b] = (typeof colour === "string" ? rgb(colour) : colour).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

export const toHex = (colour: string) =>
  colour.trim().startsWith("#") ? colour.trim().toLowerCase() : `#${rgb(colour).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** Whichever of ground and text stands out more against the head: the eyes. */
export function eyeFor(head: string, ground: string, text: string): string {
  return contrast(head, ground) >= contrast(head, text) ? ground : text;
}

/** Where a custom colour falls under 3:1 against a theme's ground. A head left to the theme follows its text and is never low. */
export function lowColours(custom: CustomLogo): { theme: Theme; arms: number[]; head: boolean }[] {
  return themes
    .map((theme) => {
      const { ground } = themeColours[theme];
      const arms = custom.arms.flatMap((c, i) => (contrast(c, ground) < 3 ? [i + 1] : []));
      const head = custom.head !== null && contrast(custom.head, ground) < 3;
      return { theme, arms, head };
    })
    .filter((x) => x.arms.length > 0 || x.head);
}

const list = (ns: number[]) => (ns.length === 1 ? `${ns[0]}` : `${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`);

/** "Hard to see on Paper: arms 1 and 8, under 3:1", one line per theme. */
export function lowWords(low: ReturnType<typeof lowColours>): string[] {
  return low.map(({ theme, arms, head }) => {
    const what = [arms.length ? `${arms.length === 1 ? "arm" : "arms"} ${list(arms)}` : "", head ? "the head" : ""].filter(Boolean).join(" and ");
    return `Hard to see on ${themeNames[theme]}: ${what}, under 3:1`;
  });
}

// ---------- A service logo's plate ----------

export type Mark = "dark" | "light" | "mid";

/**
 * Whether a picture is a dark mark, a light one, or neither, from its pixels as RGBA (Deck's measure()): the alpha-
 * weighted mean luminance, and more than 90% opaque counts as full-bleed, which keeps the plain plate.
 */
export function classifyMark(data: ArrayLike<number>): Mark {
  let sum = 0;
  let weight = 0;
  let solid = 0;
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    if (a < 0.1) continue;
    if (a > 0.9) solid += 1;
    sum += luminance([data[i], data[i + 1], data[i + 2]]) * a;
    weight += a;
  }
  if (!weight || solid > 0.9 * pixels) return "mid";
  const mean = sum / weight;
  return mean > 0.6 ? "light" : mean < 0.08 ? "dark" : "mid";
}

const marks = new Map<string, Mark>();

/** The measured mark of a picture already measured, by its address. */
export const knownMark = (src: string) => marks.get(src);

/** Measures a loaded picture once, by its address; a picture the canvas cannot read is "mid". */
export function measureMark(img: HTMLImageElement, src: string): Mark {
  const known = marks.get(src);
  if (known) return known;
  let mark: Mark = "mid";
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(img, 0, 0, 32, 32);
      mark = classifyMark(ctx.getImageData(0, 0, 32, 32).data);
    }
  } catch {
    // A tainted canvas or no canvas at all: the neutral plate.
  }
  marks.set(src, mark);
  return mark;
}

// ---------- Reading the theme in use ----------

/** Colours as the page draws them now, resolved through the theme and palette, or null when no stylesheet answers (tests). */
export function resolvedColours(values: string[]): string[] | null {
  const probe = document.createElement("i");
  probe.hidden = true;
  document.body.append(probe);
  try {
    const out = values.map((v) => {
      probe.style.color = "";
      probe.style.color = v;
      return getComputedStyle(probe).color;
    });
    // Without a stylesheet every probe reads the same default, or nothing.
    return out.every((c) => /^rgba?\(/.test(c)) && new Set(out).size > 1 ? out.map(toHex) : null;
  } finally {
    probe.remove();
  }
}

/** Prism's arms under the theme in use, for Custom to start from. */
export function prismNow(): string[] {
  return resolvedColours(paletteArms.system.dark.map((t) => `var(${t})`)) ?? [...prismOnGraphite];
}

/** The logo's colours as the page draws them now, for the favicon. */
export function logoNow(): (LogoColors & { ground: string }) | null {
  const c = resolvedColours([...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--logo-arm-${n})`), "var(--logo-head)", "var(--logo-eye)", "var(--ground)"]);
  if (!c) return null;
  return { arms: c.slice(0, 8) as unknown as LogoColors["arms"], head: c[8], eye: c[9], ground: c[10] };
}
