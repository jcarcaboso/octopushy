import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PINS_KEY, readPins, usePins } from "./pins";

describe("usePins", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("pins and unpins, in order, and keeps them under octopushy.pins", () => {
    const { result } = renderHook(() => usePins());
    expect(result.current.pinned).toEqual([]);
    act(() => result.current.toggle("svc-a"));
    act(() => result.current.toggle("svc-b"));
    expect(result.current.pinned).toEqual(["svc-a", "svc-b"]);
    expect(result.current.isPinned("svc-a")).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(PINS_KEY)!)).toEqual(["svc-a", "svc-b"]);
    act(() => result.current.toggle("svc-a"));
    expect(result.current.pinned).toEqual(["svc-b"]);
    expect(result.current.isPinned("svc-a")).toBe(false);
  });

  it("tells every component that reads the pins", () => {
    const one = renderHook(() => usePins());
    const two = renderHook(() => usePins());
    act(() => one.result.current.toggle("svc-a"));
    expect(two.result.current.pinned).toEqual(["svc-a"]);
  });

  it("ignores a damaged entry and anything that is not an id", () => {
    window.localStorage.setItem(PINS_KEY, "{not json");
    expect(readPins()).toEqual([]);
    window.localStorage.setItem(PINS_KEY, JSON.stringify(["a", 3, null, "a", "b"]));
    expect(readPins()).toEqual(["a", "b"]);
  });

  it("works for the page when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => usePins());
    expect(result.current.pinned).toEqual([]);
    act(() => result.current.toggle("svc-a"));
    expect(result.current.isPinned("svc-a")).toBe(true);
  });
});
