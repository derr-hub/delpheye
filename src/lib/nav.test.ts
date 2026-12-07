import { describe, expect, it } from "vitest";
import type { Page } from "./app";
import { NAV_ALL, groupOf, searchPages, toggleFold, togglePin, useNav } from "./nav";

const NAMES: Partial<Record<Page, string[]>> = { disk: ["Диск", "Disk"], wifi: ["Wi-Fi", "Wi-Fi"], timeline: ["Машина часу", "Time machine"], privacy: ["Камера й мікрофон", "Camera and microphone"] };
const names = (p: Page) => NAMES[p] ?? [p];

describe("the left panel", () => {
  it("shows every page once, the home first after the overview", () => {
    expect(new Set(NAV_ALL).size).toBe(NAV_ALL.length);
    expect(NAV_ALL.slice(0, 2)).toEqual(["overview", "home"]);
    expect(groupOf("disk")?.id).toBe("pc");
    expect(groupOf("journal")).toBeUndefined();
  });

  it("finds a section by its name in either language, by a word inside it", () => {
    expect(searchPages("дис", names, () => [])[0]).toBe("disk");
    expect(searchPages("time", names, () => [])[0]).toBe("timeline");
    expect(searchPages("мікро", names, () => [])).toContain("privacy");
    expect(searchPages("", names, () => [])).toEqual(NAV_ALL);
    expect(searchPages("zzz", names, () => [])).toEqual([]);
  });

  it("remembers folds and pins", () => {
    toggleFold("home");
    togglePin("disk");
    expect(useNav.getState().folded).toContain("home");
    expect(JSON.parse(localStorage.getItem("delpheye.nav")!).pins).toEqual(["disk"]);
    toggleFold("home");
    togglePin("disk");
    expect(useNav.getState()).toMatchObject({ folded: [], pins: [] });
  });
});
