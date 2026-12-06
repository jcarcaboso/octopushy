import { expect, it } from "vitest";
import { inventory, variables } from "./data";

// The Vault groups keys under what uses them and Down now lists keys nobody set by their user: every user a key names
// must be a node, machine or service of the mock's inventory, or the screens show raw addresses of nothing.
it("names only users the mock's inventory has", () => {
  const addresses = new Set<string>();
  for (const lab of inventory().labs) {
    for (const installation of lab.installations) {
      addresses.add(installation.address);
      for (const guest of installation.guests) {
        addresses.add(guest.address);
        for (const service of guest.services) addresses.add(service.address);
      }
    }
  }
  const unknown = [...variables.entries, ...variables.missing].flatMap((v) => v.usedBy.filter((u) => !addresses.has(u)).map((u) => `${v.key}: ${u}`));
  expect(unknown).toEqual([]);
});
