import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { eyeFor, logoNow, themeColours } from "../lib/appearance";
import { PREFS_KEY, prefsApi, readPrefs, ViewPrefsContext, writePrefs, type CustomLogo, type Theme, type ViewPrefs } from "../lib/viewPrefs";
import { faviconSvg } from "./logoArt";

/** Puts the custom palette on `el` as --custom-arm-1..8, --custom-head and --custom-eye, which tokens.css reads; public/theme.js does the same before first paint. */
function applyCustom(el: HTMLElement, theme: Theme, custom: CustomLogo | null) {
  for (let i = 0; i < 8; i += 1) {
    if (custom) el.style.setProperty(`--custom-arm-${i + 1}`, custom.arms[i]);
    else el.style.removeProperty(`--custom-arm-${i + 1}`);
  }
  if (custom?.head) {
    const { ground, text } = themeColours[theme];
    el.style.setProperty("--custom-head", custom.head);
    el.style.setProperty("--custom-eye", eyeFor(custom.head, ground, text));
  } else {
    el.style.removeProperty("--custom-head");
    el.style.removeProperty("--custom-eye");
  }
}

/**
 * Holds the view preferences for the app (lib/viewPrefs), keeps them in localStorage, follows other tabs, and mirrors
 * view, theme and logo palette onto <html> as data-view, data-theme and data-palette for the stylesheets, with the
 * custom palette's colours, the color-scheme and theme-color metas, and a favicon drawn in the logo's colours.
 */
export function ViewPrefsProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(readPrefs);

  const update = useCallback((change: (current: ViewPrefs) => ViewPrefs) => {
    setPrefs((current) => {
      const next = change(current);
      writePrefs(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.view = prefs.view;
    root.dataset.theme = prefs.theme;
    root.dataset.palette = prefs.palette;
  }, [prefs.view, prefs.theme, prefs.palette]);

  // The custom palette's colours, the browser's own colours and the favicon follow the theme and palette.
  const custom = prefs.custom;
  useEffect(() => {
    applyCustom(document.documentElement, prefs.theme, custom ?? null);
    const { ground, light } = themeColours[prefs.theme];
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", light ? "light" : "dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", ground);
    const colours = logoNow();
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (colours && link) {
      link.type = "image/svg+xml";
      link.href = `data:image/svg+xml,${encodeURIComponent(faviconSvg(colours, colours.ground))}`;
    }
  }, [prefs.theme, prefs.palette, custom]);

  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === PREFS_KEY || event.key === null) setPrefs(readPrefs());
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, []);

  const api = useMemo(() => prefsApi(prefs, update), [prefs, update]);
  return <ViewPrefsContext.Provider value={api}>{children}</ViewPrefsContext.Provider>;
}
