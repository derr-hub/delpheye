import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Component, type ReactNode } from "react";

/**
 * Every page opens without falling over: once with an empty DelphEye core (every command answers nothing),
 * once with a core that knows nothing (every command fails). A page may say "no data"; it must never go
 * blank. This is what caught nothing when the Watcher fell over on a new kind of alert — now it would.
 */
let mode: "empty" | "failing" = "empty";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => {
    if (mode === "failing") throw new Error("no core");
    return null;
  }),
  convertFileSrc: (p: string) => p,
  Channel: class {
    onmessage = () => {};
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn(async () => {}), once: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ listen: async () => () => {}, onFocusChanged: async () => () => {}, isVisible: async () => true, label: "main" }) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}), openPath: vi.fn(async () => {}), revealItemInDir: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null), save: vi.fn(async () => null), ask: vi.fn(async () => false), message: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn(async () => {}) }));

// Heavy 3D views need WebGL, which jsdom has not: they render nothing here, which is fine.
HTMLCanvasElement.prototype.getContext = (() => null) as never;
window.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as never;
window.IntersectionObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
} as never;
Element.prototype.scrollIntoView ??= () => {};

class Catch extends Component<{ children: ReactNode; onError: (e: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: Error) {
    this.props.onError(e);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const PAGES: [string, () => Promise<Record<string, unknown>>, string][] = [
  ["Overview", () => import("./Overview"), "Overview"],
  ["Home", () => import("./HomeNet"), "HomeNet"],
  ["Phone", () => import("./wifi/Phone"), "Phone"],
  ["Cleanup", () => import("./Cleanup"), "Cleanup"],
  ["Programs", () => import("./Programs"), "Programs"],
  ["Leftovers", () => import("./Leftovers"), "Leftovers"],
  ["Startup", () => import("./Startup"), "Startup"],
  ["Updates", () => import("./Updates"), "Updates"],
  ["Disk", () => import("./Disk"), "Disk"],
  ["Monitoring", () => import("./Monitoring"), "Monitoring"],
  ["Timeline", () => import("./Timeline"), "Timeline"],
  ["Processes", () => import("./Processes"), "Processes"],
  ["Network", () => import("./Network"), "Network"],
  ["Wi-Fi", () => import("./Wifi"), "Wifi"],
  ["Privacy", () => import("./Privacy"), "Privacy"],
  ["Security", () => import("./Security"), "Security"],
  ["Watcher", () => import("./Watcher"), "Watcher"],
  ["Journal", () => import("./Journal"), "Journal"],
  ["Modules", () => import("./Modules"), "Modules"],
  ["Lab", () => import("./Lab"), "Lab"],
  ["Report", () => import("./Report"), "Report"],
  ["Care (simple)", () => import("./simple/Simple"), "Care"],
  ["State (simple)", () => import("./simple/Simple"), "SimpleState"],
  ["Processes (simple)", () => import("./simple/Simple"), "SimpleProcesses"],
  ["Disk (simple)", () => import("./simple/Simple"), "SimpleDisk"],
  ["Modules (simple)", () => import("./simple/Simple"), "SimpleModules"],
  ["Protection (simple)", () => import("./simple/Simple"), "SimpleSecurity"],
];

afterEach(() => cleanup());

describe.each(["empty", "failing"] as const)("every page opens with a core that is %s", (m) => {
  it.each(PAGES)("%s", async (_name, load, exported) => {
    mode = m;
    const Page = (await load())[exported] as () => ReactNode;
    const errors: Error[] = [];
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(
        <Catch onError={(e) => errors.push(e)}>
          <Page />
        </Catch>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(errors.map((e) => e.message)).toEqual([]);
    expect(view!.container.innerHTML.length).toBeGreaterThan(0);
  });
});
