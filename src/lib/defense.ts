import type { ScanReport, Section } from "./security";

/**
 * The line of defense as a live map: the way an attack would have to go — network, sign-in and rights, program
 * start, Windows' core, your files — and, on each stage, what is true right now. Not a list of weak spots: a
 * stage says whether its defenders work, whether it just held a hit, whether something got through, or
 * whether a defender is down. What could be made stronger is kept apart, as advice, not as an alarm.
 */

/** A stage's state now, worst first. */
export type Live = "breached" | "holding" | "down" | "noticed" | "works" | "standing" | "unchecked";
export const LIVE_ORDER: Live[] = ["breached", "holding", "down", "noticed", "works", "standing", "unchecked"];

/** A passive barrier's mark from the last check. */
export type Mark = "ok" | "weak" | "bad" | "unknown";
export type StageId = "network" | "signin" | "execution" | "core" | "data";
export const STAGE_IDS: StageId[] = ["network", "signin", "execution", "core", "data"];

export interface Barrier {
  id: string;
  mark: Mark;
  section: Section;
  note?: string;
}

/** What `security_live` says about DelphEye's own live defenders. */
export interface LiveData {
  elevated: boolean;
  reflex: boolean;
  guard: boolean;
  auto: boolean;
  /** "listening" (Windows tells at once), "off" (a look every 1.5 s) or "failed". */
  starts: string;
  /** "events", "table" or "off". */
  net: string;
  libraries: boolean;
  ransom: number;
  ransomLast: number;
  usb: boolean;
  watchdog: boolean;
}

export interface GuardAction {
  id: number;
  at: number;
  undone: boolean;
  details: { action: string; name?: string; reason?: string; paused?: boolean; level?: string; why?: string; class?: string; files?: number; ext?: string; library?: string; remote?: string };
}

/** Something that happened on the line: a hit held, something new noticed, or something that got through. */
export interface Hit {
  id: number;
  at: number;
  stage: StageId;
  /** "hit" was stopped, "notice" is new but not an attack, "breach" got through. */
  kind: "hit" | "notice" | "breach";
  action: string;
  name: string;
  undone: boolean;
  /** Came in through a USB device rather than the internet. */
  usb?: boolean;
  details?: GuardAction["details"];
}

export interface Defender {
  id: string;
  /** null while unknown. */
  on: boolean | null;
  /** How it hears: a key under security.line.how. */
  how?: string;
  howVars?: Record<string, string | number>;
  /** A defender whose fall makes the stage "down"; the others are extra eyes. */
  key: boolean;
  /** The setting that switches it, when the person may. */
  setting?: string;
  section?: Section;
  /** Off because DelphEye runs without administrator rights, not because it broke. */
  needsAdmin?: boolean;
}

export interface StageView {
  id: StageId;
  live: Live;
  barriers: Barrier[];
  defenders: Defender[];
  /** Hits on this stage in the last day, newest first. */
  hits: Hit[];
  /** The hit or breach that sets the state now, if any. */
  cause?: Hit;
  /** Key defenders that are down. */
  downs: Defender[];
  /** Barriers that hold, of those checked. */
  strength: { ok: number; total: number };
}

/** A hit counts as "now" for ten minutes; something that got through stays for half an hour. */
export const NOW_SECS = 600;
export const BREACH_SECS = 1800;

/** What matters most for a home computer comes first among equals. */
export const WEIGHT: Record<string, number> = { antivirus: 0, updates: 1, copies: 2, firewall: 3, uac: 4, autostart: 5, processes: 6, "controlled-folders": 7, rdp: 8, smb1: 9, ports: 10, proxy: 11, "router-dns": 12, hosts: 13 };

const PERSIST = ["ifeo-debugger", "silent-exit", "winlogon", "appinit", "appcert", "lsa-package", "wmi-subscription", "task-command", "run-command", "startup-file", "forced-extension", "policy-run", "legacy-load", "boot-execute", "verifier-dll", "service", "service-dll", "com-hijack", "accessibility-swap"];
const PROC = ["masquerade", "double-extension", "odd-location", "running-command"];

/** Each stage's passive barriers, marked from the last check. */
export function barriers(r: ScanReport): Record<StageId, Barrier[]> {
  const test = (id: string, list = r.hardening.tests): Mark => {
    const x = list.find((t) => t.id === id);
    return !x ? "unknown" : x.outcome === "pass" ? "ok" : x.outcome === "fail" ? "weak" : "unknown";
  };
  const worst = (m: Mark[]): Mark => (m.includes("bad") ? "bad" : m.includes("weak") ? "weak" : m.every((s) => s === "unknown") ? "unknown" : "ok");
  // "bad" here means a real sign that something got in (a planted autostart entry, a swapped DNS), not a gap.
  const byKinds = (kinds: string[]): Mark => {
    const f = r.findings.filter((x) => kinds.includes(x.kind) && x.severity !== "info");
    return f.some((x) => x.severity === "high") ? "bad" : f.length ? "weak" : "ok";
  };
  const count = (kinds: string[]) => r.findings.filter((x) => kinds.includes(x.kind) && x.severity !== "info").length;
  const ext = r.extensions.filter((e) => e.enabled !== false);
  return {
    network: [
      { id: "firewall", section: "windows", mark: test("firewall") },
      // An open port is a door left open, never proof of a break-in: at worst "weak".
      { id: "ports", section: "network", mark: r.exposure.open.some((o) => o.risk !== "low") ? "weak" : "ok", note: r.exposure.open.length ? String(r.exposure.open.length) : undefined },
      { id: "rdp", section: "windows", mark: test("rdp") },
      { id: "smb1", section: "windows", mark: test("smb1") },
      { id: "net-place", section: "network", mark: r.exposure.publicNetworks.length ? "weak" : "ok", note: r.exposure.publicNetworks[0] },
      { id: "router-dns", section: "tamper", mark: byKinds(["router-dns", "dns", "dns-policy"]) },
      { id: "proxy", section: "tamper", mark: byKinds(["proxy", "winhttp-proxy", "env-proxy", "browser-proxy-policy"]) },
      { id: "hosts", section: "tamper", mark: byKinds(["hosts", "root-cert"]) },
    ],
    signin: [
      { id: "uac", section: "windows", mark: test("uac") },
      { id: "smartscreen", section: "windows", mark: test("smartscreen") },
      { id: "autologon", section: "windows", mark: test("autologon") },
      { id: "passwords", section: "passwords", mark: "unknown" },
    ],
    execution: [
      { id: "antivirus", section: "windows", mark: worst([test("antivirus"), test("antivirus-updates")]) },
      { id: "autostart", section: "threats", mark: byKinds(PERSIST), note: count(PERSIST) ? String(count(PERSIST)) : undefined },
      { id: "processes", section: "threats", mark: byKinds(PROC), note: count(PROC) ? String(count(PROC)) : undefined },
      { id: "extensions", section: "browser", mark: ext.some((e) => e.risk === "high") ? "weak" : "ok", note: String(ext.length) },
    ],
    core: [
      { id: "updates", section: "windows", mark: worst([test("updates"), byKinds(["updates-off", "defender-off", "defender-exclusion"])]) },
      { id: "core-isolation", section: "windows", mark: worst([test("core-isolation"), test("lsa-protection")]) },
      { id: "secure-boot", section: "windows", mark: test("secure-boot") },
      { id: "tpm", section: "windows", mark: test("tpm") },
    ],
    data: [
      { id: "copies", section: "backup", mark: worst([test("cloud-folders", r.backup.tests), test("file-history", r.backup.tests), test("system-protection", r.backup.tests)]) },
      { id: "controlled-folders", section: "backup", mark: test("controlled-folders", r.backup.tests) },
      { id: "encryption", section: "windows", mark: test("encryption") },
    ],
  };
}

/** Where on the line each of the guard's records happened, and what it was. */
export function hitOf(a: GuardAction): Hit | null {
  const d = a.details;
  const base = { id: a.id, at: a.at, action: d.action, name: d.name ?? "", undone: a.undone, details: d };
  switch (d.action) {
    case "autostart":
    case "pause":
    case "restarted":
      return { ...base, stage: "execution", kind: "hit" };
    case "proxy":
    case "block":
      return { ...base, stage: "network", kind: "hit" };
    case "ransom":
      // Paused: held. Not paused: the files are being changed and nothing stopped it.
      return { ...base, stage: "data", kind: d.paused ? "hit" : "breach" };
    case "usb":
      return { ...base, stage: "execution", kind: "notice", usb: true };
    case "net":
      return { ...base, stage: "network", kind: "notice" };
    case "dll":
      return { ...base, stage: "execution", kind: "notice" };
    default:
      return null;
  }
}

/** The defenders standing on each stage live, from DelphEye's state and the last check. */
export function defenders(stage: StageId, live: LiveData | null, marks: Record<string, Mark>, settings: Record<string, string>): Defender[] {
  const fromMark = (m: Mark | undefined) => (m === "ok" ? true : m === "weak" || m === "bad" ? false : null);
  const known = (v: boolean | undefined) => (live ? !!v : null);
  const off = (key: string) => settings[key] === "0";
  switch (stage) {
    case "network":
      return [
        { id: "firewall", on: fromMark(marks["t:firewall"]), key: true, section: "windows" },
        { id: "guardNet", on: known(live?.guard), key: true, how: "everyTen" },
        {
          id: "netShield",
          on: live ? live.net !== "off" && !off("shield_net") : null,
          key: false,
          setting: "shield_net",
          how: live?.net === "events" ? "instant" : live?.net === "table" ? "every5" : undefined,
        },
      ];
    case "execution":
      return [
        { id: "antivirus", on: fromMark(marks["t:antivirus"]), key: true, section: "windows" },
        { id: "guardStarts", on: known(live?.guard), key: true, how: live?.starts === "listening" ? "instant" : "every15" },
        { id: "usb", on: live ? live.usb && !off("shield_usb") : null, key: false, setting: "shield_usb", how: "every3" },
        { id: "libraries", on: live ? live.libraries : null, key: false, needsAdmin: live ? !live.elevated : false, how: "instant" },
        { id: "watchdog", on: known(live?.watchdog), key: false },
      ];
    case "data":
      return [{ id: "ransom", on: live ? live.ransom > 0 && !off("shield_ransom") : null, key: true, setting: "shield_ransom", how: "folders", howVars: { n: live?.ransom ?? 0 } }];
    default:
      // Sign-in and the core are held by Windows' own settings; nothing needs to watch them live.
      return [];
  }
}

/** One stage's state now. */
export function judge(id: StageId, bars: Barrier[], defs: Defender[], hits: Hit[], now: number): Pick<StageView, "live" | "cause" | "downs"> {
  const fresh = (h: Hit, secs: number) => !h.undone && now - h.at < secs;
  const breach = hits.find((h) => h.kind === "breach" && fresh(h, BREACH_SECS));
  // The guard removed it or the check found it: a real sign that something already got past this stage.
  const planted = bars.find((b) => b.mark === "bad");
  if (breach) return { live: "breached", cause: breach, downs: [] };
  if (planted) return { live: "breached", downs: [] };
  const hit = hits.find((h) => h.kind === "hit" && fresh(h, NOW_SECS));
  if (hit) return { live: "holding", cause: hit, downs: [] };
  const downs = defs.filter((d) => d.key && d.on === false);
  if (downs.length) return { live: "down", downs };
  const notice = hits.find((h) => h.kind === "notice" && fresh(h, NOW_SECS));
  if (notice) return { live: "noticed", cause: notice, downs: [] };
  if (defs.some((d) => d.on)) return { live: "works", downs: [] };
  if (bars.every((b) => b.mark === "unknown") && !defs.length) return { live: "unchecked", downs: [] };
  if (defs.length && defs.every((d) => d.on === null)) return { live: "unchecked", downs: [] };
  void id;
  return { live: "standing", downs: [] };
}

/** The whole line now. `report` may be missing (no check yet): then only the live part speaks. */
export function line(report: ScanReport | null, live: LiveData | null, actions: GuardAction[], settings: Record<string, string>, now: number): StageView[] {
  const all = report ? barriers(report) : null;
  const marks: Record<string, Mark> = {};
  if (all) for (const b of Object.values(all).flat()) marks[b.id] = b.mark;
  // Whether a defender is on comes from its own test alone: old antivirus signatures are advice, not "off".
  if (report) for (const x of [...report.hardening.tests, ...report.backup.tests]) marks[`t:${x.id}`] = x.outcome === "pass" ? "ok" : x.outcome === "fail" ? "weak" : "unknown";
  const day = now - 86_400;
  const hits = actions
    .filter((a) => a.at >= day)
    .map(hitOf)
    .filter((h): h is Hit => !!h)
    .sort((a, b) => b.at - a.at);
  return STAGE_IDS.map((id) => {
    const bars = all?.[id] ?? [];
    const defs = defenders(id, live, marks, settings);
    const mine = hits.filter((h) => h.stage === id);
    const checked = bars.filter((b) => b.mark !== "unknown");
    return { id, barriers: bars, defenders: defs, hits: mine, strength: { ok: checked.filter((b) => b.mark === "ok").length, total: checked.length }, ...judge(id, bars, defs, mine, now) };
  });
}

/** Advice, not alarm: barriers that could be stronger, the most useful first. A defender that is down is told
 *  on the line itself and is not repeated here. */
export function strengthen(stages: StageView[]): (Barrier & { stage: StageId })[] {
  const shownAsDown = new Set(stages.flatMap((s) => s.downs.map((d) => d.id)));
  return stages
    .flatMap((s) => s.barriers.filter((b) => b.mark === "weak" && !shownAsDown.has(b.id)).map((b) => ({ ...b, stage: s.id })))
    .sort((a, b) => (WEIGHT[a.id] ?? 50) - (WEIGHT[b.id] ?? 50));
}

/** The line as one sentence's subject: the worst stage, or none when everything works. */
export function worst(stages: StageView[]): StageView | null {
  const sorted = [...stages].sort((a, b) => LIVE_ORDER.indexOf(a.live) - LIVE_ORDER.indexOf(b.live));
  const w = sorted[0];
  return w && ["breached", "holding", "down", "noticed"].includes(w.live) ? w : null;
}
