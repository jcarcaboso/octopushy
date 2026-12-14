import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { Menu, MenuItem } from "./Menu";

afterEach(() => vi.restoreAllMocks());

/** jsdom has no layout: the panel starts at 500px, the button ends at `buttonRight`, the menu is 210px wide. */
function layout(buttonRight: number) {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "menu" ? 210 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = this.tagName === "BUTTON" ? { left: buttonRight - 30, right: buttonRight } : { left: 500, right: 1000 };
    return { ...box, top: 100, bottom: 130, width: box.right - box.left, height: 30, x: box.left, y: 100, toJSON: () => ({}) };
  });
}

function renderInPanel() {
  render(
    <section style={{ overflowX: "hidden" }}>
      <Menu label="More for bb" trigger="…">
        <MenuItem onSelect={() => {}}>Detach</MenuItem>
      </Menu>
    </section>,
  );
}

// The side panel's actions sit on its left: lined up with the button's right edge, the menu was cut off by the panel.
test("a menu with no room on the button's left opens to its right", async () => {
  layout(650);
  renderInPanel();
  await userEvent.click(screen.getByRole("button", { name: "More for bb" }));
  expect(screen.getByRole("menu")).toHaveAttribute("data-start");
});

test("a menu with room on the button's left lines up with its right edge", async () => {
  layout(980);
  renderInPanel();
  await userEvent.click(screen.getByRole("button", { name: "More for bb" }));
  expect(screen.getByRole("menu")).not.toHaveAttribute("data-start");
});
