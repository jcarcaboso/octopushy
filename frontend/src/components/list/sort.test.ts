import { describe, expect, it } from "vitest";
import { compareValues, formatSort, parseSort, sortRows } from "./sort";

describe("list sorting", () => {
  it("compares numbers as numbers, names naturally, and arrays item by item", () => {
    expect(compareValues(2, 10)).toBeLessThan(0);
    expect(compareValues("web-2", "web-10")).toBeLessThan(0);
    expect(compareValues("Alpha", "alpha")).toBe(0);
    expect(compareValues([0, "b"], [0, "a"])).toBeGreaterThan(0);
    expect(compareValues([0, "b"], [1, "a"])).toBeLessThan(0);
  });

  it("keeps ties in the order given and empty values last in both directions", () => {
    const rows = [
      { n: "c", v: 2 },
      { n: "a", v: null },
      { n: "b", v: 1 },
      { n: "d", v: 2 },
    ];
    expect(sortRows(rows, (r) => r.v).map((r) => r.n)).toEqual(["b", "c", "d", "a"]);
    expect(sortRows(rows, (r) => r.v, true).map((r) => r.n)).toEqual(["c", "d", "b", "a"]);
  });

  it("reads and writes the sort as the address has it", () => {
    const fallback = { by: "state", desc: false };
    expect(parseSort(null, fallback)).toBe(fallback);
    expect(parseSort("name", fallback)).toEqual({ by: "name", desc: false });
    expect(parseSort("-name", fallback)).toEqual({ by: "name", desc: true });
    expect(formatSort({ by: "name", desc: true })).toBe("-name");
  });
});
