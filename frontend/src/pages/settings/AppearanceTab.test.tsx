import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ViewPrefsProvider } from "../../components/ViewPrefsProvider";
import { PREFS_KEY } from "../../lib/viewPrefs";
import { AppearanceTab } from "./AppearanceTab";

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
});

const stored = () => JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");

function renderTab() {
  return render(
    <ViewPrefsProvider>
      <AppearanceTab />
    </ViewPrefsProvider>,
  );
}

describe("Appearance", () => {
  it("offers five themes as cards, each wearing its own theme, and chooses one", async () => {
    const user = userEvent.setup();
    const { container } = renderTab();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    const cards = within(group).getAllByRole("radio");
    expect(cards.map((c) => c.textContent)).toEqual(["Graphite", "Ink", "Abyss", "Plum", "Paper"]);
    expect([...container.querySelectorAll(".thprev")].map((p) => p.getAttribute("data-theme"))).toEqual(["graphite", "ink", "abyss", "plum", "paper"]);
    expect(within(group).getByRole("radio", { name: "Graphite" })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: "Paper" }));
    expect(within(group).getByRole("radio", { name: "Paper" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Graphite" })).not.toBeChecked();
    // Marked by a tick as well as the ring.
    expect(within(group).getByRole("radio", { name: "Paper" }).querySelector(".appearance__tick")).not.toBeNull();
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(stored()).toMatchObject({ theme: "paper" });
  });

  it("moves between themes with the arrow keys", async () => {
    const user = userEvent.setup();
    renderTab();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    within(group).getByRole("radio", { name: "Graphite" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(within(group).getByRole("radio", { name: "Ink" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Ink" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(within(group).getByRole("radio", { name: "Paper" })).toBeChecked();
  });

  it("chooses a logo palette, each card drawn in its own", async () => {
    const user = userEvent.setup();
    const { container } = renderTab();
    const group = screen.getByRole("radiogroup", { name: "Logo colours" });
    expect(within(group).getAllByRole("radio").map((c) => c.textContent)).toEqual(["Prism", "Mono", "Reef", "Ember", "Tide", "Custom"]);
    expect([...container.querySelectorAll(".palcard__art")].map((p) => p.getAttribute("data-palette"))).toEqual(["system", "mono", "reef", "ember", "tide", "custom"]);
    await user.click(within(group).getByRole("radio", { name: "Reef" }));
    expect(document.documentElement.dataset.palette).toBe("reef");
    expect(stored()).toMatchObject({ palette: "reef" });
    expect(screen.queryByLabelText("Arm 1")).not.toBeInTheDocument();
  });

  it("edits the custom colours, remembers them, and says in words where one is hard to see", async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(screen.getByRole("radio", { name: "Custom" }));
    // Starts from Prism, which is hard to see on Paper.
    expect(screen.getByLabelText("Arm 1")).toHaveValue("#ff5fa8");
    expect(screen.getByText("Hard to see on Paper: arms 1, 2, 4, 5, 6, 7 and 8, under 3:1")).toBeVisible();
    expect(stored()).toMatchObject({ palette: "custom", custom: { arms: expect.arrayContaining(["#ff5fa8"]), head: null } });

    fireEvent.change(screen.getByLabelText("Arm 3"), { target: { value: "#202020" } });
    expect(screen.getByText("Hard to see on Graphite: arm 3, under 3:1")).toBeVisible();
    expect(screen.getByLabelText("Arm 3").closest(".cswatch")).toHaveAttribute("data-low");
    expect(stored().custom.arms[2]).toBe("#202020");
    expect(document.documentElement.style.getPropertyValue("--custom-arm-3")).toBe("#202020");

    fireEvent.change(screen.getByLabelText("Head"), { target: { value: "#101010" } });
    expect(screen.getByText("Hard to see on Graphite: arm 3 and the head, under 3:1")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Head in the text colour" }));
    expect(stored().custom.head).toBeNull();

    await user.click(screen.getByRole("button", { name: "Start from Prism" }));
    expect(screen.getByLabelText("Arm 3")).toHaveValue("#8478ff");
    expect(screen.queryByText(/Hard to see on Graphite/)).not.toBeInTheDocument();
  });

  it("says when every custom colour shows on every theme", async () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ palette: "custom", custom: { arms: Array(8).fill("#8a8a8a"), head: null } }));
    renderTab();
    expect(screen.getByText("Shows on all five themes")).toBeVisible();
  });

  it("changes the view and its toggles, the very preferences the top bar changes", async () => {
    const user = userEvent.setup();
    renderTab();
    expect(screen.getByText("On top of Simple, show")).toBeVisible();
    const uptime = screen.getByRole("switch", { name: "Uptime strips" });
    expect(uptime).not.toBeChecked();
    await user.click(uptime);
    expect(uptime).toBeChecked();
    expect(stored()).toMatchObject({ view: "simple", toggles: { simple: { uptime: true } } });

    await user.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByRole("button", { name: "Advanced" })).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.view).toBe("advanced");
    expect(screen.getByText("On top of Advanced, show")).toBeVisible();
    expect(screen.getByRole("switch", { name: "Technical columns" })).toBeChecked();
  });
});
