// Dev-only: simulated metrics so the UI can be previewed in a plain browser.
// Never loaded inside the real app (see main.tsx). All numbers here are fake.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import type { Snapshot, SystemInfo } from "./metrics";

const GB = 1024 ** 3;

export function installDevMock() {
  mockWindows("main");
  mockIPC(
    (cmd, args) => {
      if (cmd === "widgets_get") return (window as any).__widgets ?? { enabled: false, items: [] };
      if (cmd === "widgets_set") return ((window as any).__widgets = (args as any).layout);
      if (cmd === "widgets_screens") return [{ name: "DISPLAY1", x: 0, y: 0, width: 2560, height: 1392, scale: 1.25, primary: true }];
      if (cmd === "widgets_wallpaper" || cmd === "widgets_edit") return null;
      if (cmd === "widgets_tick") return { cpuTemp: 58 + Math.random() * 6, gpuTemp: 61, gpuLoad: 40 + Math.random() * 20, fps: { fps: 118 + Math.random() * 20, frameMs: 8 }, game: { name: "Cyber Racer", since: 0 } };
      if (cmd === "app_status") return { elevated: false, sandbox: true, version: "preview" };
      if (cmd === "admin_status" || cmd === "admin_always_set") return { elevated: false, always: cmd === "admin_always_set" };
      if (cmd === "companion_invite") return { pages: ["http://192.168.1.10:47811/get?i=preview&k=preview"], link: "delpheye://pair?i=preview", invite: { until: 0 } };
      if (cmd === "companion_people") return [{ device: "samsung SM-S928B", role: "admin", seen: Math.floor(Date.now() / 1000) - 120, secure: true, presence: false, paired: 1764000000, ip: "192.168.1.23", app: "1.0.0", battery: 64, fingerprint: "AB12-CD34-EF56" }, { device: "Mum", role: "family", seen: 0, secure: true, presence: false }];
      if (cmd === "modules_list") return ["reflex", "guard", "watchdog", "timeline", "watcher", "eye", "updates", "ransom", "usb", "netwatch", "persist", "lolbin"].map((id) => ({ id, kind: "function", builtin: true, on: true, name: "", version: "1.0.0", author: "DelphEye", listens: [], actions: [], rights: [], lang: "", short: "", base: "" }));
      if (cmd === "shield_pauses") return [{ key: "shield_usb", until: Math.floor(Date.now() / 1000) + 3600 }];
      if (cmd === "home_set_role") return { role: "centre", centre: "DEV-PREVIEW", at: 1 };
      if (cmd === "journal_list" || cmd === "disk_drives" || cmd === "quarantine_list") return [];
      if (cmd === "cleanup_scan") return { scanId: 1, elevated: false, sandbox: true, durationMs: 0, categories: [] };
      if (cmd === "system_info") {
        return {
          osName: "Windows",
          osVersion: "11 (simulated)",
          hostName: "DEV-PREVIEW",
          cpuBrand: "Simulated CPU 8-Core",
          physicalCores: 8,
          logicalCores: 16,
          totalMemory: 32 * GB,
        } satisfies SystemInfo;
      }
    },
    { shouldMockEvents: true },
  );

  let t = 0;
  setInterval(() => {
    t += 1;
    const cpu = 22 + 16 * Math.sin(t / 7) + Math.random() * 10;
    const snapshot: Snapshot = {
      cpuUsage: cpu,
      cpuFrequency: 3600 + Math.round(Math.random() * 600),
      perCore: Array.from({ length: 16 }, () => Math.max(2, cpu + (Math.random() - 0.5) * 50)),
      memUsed: (17 + Math.sin(t / 15)) * GB,
      memTotal: 32 * GB,
      swapUsed: 2.1 * GB,
      swapTotal: 8 * GB,
      disks: [
        { name: "System", mount: "C:\\", fileSystem: "NTFS", kind: "SSD", total: 476 * GB, available: 58 * GB, removable: false },
        { name: "Data", mount: "D:\\", fileSystem: "NTFS", kind: "HDD", total: 931 * GB, available: 402 * GB, removable: false },
      ],
      uptime: 93_784 + t,
      processCount: 241 + (t % 5),
      netRx: Math.random() * 3_000_000,
      netTx: Math.random() * 400_000,
      topProcesses: [
        { count: 1, name: "browser.exe", cpu: 4.2, memory: 2.4 * GB },
        { count: 1, name: "editor.exe", cpu: 1.1, memory: 1.3 * GB },
        { count: 1, name: "chat.exe", cpu: 0.4, memory: 0.7 * GB },
        { count: 1, name: "explorer.exe", cpu: 0.2, memory: 0.3 * GB },
        { count: 1, name: "service-host.exe", cpu: 0.1, memory: 0.2 * GB },
        { count: 1, name: "indexer.exe", cpu: 0.0, memory: 0.15 * GB },
      ],
    };
    emit("metrics", snapshot);
  }, 1000);
}
