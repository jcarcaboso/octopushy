import { createContext, useContext } from "react";

/** Simple or Advanced: one switch for the whole app. */
export type View = "simple" | "advanced";

/** The four things a view can show on top of itself (Deck's view popover). */
export type ViewToggle = "uptime" | "unmanaged" | "nolink" | "tech";

export const viewToggles: readonly { key: ViewToggle; label: string }[] = [
  { key: "uptime", label: "Uptime strips" },
  { key: "unmanaged", label: "Unmanaged machines" },
  { key: "nolink", label: "Services without a link" },
  { key: "tech", label: "Technical columns" },
];

/** The themes that exist. Each is a block in styles/tokens.css. */
export const themes = ["graphite", "ink", "abyss", "plum", "paper"] as const;
export type Theme = (typeof themes)[number];
export const themeNames: Record<Theme, string> = { graphite: "Graphite", ink: "Ink", abyss: "Abyss", plum: "Plum", paper: "Paper" };

/** The logo's palettes. Each is a [data-palette] block in styles/tokens.css and an entry of paletteArms in lib/appearance.ts. */
export const logoPalettes = ["system", "mono", "reef", "ember", "tide", "custom"] as const;
export type LogoPalette = (typeof logoPalettes)[number];
export const paletteNames: Record<LogoPalette, string> = { system: "Prism", mono: "Mono", reef: "Reef", ember: "Ember", tide: "Tide", custom: "Custom" };

export interface ViewPrefs {
  view: View;
  /** What each view shows on top of itself, where it differs from the view's default (all on in Advanced, all off in Simple). */
  toggles: Record<View, Partial<Record<ViewToggle, boolean>>>;
  theme: Theme;
  palette: LogoPalette;
  /** The Custom palette's colours, kept while another palette is chosen; null until first changed. */
  custom?: CustomLogo | null;
}

/** The Custom logo palette: eight arm colours as #rrggbb, left outer to right outer, and a head, or null for the theme's text colour. */
export interface CustomLogo {
  arms: string[];
  head: string | null;
}

const isHex = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

/** A stored custom palette, or null when it is missing or damaged. */
export function cleanCustom(value: unknown): CustomLogo | null {
  if (!value || typeof value !== "object") return null;
  const { arms, head } = value as Record<string, unknown>;
  if (!Array.isArray(arms) || arms.length !== 8 || !arms.every(isHex)) return null;
  return { arms: arms.map((a) => a.toLowerCase()), head: isHex(head) ? head.toLowerCase() : null };
}

/** One localStorage entry holds them all, as JSON. public/theme.js reads `theme`, `palette` and `custom` from it before first paint. */
export const PREFS_KEY = "octopushy.prefs";

export const defaultPrefs: ViewPrefs = { view: "simple", toggles: { simple: {}, advanced: {} }, theme: "graphite", palette: "system", custom: null };

const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => (list.includes(value as T) ? (value as T) : fallback);

function cleanToggles(value: unknown): Partial<Record<ViewToggle, boolean>> {
  const out: Partial<Record<ViewToggle, boolean>> = {};
  if (!value || typeof value !== "object") return out;
  for (const { key } of viewToggles) {
    const on = (value as Record<string, unknown>)[key];
    if (typeof on === "boolean") out[key] = on;
  }
  return out;
}

/** What this browser remembers, or the defaults when nothing is stored, the entry is damaged or storage is blocked. */
export function readPrefs(): ViewPrefs {
  let raw: unknown;
  try {
    raw = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "null");
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return defaultPrefs;
  const r = raw as Record<string, unknown>;
  const toggles = r.toggles && typeof r.toggles === "object" ? (r.toggles as Record<string, unknown>) : {};
  return {
    view: oneOf(["simple", "advanced"], r.view, defaultPrefs.view),
    toggles: { simple: cleanToggles(toggles.simple), advanced: cleanToggles(toggles.advanced) },
    theme: oneOf(themes, r.theme, defaultPrefs.theme),
    palette: oneOf(logoPalettes, r.palette, defaultPrefs.palette),
    custom: cleanCustom(r.custom),
  };
}

export function writePrefs(prefs: ViewPrefs) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode or blocked storage: the choice lasts for this page only.
  }
}

/** Whether `prefs` show `toggle`: the stored choice for the current view, else on in Advanced and off in Simple. */
export function shows(prefs: ViewPrefs, toggle: ViewToggle): boolean {
  return prefs.toggles[prefs.view][toggle] ?? prefs.view === "advanced";
}

/** `prefs` with `toggle` set for the current view; a choice back at the view's default is forgotten, so the view stays plain. */
export function withToggle(prefs: ViewPrefs, toggle: ViewToggle, on: boolean): ViewPrefs {
  const own = { ...prefs.toggles[prefs.view] };
  if (on === (prefs.view === "advanced")) delete own[toggle];
  else own[toggle] = on;
  return { ...prefs, toggles: { ...prefs.toggles, [prefs.view]: own } };
}

export interface ViewPrefsApi extends ViewPrefs {
  advanced: boolean;
  show: (toggle: ViewToggle) => boolean;
  /** Whether any toggle differs from the plain view. */
  customised: boolean;
  setView: (view: View) => void;
  toggleView: () => void;
  setToggle: (toggle: ViewToggle, on: boolean) => void;
  resetToggles: () => void;
  setTheme: (theme: Theme) => void;
  setPalette: (palette: LogoPalette) => void;
  /** Sets the Custom palette's colours and chooses it. */
  setCustom: (custom: CustomLogo) => void;
}

/** Builds the hook's value from the current preferences and the provider's one way to change them. */
export function prefsApi(prefs: ViewPrefs, update: (change: (current: ViewPrefs) => ViewPrefs) => void): ViewPrefsApi {
  return {
    ...prefs,
    advanced: prefs.view === "advanced",
    show: (toggle) => shows(prefs, toggle),
    customised: Object.keys(prefs.toggles[prefs.view]).length > 0,
    setView: (view) => update((p) => ({ ...p, view })),
    toggleView: () => update((p) => ({ ...p, view: p.view === "advanced" ? "simple" : "advanced" })),
    setToggle: (toggle, on) => update((p) => withToggle(p, toggle, on)),
    resetToggles: () => update((p) => ({ ...p, toggles: { ...p.toggles, [p.view]: {} } })),
    setTheme: (theme) => update((p) => ({ ...p, theme })),
    setPalette: (palette) => update((p) => ({ ...p, palette })),
    setCustom: (custom) => update((p) => ({ ...p, palette: "custom", custom: cleanCustom(custom) })),
  };
}

export const ViewPrefsContext = createContext<ViewPrefsApi | null>(null);

/** The view preferences and their setters, from components/ViewPrefsProvider (App has one; so does the tests' renderAt). */
export function useViewPrefs(): ViewPrefsApi {
  const api = useContext(ViewPrefsContext);
  if (!api) throw new Error("useViewPrefs needs a ViewPrefsProvider above it.");
  return api;
}
