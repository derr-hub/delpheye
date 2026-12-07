import { describe, expect, it } from "vitest";
import { pick, unused, type Program } from "./pcmap";

const NOW = 1_800_000_000;
const DAY = 86_400;
const p = (over: Partial<Program>): Program => ({
  key: over.name ?? "x",
  name: "x",
  publisher: null,
  version: null,
  folder: null,
  exes: [],
  bytes: 1,
  installed: NOW - 100 * DAY,
  lastUsed: null,
  useMinutes: 0,
  runs: 0,
  crashes: 0,
  autostart: [],
  running: false,
  memory: 0,
  online: false,
  game: false,
  source: "installed",
  canUninstall: true,
  steamAppid: null,
  ...over,
});

describe("the program map", () => {
  it("unused means installed and untouched for a month", () => {
    expect(unused(p({}), NOW)).toBe(true);
    expect(unused(p({ lastUsed: NOW - 3 * DAY }), NOW)).toBe(false);
    expect(unused(p({ installed: NOW - 5 * DAY }), NOW)).toBe(false);
    expect(unused(p({ running: true }), NOW)).toBe(false);
    // Only seen running: it was used.
    expect(unused(p({ source: "portable" }), NOW)).toBe(false);
  });

  it("filters, searches and sorts", () => {
    const list = [p({ name: "Big", bytes: 900 }), p({ name: "Small", bytes: 10, autostart: ["Run"] }), p({ name: "Game", bytes: 500, game: true, lastUsed: NOW - DAY })];
    expect(pick(list, "all", "", "size", NOW).map((x) => x.name)).toEqual(["Big", "Game", "Small"]);
    expect(pick(list, "autostart", "", "size", NOW).map((x) => x.name)).toEqual(["Small"]);
    expect(pick(list, "games", "", "size", NOW).map((x) => x.name)).toEqual(["Game"]);
    expect(pick(list, "all", "sma", "size", NOW).map((x) => x.name)).toEqual(["Small"]);
    expect(pick(list, "all", "", "recent", NOW)[0].name).toBe("Game");
  });
});
