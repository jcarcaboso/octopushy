import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewPrefsProvider } from "../components/ViewPrefsProvider";
import { defaultPrefs, PREFS_KEY, readPrefs, shows, useViewPrefs, withToggle } from "./viewPrefs";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

function Probe() {
  const prefs = useViewPrefs();
  return (
    <div>
      <p>
        {prefs.view} uptime:{String(prefs.show("uptime"))} tech:{String(prefs.show("tech"))} customised:{String(prefs.customised)}
      </p>
      <button type="button" onClick={prefs.toggleView}>
        Flip
      </button>
      <button type="button" onClick={() => prefs.setToggle("uptime", !prefs.show("uptime"))}>
        Uptime
      </button>
      <button type="button" onClick={prefs.resetToggles}>
        Reset
      </button>
    </div>
  );
}

describe("readPrefs", () => {
  it("gives the defaults for nothing stored, a damaged entry, or unknown values", () => {
    expect(readPrefs()).toEqual(defaultPrefs);
    localStorage.setItem(PREFS_KEY, "{not json");
    expect(readPrefs()).toEqual(defaultPrefs);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "expert", theme: "neon", palette: 3, toggles: { simple: { uptime: "yes", tech: true } } }));
    expect(readPrefs()).toEqual({ ...defaultPrefs, toggles: { simple: { tech: true }, advanced: {} } });
  });

  it("keeps a well-formed custom palette and drops a damaged one", () => {
    const arms = ["#FF0000", "#00ff00", "#0000ff", "#111111", "#222222", "#333333", "#444444", "#555555"];
    localStorage.setItem(PREFS_KEY, JSON.stringify({ palette: "custom", custom: { arms, head: "#abcdef" } }));
    expect(readPrefs()).toMatchObject({ palette: "custom", custom: { arms: ["#ff0000", ...arms.slice(1)], head: "#abcdef" } });
    localStorage.setItem(PREFS_KEY, JSON.stringify({ palette: "custom", custom: { arms, head: "red" } }));
    expect(readPrefs().custom).toEqual({ arms: ["#ff0000", ...arms.slice(1)], head: null });
    for (const custom of [{ arms: arms.slice(0, 7) }, { arms: [...arms.slice(0, 7), "url(x)"] }, "#fff", null]) {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ palette: "custom", custom }));
      expect(readPrefs().custom).toBeNull();
    }
  });

  it("gives the defaults when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readPrefs()).toEqual(defaultPrefs);
  });
});

describe("toggles", () => {
  it("are all off in Simple and all on in Advanced until chosen, per view", () => {
    expect(shows(defaultPrefs, "uptime")).toBe(false);
    const advanced = { ...defaultPrefs, view: "advanced" as const };
    expect(shows(advanced, "uptime")).toBe(true);
    const chosen = withToggle(defaultPrefs, "uptime", true);
    expect(shows(chosen, "uptime")).toBe(true);
    expect(shows({ ...chosen, view: "advanced" }, "uptime")).toBe(true);
    expect(shows(withToggle({ ...chosen, view: "advanced" }, "tech", false), "tech")).toBe(false);
  });

  it("forget a choice set back to the view's default", () => {
    const back = withToggle(withToggle(defaultPrefs, "uptime", true), "uptime", false);
    expect(back.toggles.simple).toEqual({});
  });
});

describe("ViewPrefsProvider", () => {
  it("reads the stored view, writes changes, and mirrors the view onto <html>", async () => {
    const user = userEvent.setup();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));
    render(
      <ViewPrefsProvider>
        <Probe />
      </ViewPrefsProvider>,
    );
    expect(screen.getByText(/^advanced uptime:true tech:true customised:false/)).toBeVisible();
    expect(document.documentElement.dataset.view).toBe("advanced");
    expect(document.documentElement.dataset.theme).toBe("graphite");

    await user.click(screen.getByRole("button", { name: "Flip" }));
    expect(screen.getByText(/^simple uptime:false/)).toBeVisible();
    expect(document.documentElement.dataset.view).toBe("simple");

    await user.click(screen.getByRole("button", { name: "Uptime" }));
    expect(screen.getByText(/^simple uptime:true tech:false customised:true/)).toBeVisible();
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!)).toMatchObject({ view: "simple", toggles: { simple: { uptime: true } } });

    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByText(/customised:false/)).toBeVisible();
  });

  it("follows a change made in another tab", () => {
    render(
      <ViewPrefsProvider>
        <Probe />
      </ViewPrefsProvider>,
    );
    expect(screen.getByText(/^simple/)).toBeVisible();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: PREFS_KEY })));
    expect(screen.getByText(/^advanced/)).toBeVisible();
  });

  it("keeps working when storage refuses writes", async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    render(
      <ViewPrefsProvider>
        <Probe />
      </ViewPrefsProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Flip" }));
    expect(screen.getByText(/^advanced/)).toBeVisible();
  });

  it("puts the theme, the palette and the custom colours on <html>, and the metas follow the theme", async () => {
    const arms = ["#ff0000", "#00ff00", "#0000ff", "#111111", "#222222", "#333333", "#444444", "#555555"];
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
    function Custom() {
      const prefs = useViewPrefs();
      return (
        <>
          <button type="button" onClick={() => prefs.setTheme("paper")}>
            Paper
          </button>
          <button type="button" onClick={() => prefs.setCustom({ arms, head: "#ffffff" })}>
            Custom
          </button>
          <button type="button" onClick={() => prefs.setPalette("reef")}>
            Reef
          </button>
        </>
      );
    }
    const user = userEvent.setup();
    render(
      <ViewPrefsProvider>
        <Custom />
      </ViewPrefsProvider>,
    );
    const root = document.documentElement;
    await user.click(screen.getByRole("button", { name: "Paper" }));
    expect(root.dataset.theme).toBe("paper");
    expect(meta.content).toBe("#f3f2ee");

    await user.click(screen.getByRole("button", { name: "Custom" }));
    expect(root.dataset.palette).toBe("custom");
    expect(root.style.getPropertyValue("--custom-arm-1")).toBe("#ff0000");
    expect(root.style.getPropertyValue("--custom-head")).toBe("#ffffff");
    // A white head on Paper: the dark text stands out more than the light ground, so the eyes take it.
    expect(root.style.getPropertyValue("--custom-eye")).toBe("#1c1b18");
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!)).toMatchObject({ palette: "custom", custom: { arms, head: "#ffffff" } });

    // Another palette keeps the custom colours for later.
    await user.click(screen.getByRole("button", { name: "Reef" }));
    expect(root.dataset.palette).toBe("reef");
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!)).toMatchObject({ palette: "reef", custom: { arms } });
    meta.remove();
    root.removeAttribute("style");
  });

  it("is needed by the hook", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/ViewPrefsProvider/);
  });
});
