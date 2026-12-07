import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ScanReport } from "../../lib/security";

// The Rust side, answered per command.
const answers: Record<string, unknown> = {};
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async (cmd: string) => answers[cmd]) }));

const { DefenseMap } = await import("./DefenseMap");

const NOW = Math.floor(Date.now() / 1000);
const report: ScanReport = {
  elevated: false,
  durationMs: 1,
  limited: [],
  findings: [],
  hardening: { score: 80, tests: [{ id: "firewall", outcome: "pass", weight: 1, detail: null, fix: null }, { id: "antivirus", outcome: "pass", weight: 1, detail: null, fix: null }, { id: "rdp", outcome: "fail", weight: 1, detail: null, fix: null }] },
  extensions: [],
  backup: { score: 50, tests: [] },
  exposure: { open: [], publicNetworks: [], privateNetworks: [] },
};

function serve(over: { recent?: unknown[]; settings?: Record<string, string> } = {}) {
  answers.security_live = { elevated: false, reflex: true, guard: true, auto: true, starts: "off", net: "table", libraries: false, ransom: 6, ransomLast: 0, usb: true, watchdog: true };
  answers.security_guard = { recent: over.recent ?? [], held: [] };
  answers.settings_all = Object.entries({ shield_ransom: "1", shield_usb: "1", shield_net: "1", ...over.settings }).map(([key, value]) => ({ key, value }));
}

async function show() {
  render(<DefenseMap report={report} onOpen={() => {}} />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

const live = (id: string) => document.querySelector(`button[data-stage=${id}]`)?.getAttribute("data-live");

afterEach(() => cleanup());

describe("the line of defense", () => {
  it("shows each stage's live state with its word, and every state in the legend", async () => {
    serve();
    await show();
    expect(live("network")).toBe("works");
    expect(live("execution")).toBe("works");
    expect(live("data")).toBe("works");
    expect(screen.getByTestId("defense-now").dataset.state).toBe("calm");
    expect(screen.getByTestId("defense-legend").textContent).toContain("Тримає удар");
    expect(screen.getByTestId("defense-legend").textContent).toContain("Пробито");
    // No "weak spot" written on the line itself.
    expect(document.querySelector("[data-testid=defense-map]")!.textContent).not.toContain("Слабке");
  });

  it("a held attack shows on its stage and in the sentence on top", async () => {
    serve({ recent: [{ id: 7, at: NOW - 30, undone: false, details: { action: "pause", name: "evil.exe" } }] });
    await show();
    expect(live("execution")).toBe("holding");
    expect(screen.getByTestId("defense-now").dataset.state).toBe("holding");
    expect(screen.getByTestId("defense-now").textContent).toContain("evil.exe");
  });

  it("a shield switched off is a stage that does not work, with a way to turn it back on", async () => {
    serve({ settings: { shield_ransom: "0" } });
    await show();
    expect(live("data")).toBe("down");
    expect(screen.getByTestId("defense-now").textContent).toContain("Увімкнути");
  });

  it("what could be stronger stays folded until asked", async () => {
    serve();
    await show();
    const fold = screen.getByTestId("defense-strengthen");
    expect(fold.querySelector("ul")).toBeNull();
    fireEvent.click(fold.querySelector("button")!);
    expect(fold.querySelector("ul")!.textContent).toContain("Віддалений доступ");
  });

  it("a practice shot holds the line and changes nothing real", async () => {
    serve();
    await show();
    fireEvent.click(screen.getByTestId("siege-demo"));
    expect(["network", "execution"].some((s) => live(s) === "holding")).toBe(true);
  });
});
