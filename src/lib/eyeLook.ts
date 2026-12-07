import { invoke } from "@tauri-apps/api/core";
import i18n from "../i18n";
import { useMetrics } from "./metrics";
import { useSecurity } from "./security";
import type { Report as StartupReport } from "./startup";
import type { Package } from "./updates";
import type { ScanReport as CleanupReport } from "./cleanup";
import type { ScanReport as LeftoversReport } from "./leftovers";
import type { Snapshot as NetSnapshot } from "./network";
import type { Snapshot as WifiSnapshot } from "./wifi";
import type { Capability } from "./privacy";
import type { ScanReport as SecurityReport } from "./security";
import type { QuickReport } from "./monitor";
import type { Drive, Item } from "./disk";

/**
 * The Eye's view into every section of DelphEye: each look reads what that page reads (nothing is changed)
 * and boils it down to a few plain lines. A small local model repeats what it is given, so the lines are
 * already worded and sized for people (GB, minutes ago, "high impact"), never raw fields.
 */
export const SECTIONS = ["disk", "cleanup", "leftovers", "startup", "updates", "processes", "network", "wifi", "privacy", "protection", "health", "journal", "games", "space", "boot", "programs", "events"] as const;
export type Section = (typeof SECTIONS)[number];

export const LOOK_TOOL = {
  name: "look_section",
  description:
    "Read one section of DelphEye about this computer (read-only). disk: drives and what takes space; cleanup: caches and temporary files that can be freed; leftovers: folders left by removed programs; startup: what starts with Windows and slows the boot; updates: programs with new versions; processes: what uses the processor and memory now; network: which programs use the internet and what is open; wifi: the Wi-Fi signal and channel; privacy: who used the camera and microphone; protection: the security check (score and problems); health: temperatures, disks, battery, crashes; journal: what DelphEye changed recently; games: the latest game sessions (FPS, temperatures, drops); space: advice on what to remove to free space; boot: how long Windows takes to start, what slows it and whether it got slower; programs: every program on the computer — size, last use, unused ones, autostart, crashes; events: everything that happened in the last day, from every source, in order. Use it before answering about any of these; never guess.",
  parameters: { type: "object", properties: { section: { type: "string", enum: [...SECTIONS] } }, required: ["section"] },
};

const GB = (b: number) => (b >= 1_073_741_824 ? `${(b / 1_073_741_824).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1_048_576))} MB`);
const ago = (unixSeconds: number) => {
  const d = Date.now() / 1000 - unixSeconds;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))} min ago`;
  if (d < 86_400) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86_400)} days ago`;
};
const lines = (title: string, items: (string | false | null | undefined)[]) => [title, ...items.filter(Boolean).map((x) => `- ${x}`)].join("\n");

/** Extra sections other modules add (game sessions, space advice). */
const extra = new Map<Section, () => Promise<string>>();
export function addLook(section: Section, read: () => Promise<string>) {
  extra.set(section, read);
}

export async function look(section: string): Promise<string> {
  try {
    const more = extra.get(section as Section);
    if (more) return await more();
    switch (section as Section) {
      case "disk": {
        const drives = await invoke<Drive[]>("disk_drives");
        const largest = await invoke<Item[]>("disk_largest", { limit: 8 }).catch(() => null);
        return lines("Drives:", [
          ...drives.map((d) => `${d.mount.replace(/\\$/, "")} ${d.name || ""}: ${GB(d.available)} free of ${GB(d.total)} (${Math.round((1 - d.available / Math.max(1, d.total)) * 100)}% used)`),
          largest?.length ? `Biggest items on the indexed drive: ${largest.map((i) => `${i.path} ${GB(i.size)}`).join("; ")}` : "The drive is not indexed yet: the Disk page can map what takes the space.",
        ]);
      }
      case "cleanup": {
        const r = await invoke<CleanupReport>("cleanup_scan");
        const cats = [...r.categories].filter((c) => c.bytes > 0).sort((a, b) => b.bytes - a.bytes);
        const total = cats.reduce((s, c) => s + c.bytes, 0);
        return lines(`Can be freed: ${GB(total)} in caches and temporary files. Nothing was deleted; the Cleanup page clears what the person picks.`, cats.slice(0, 7).map((c) => `${c.title ?? c.id.replace(/[-_]/g, " ")}: ${GB(c.bytes)} (${c.risk === "safe" ? "safe" : "worth a look first"}${c.running ? `, ${c.running} is open now` : ""})`));
      }
      case "leftovers": {
        const r = await invoke<LeftoversReport>("leftovers_scan");
        const total = r.items.reduce((s, i) => s + i.bytes, 0);
        const top = [...r.items].sort((a, b) => b.bytes - a.bytes).slice(0, 7);
        return lines(
          `Leftovers of removed programs: ${r.items.length} found, ${GB(total)}. Nothing was moved; the App leftovers page puts what the person picks into a 7-day quarantine.`,
          top.map((i) => `${i.name}: ${GB(i.bytes)}, last touched ${ago(i.lastUsed)}, ${i.confidence} confidence it is abandoned${i.hasSaves ? ", has game saves" : ""}`),
        );
      }
      case "startup": {
        const r = await invoke<StartupReport>("startup_list");
        const on = r.entries.filter((e) => e.enabled && !e.windows);
        const heavy = on.filter((e) => e.impact === "high" || e.impact === "medium").sort((a, b) => b.footprint.memory - a.footprint.memory);
        const boot = r.boots[0];
        return lines(`Starts with Windows: ${on.length} third-party entries.${boot ? ` Last boot took ${Math.round(boot.totalMs / 1000)} s.` : ""} The Startup page switches them off like Task Manager (nothing is deleted).`, [
          ...heavy.slice(0, 8).map((e) => `${e.name}${e.publisher ? ` (${e.publisher})` : ""}: ${e.impact} impact, ${GB(e.footprint.memory)} of memory; advice: ${{ keep: "keep", optional: "can be switched off", disable: "better switched off", review: "worth a look", broken: "broken entry" }[e.advice]}`),
          !heavy.length && "Nothing heavy starts with Windows.",
        ]);
      }
      case "updates": {
        const list = await invoke<Package[]>("updates_list");
        return lines(list.length ? `${list.length} programs have a new version (the Updates page installs them in one go):` : "All programs are up to date.", list.slice(0, 12).map((p) => `${p.name}: ${p.version} → ${p.available}${p.ownUpdater ? " (updates itself)" : ""}`));
      }
      case "processes": {
        const top = useMetrics.getState().current?.topProcesses ?? [];
        const byCpu = [...top].sort((a, b) => b.cpu - a.cpu).slice(0, 5);
        const byMem = [...top].sort((a, b) => b.memory - a.memory).slice(0, 5);
        return lines("Right now:", [`Most processor: ${byCpu.map((p) => `${p.name.replace(/\.exe$/i, "")} ${p.cpu.toFixed(1)}%`).join(", ")}`, `Most memory: ${byMem.map((p) => `${p.name.replace(/\.exe$/i, "")} ${GB(p.memory)} (${p.count} processes)`).join(", ")}`]);
      }
      case "network": {
        const s = await invoke<NetSnapshot>("network_snapshot");
        const apps = [...s.apps].sort((a, b) => (b.rx ?? 0) + (b.tx ?? 0) - ((a.rx ?? 0) + (a.tx ?? 0))).slice(0, 6);
        const concerns = s.apps.filter((a) => a.concerns.length);
        const exposed = s.listeners.filter((l) => l.exposed);
        return lines(`Connected by: ${s.adapters.filter((a) => a.up && a.kind !== "loopback").map((a) => `${a.kind} (${a.description || a.name})`).join(", ") || "unknown"}.`, [
          `Programs online: ${apps.map((a) => `${a.description || a.name} (${a.connections.length} connections${a.rx !== null ? `, ${GB((a.rx ?? 0) + (a.tx ?? 0))} moved` : ""})`).join("; ")}`,
          concerns.length ? `Worth a look: ${concerns.slice(0, 4).map((a) => `${a.name}: ${a.concerns.join(", ")}`).join("; ")}` : "No suspicious connections.",
          exposed.length ? `Open to the network: ${exposed.slice(0, 5).map((l) => `${l.name} on port ${l.port}`).join(", ")}` : "Nothing important is open to the network.",
        ]);
      }
      case "wifi": {
        const s = await invoke<WifiSnapshot>("wifi_snapshot", { scan: false });
        const own = s.analysis?.own;
        if (!s.link || !own) return s.state === "denied" ? "Wi-Fi: Windows needs the location permission for DelphEye to see networks." : "Not connected to Wi-Fi now (maybe by cable).";
        return lines(`Wi-Fi "${own.ssid}":`, [
          `signal ${own.signal} (${own.rssi} dBm), ${own.band} channel ${own.channel}, width ${own.width} MHz`,
          `the channel is ${own.congestion}; ${own.overlapping} other networks overlap it`,
          own.best && own.best.channel !== own.channel && `a quieter channel would be ${own.best.channel} (changed in the router)`,
          `${s.networks.length} networks around`,
        ]);
      }
      case "privacy": {
        const caps = await invoke<Capability[]>("privacy_usage");
        return lines(
          "Camera, microphone and location:",
          caps.map((c) => {
            const now = c.uses.filter((u) => u.active).map((u) => u.name);
            const last = [...c.uses].filter((u) => u.started).sort((a, b) => (b.started ?? 0) - (a.started ?? 0)).slice(0, 3);
            return `${c.kind}: ${now.length ? `in use now by ${now.join(", ")}` : "nobody uses it now"}; last: ${last.map((u) => `${u.name} ${ago((u.started ?? 0) / 1000)}`).join(", ") || "none"}`;
          }),
        );
      }
      case "protection": {
        const r = useSecurity.getState().report ?? (await invoke<SecurityReport>("security_scan"));
        const serious = r.findings.filter((f) => f.severity === "high" || f.severity === "medium");
        const weak = r.hardening.tests.filter((t) => t.outcome === "fail").sort((a, b) => b.weight - a.weight);
        return lines(`Protection check: Windows defences ${r.hardening.score}/100, backups ${r.backup.score}/100. The Protection page shows each item and what to do.`, [
          serious.length ? `Problems: ${serious.slice(0, 6).map((f) => `${f.title} (${f.severity})`).join("; ")}` : "No signs of malware or tampering.",
          weak.length > 0 && `Weak spots: ${weak.slice(0, 6).map((t) => t.id.replace(/-/g, " ")).join(", ")}`,
          r.exposure.open.length > 0 && `${r.exposure.open.length} services are open to the network`,
        ]);
      }
      case "health": {
        const q = await invoke<QuickReport>("health_quick");
        const bad = q.checks.filter((c) => c.level === "warn" || c.level === "bad");
        return lines(`Health (crash record for ${q.logDays} days):`, [
          // In the app's own English words, the same the Monitoring page shows.
          ...bad.map((c) => {
            const en = i18n.getFixedT("en");
            const v = (c.values ?? {}) as Record<string, unknown>;
            return `${en(`monitor.check.${c.id}`)}${c.subject ? ` (${c.subject})` : ""}: ${c.level === "bad" ? "a problem" : "worth a look"} — ${c.reasons.map((r) => en(`monitor.reason.${r}`, v)).join("; ")}`;
          }),
          !bad.length && "Disks, battery, fans and the crash record look fine.",
          !q.sensors.running && "Temperature sensors are not available now (they may need administrator rights).",
        ]);
      }
      case "journal": {
        const list = await invoke<{ at: number; kind: string; bytes: number; files: number }[]>("journal_list", { limit: 8 });
        return lines(list.length ? "What DelphEye changed recently (each can be undone on the Journal page):" : "DelphEye has not changed anything yet.", list.map((e) => `${ago(e.at)}: ${e.kind}${e.bytes ? `, freed ${GB(e.bytes)}` : ""}${e.files ? `, ${e.files} files` : ""}`));
      }
      case "boot": {
        const b = await invoke<{ elevated: boolean; boots: { t: number; totalMs: number; mainMs: number }[]; culprits: { kind: string; name: string; times: number; worstMs: number }[]; trend: { change: number; beforeMs: number; nowMs: number; suspects: { kind: string; name: string }[] } | null }>("boot_history");
        if (!b.elevated) return "Boot times need DelphEye running as administrator (the Startup page has the button).";
        if (!b.boots.length) return "Windows has not recorded any boots yet.";
        const last = b.boots[b.boots.length - 1];
        return lines(`Windows start: the last one took ${Math.round(last.totalMs / 1000)} s (${Math.round(last.mainMs / 1000)} s to the desktop); ${b.boots.length} boots on record.`, [
          b.trend && `${b.trend.change > 0 ? "SLOWER" : "faster"} lately: about ${Math.round(b.trend.beforeMs / 1000)} s before, ${Math.round(b.trend.nowMs / 1000)} s now${b.trend.suspects.length ? `; arrived in between: ${b.trend.suspects.map((x) => `${x.kind} ${x.name}`).join(", ")}` : ""}`,
          b.culprits.length > 0 && `Windows named as slowing the start: ${b.culprits.slice(0, 6).map((c) => `${c.name} (${c.kind}, ${c.times}×, up to +${(c.worstMs / 1000).toFixed(1)} s)`).join("; ")}`,
        ]);
      }
      default:
        return `No such section. Sections: ${SECTIONS.join(", ")}.`;
    }
  } catch (e) {
    return `This section could not be read now (${String(e).slice(0, 80)}).`;
  }
}
