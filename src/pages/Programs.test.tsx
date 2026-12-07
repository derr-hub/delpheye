import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Program } from "../lib/pcmap";

const calls: { cmd: string; args: unknown }[] = [];
const NOW = Math.floor(Date.now() / 1000);
const p = (over: Partial<Program>): Program => ({ key: over.name!, name: "", publisher: null, version: null, folder: null, exes: [], bytes: 1_073_741_824, installed: NOW - 90 * 86_400, lastUsed: null, useMinutes: 0, runs: 0, crashes: 0, autostart: [], running: false, memory: 0, online: false, game: false, source: "installed", canUninstall: true, steamAppid: null, ...over });
const LIST = [p({ name: "Old Editor" }), p({ name: "Chat", running: true, autostart: ["Run"], online: true, lastUsed: NOW }), p({ name: "Racer", game: true, bytes: 40 * 1_073_741_824, lastUsed: NOW - 86_400 })];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return cmd === "pcmap_programs" ? LIST : null;
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn(async () => {}) }));

const { Programs } = await import("./Programs");

async function show() {
  render(<Programs />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe("the program map page", () => {
  it("lists every program, biggest first, and counts the unused", async () => {
    await show();
    const rows = [...screen.getByTestId("programs-list").querySelectorAll("[data-program]")].map((e) => e.getAttribute("data-program"));
    expect(rows).toEqual(["Racer", "Chat", "Old Editor"]);
    expect(screen.getByTestId("programs-filter-unused").textContent).toContain("1");
  });

  it("filters to what starts with Windows", async () => {
    await show();
    fireEvent.click(screen.getByTestId("programs-filter-autostart"));
    expect([...document.querySelectorAll("[data-program]")].map((e) => e.getAttribute("data-program"))).toEqual(["Chat"]);
  });

  it("uninstalls only after a confirmation", async () => {
    await show();
    fireEvent.click(document.querySelector("[data-program='Old Editor']")!);
    fireEvent.click(screen.getByTestId("program-uninstall"));
    expect(calls.some((c) => c.cmd === "pcmap_uninstall")).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByTestId("program-uninstall-confirm"));
    });
    expect(calls.find((c) => c.cmd === "pcmap_uninstall")?.args).toEqual({ key: "Old Editor" });
  });
});
