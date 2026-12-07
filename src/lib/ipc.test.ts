import { describe, expect, it } from "vitest";
import libRs from "../../src-tauri/src/lib.rs?raw";
import { called, registered, type Commands } from "./ipc";

// Every piece of interface code, as text.
const sources = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
// Commands the dev preview's mock answers on its own; they never reach Rust.
const MOCK_ONLY = new Set<string>();

describe("the typed door to Rust", () => {
  const handlers = registered(libRs);

  it("reads the handler list", () => {
    expect(handlers.size).toBeGreaterThan(150);
    expect(handlers.has("security_live")).toBe(true);
  });

  it("every command the interface calls is registered in lib.rs", () => {
    const missing: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      for (const cmd of called(text)) if (!handlers.has(cmd) && !MOCK_ONLY.has(cmd)) missing.push(`${file}: ${cmd}`);
    }
    expect(missing).toEqual([]);
  });

  it("every typed command exists", () => {
    const typed: (keyof Commands)[] = ["settings_all", "settings_set", "security_live", "security_guard", "security_usb", "security_net", "events_list", "effects_list", "pcmap_programs", "pcmap_uninstall", "scheduler_status", "companion_check", "companion_firewall_allow", "companion_apk", "startup_set", "startup_revert", "gamemode_set"];
    expect(typed.filter((c) => !handlers.has(c))).toEqual([]);
  });

  it("finds calls in their usual shapes", () => {
    expect(called(`invoke<{ a: string }>("one", {}); call("two"); invoke('three')`)).toEqual(["one", "two", "three"]);
  });
});
