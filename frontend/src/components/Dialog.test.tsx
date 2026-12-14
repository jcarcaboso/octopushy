import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Dialog } from "./Dialog";

// A dialog opened from inside a coloured block must not sit inside it: custom properties inherit, so it would take the
// block's ink and translucent tints (the approval confirmation drawn see-through on the yellow of Waiting).
test("a dialog opened inside a coloured block is rendered outside it", () => {
  const { container } = render(
    <section className="rsec--wait">
      <Dialog open onClose={() => {}} title="Approve run #1?">
        body
      </Dialog>
    </section>,
  );
  const dialog = screen.getByRole("dialog", { name: "Approve run #1?" });
  expect(container.querySelector(".rsec--wait")!.contains(dialog)).toBe(false);
  expect(dialog.parentElement).toBe(document.body);
});
