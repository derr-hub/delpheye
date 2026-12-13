import { invoke } from "@tauri-apps/api/core";
import { invoke as invokeAny } from "@tauri-apps/api/core";
import { call } from "./ipc";
import i18n from "../i18n";
import type { Page } from "./app";
import { line, worst } from "./defense";
import { addLook } from "./eyeLook";
import { useMetrics } from "./metrics";
import { useMonitor } from "./monitor";
import { unread, useWatcher } from "./watcher";
import { isVisible, useCleanup } from "./cleanup";
import type { Entry as StartupEntry, Report as StartupReport } from "./startup";
import { unused } from "./pcmap";

/**
 * Every section of DelphEye speaks one contract: what it knows (a plain summary the Eye reads), what matters
 * today (insights, ranked across sections for the Overview's "three main things"), and what it can do (actions
 * the Eye proposes and the person confirms; most can be taken back). The Eye's action tool is generated from
 * this list, so a new section brings its own abilities without touching the Eye.
 */

export type Args = Record<string, unknown>;
export type Tone = "bad" | "warn" | "good" | "info";

export interface Insight {
  id: string;
  section: string;
  /** 0–100: how much it matters today. */
  weight: number;
  tone: Tone;
  title: string;
  text: string;
  page?: Page;
  /** An action that fixes it, proposed through the Eye (confirm, then undo). */
  act?: { action: string; args: Args };
}

export interface ActPlan {
  title: string;
  lines: string[];
  /** Said plainly when it cannot be taken back. */
  warn?: string;
}

export interface Action {
  id: string;
  /** For the model, in English: what it does. */
  description: string;
  params: Record<string, { type: "string" | "boolean"; description: string; enum?: string[] }>;
  required?: string[];
  /** The plan in the person's words; throws a plain reason when it cannot be done. */
  plan: (args: Args) => Promise<ActPlan>;
  /** Does it. Returns what undo needs, or null when it cannot be undone. */
  run: (args: Args) => Promise<string | null>;
  undo?: (token: string) => Promise<void>;
}

export interface Contract {
  id: string;
  page?: Page;
  look?: () => Promise<string>;
  insights?: () => Promise<Insight[]>;
  actions?: Action[];
}

const contracts: Contract[] = [];

export function define(c: Contract) {
  const at = contracts.findIndex((x) => x.id === c.id);
  if (at >= 0) contracts[at] = c;
  else contracts.push(c);
  if (c.look) addLook(c.id as never, c.look);
}

export const allContracts = () => [...contracts];
export const allActions = () => contracts.flatMap((c) => c.actions ?? []);
export const action = (id: string): Action | undefined => {
  // The Eye's core plans its own changes ("core:<skill>"): carried out by the core after the yes.
  if (id.startsWith("core:"))
    return {
      id,
      description: "",
      params: {},
      plan: async () => ({ title: "", lines: [] }),
      run: async (args) => {
        await invoke("eye_do", { skill: id.slice(5), args, uk: i18n.language.startsWith("uk") });
        return null;
      },
    };
  return allActions().find((a) => a.id === id);
};

/** Every page action in one line each, for the Eye's core (its model may propose them). */
export const actionsText = () =>
  allActions()
    .map((a) => `${a.id}: ${Object.entries(a.params).map(([k, v]) => `${k} (${v.type}${v.enum ? ` ${v.enum.join("/")}` : ""})`).join(", ") || "no arguments"} — ${a.description}`)
    .join("\n");

/** The Eye's tool, made from every section's actions. */
export function actTool() {
  const acts = allActions();
  return {
    name: "propose_action",
    description:
      "Propose one of DelphEye's own actions; the person sees a card and confirms it (most can be undone). Use it when the person asks to change something DelphEye manages. Actions:\n" +
      acts.map((a) => `- ${a.id}: ${a.description} Args: ${Object.entries(a.params).map(([k, p]) => `${k} (${p.type}${p.enum ? `: ${p.enum.join("|")}` : ""}) — ${p.description}`).join("; ") || "none"}.`).join("\n"),
    parameters: {
      type: "object",
      properties: { action: { type: "string", enum: acts.map((a) => a.id) }, args: { type: "object", description: "the action's arguments" } },
      required: ["action"],
    },
  };
}

/** Every section's insights, most important first. A section that fails says nothing rather than break the rest. */
export async function insights(): Promise<Insight[]> {
  const all = await Promise.all(contracts.map((c) => (c.insights ? c.insights().catch(() => [] as Insight[]) : Promise.resolve([] as Insight[]))));
  return rank(all.flat());
}

export function rank(list: Insight[]): Insight[] {
  const order: Record<Tone, number> = { bad: 0, warn: 1, info: 2, good: 3 };
  return [...list].sort((a, b) => b.weight - a.weight || order[a.tone] - order[b.tone]);
}

// ───────────────────────── the sections ─────────────────────────

const t = (k: string, v?: Record<string, unknown>) => i18n.t(`sections.${k}`, v ?? {}) as string;
const GB = (b: number) => {
  const uk = i18n.language.startsWith("uk");
  return `${new Intl.NumberFormat(uk ? "uk-UA" : "en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(b / 1_073_741_824)} ${uk ? "ГБ" : "GB"}`;
};
const DAY = 86_400;
const now = () => Date.now() / 1000;
const norm = (s: string) => s.toLowerCase().replace(/\.exe$/, "").replace(/[^a-zа-яіїєґ0-9]+/gi, "");
/** The best match for what the person called it: exact, then starts with, then contains. */
export function match<T>(list: T[], name: string, keys: (x: T) => string[]): T | undefined {
  const q = norm(name);
  if (!q) return undefined;
  const score = (x: T) => Math.max(...keys(x).map((k) => (norm(k) === q ? 3 : norm(k).startsWith(q) ? 2 : norm(k).includes(q) ? 1 : 0)));
  return list.map((x) => [x, score(x)] as const).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1])[0]?.[0];
}

// Startup: what starts with Windows. Switching an entry off is the most common fix, and always reversible.
let startupCache: { at: number; report: StartupReport } | null = null;
const startupReport = async () => {
  if (startupCache && now() - startupCache.at < 300) return startupCache.report;
  const report = await invokeAny<StartupReport>("startup_list");
  startupCache = { at: now(), report };
  return report;
};
const switchable = (e: StartupEntry) => e.enabled && e.editable && !e.windows && e.category !== "security";

define({
  id: "startup",
  page: "startup",
  insights: async () => {
    const r = await startupReport();
    const slow = r.entries.filter((e) => switchable(e) && e.advice === "disable");
    if (!slow.length) return [];
    const top = [...slow].sort((a, b) => (b.bootDelayMs ?? 0) - (a.bootDelayMs ?? 0))[0];
    return [
      {
        id: "startup.slow",
        section: "startup",
        weight: Math.min(55, 25 + slow.length * 5),
        tone: "warn",
        title: t("insight.startup.title", { count: slow.length }),
        text: t("insight.startup.text", { name: top.name }),
        page: "startup",
        act: slow.length === 1 ? { action: "startup.off", args: { name: top.name } } : undefined,
      },
    ];
  },
  actions: [
    {
      id: "startup.off",
      description: "Stop a program, task or service from starting with Windows (it stays installed; undo turns it back on).",
      params: { name: { type: "string", description: "the program's name as the person said it" } },
      required: ["name"],
      plan: async (a) => {
        const r = await startupReport();
        const e = match(r.entries.filter(switchable), String(a.name ?? ""), (x) => [x.name, x.program ?? ""]);
        if (!e) throw new Error(t("act.startupNotFound", { name: a.name }));
        return { title: t("act.startupOff", { name: e.name }), lines: [t(`act.impact.${e.impact}`), e.publisher ? t("act.publisher", { name: e.publisher }) : "", t("act.reversible")].filter(Boolean) };
      },
      run: async (a) => {
        const r = await startupReport();
        const e = match(r.entries.filter(switchable), String(a.name ?? ""), (x) => [x.name, x.program ?? ""]);
        if (!e) throw new Error(t("act.startupNotFound", { name: a.name }));
        await call("startup_set", { id: e.id, target: e.kind === "service" ? "manual" : "off" });
        startupCache = null;
        return JSON.stringify({ id: e.id });
      },
      undo: async (token) => {
        await call("startup_revert", { ids: [JSON.parse(token).id] });
        startupCache = null;
      },
    },
  ],
});

// Protection: the live line. What got through, what is held, what is down, comes first of all.
const SHIELDS: Record<string, string> = { ransom: "shield_ransom", usb: "shield_usb", net: "shield_net" };
define({
  id: "protection-live",
  page: "security",
  insights: async () => {
    const [live, guard, settings] = await Promise.all([
      call("security_live"),
      call("security_guard"),
      call("settings_all").then((l) => Object.fromEntries(l.map((s) => [s.key, s.value]))),
    ]);
    const stages = line(null, live, guard.recent, settings, now());
    const w = worst(stages);
    const out: Insight[] = [];
    const stage = (id: string) => i18n.t(`security.map.stage.${id}.name`);
    if (guard.held.length) out.push({ id: "guard.held", section: "protection", weight: 92, tone: "bad", title: t("insight.held.title", { name: guard.held[0].name }), text: t("insight.held.text"), page: "security" });
    if (w?.live === "breached") out.push({ id: "line.breached", section: "protection", weight: 100, tone: "bad", title: t("insight.breached.title", { stage: stage(w.id) }), text: t("insight.breached.text"), page: "security" });
    else if (w?.live === "down") {
      const d = w.downs[0];
      const key = Object.entries(SHIELDS).find(([, k]) => k === d.setting)?.[0];
      out.push({ id: "line.down", section: "protection", weight: 70, tone: "warn", title: t("insight.down.title", { what: i18n.t(`security.line.defender.${d.id}`) }), text: t("insight.down.text", { stage: stage(w.id) }), page: "security", act: key ? { action: "shield.set", args: { shield: key, on: true } } : undefined });
    }
    const held = stages.flatMap((s) => s.hits).filter((h) => h.kind === "hit" && h.at > now() - DAY).length;
    if (held) out.push({ id: "line.held", section: "protection", weight: 18, tone: "good", title: t("insight.hits.title", { count: held }), text: t("insight.hits.text"), page: "security" });
    return out;
  },
  actions: [
    {
      id: "shield.set",
      description: "Turn one of DelphEye's live shields on or off: ransom (ransomware), usb (new USB devices), net (programs going online for the first time).",
      params: { shield: { type: "string", description: "which shield", enum: Object.keys(SHIELDS) }, on: { type: "boolean", description: "true to turn on" } },
      required: ["shield", "on"],
      plan: async (a) => {
        const key = SHIELDS[String(a.shield)];
        if (!key) throw new Error(t("act.noShield"));
        const name = i18n.t(`security.line.defender.${a.shield === "net" ? "netShield" : String(a.shield)}`);
        return { title: t(a.on ? "act.shieldOn" : "act.shieldOff", { name }), lines: [i18n.t(`security.line.defenderWhy.${a.shield === "net" ? "netShield" : String(a.shield)}`), t("act.reversible")] };
      },
      run: async (a) => {
        const key = SHIELDS[String(a.shield)];
        const old = (await call("settings_all")).find((s) => s.key === key)?.value ?? "1";
        await call("settings_set", { key, value: a.on ? "1" : "0" });
        return JSON.stringify({ key, old });
      },
      undo: async (token) => {
        const { key, old } = JSON.parse(token);
        await call("settings_set", { key, value: old });
      },
    },
  ],
});

// Game mode: on its own or off.
define({
  id: "gamemode",
  actions: [
    {
      id: "gamemode.set",
      description: "Let DelphEye's game mode switch on by itself when a game starts (true), or never (false).",
      params: { on: { type: "boolean", description: "true = automatic, false = off" } },
      required: ["on"],
      plan: async (a) => ({ title: t(a.on ? "act.gameOn" : "act.gameOff"), lines: [t("act.gameWhat"), t("act.reversible")] }),
      run: async (a) => {
        const old = (await call("settings_all")).find((s) => s.key === "gamemode")?.value ?? "auto";
        await call("gamemode_set", { on: !!a.on });
        return JSON.stringify({ old });
      },
      undo: async (token) => {
        await call("gamemode_set", { on: JSON.parse(token).old !== "off" });
      },
    },
  ],
});

// The map of programs: what is installed, used, unused.
define({
  id: "programs",
  page: "programs",
  look: async () => {
    const list = await call("pcmap_programs", { fresh: false });
    const idle = list.filter((p) => unused(p, now()));
    const big = [...list].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)).slice(0, 8);
    return [
      `Programs on this computer: ${list.length}, ${GB(list.reduce((a, p) => a + (p.bytes ?? 0), 0))} together.`,
      `- Biggest: ${big.map((p) => `${p.name} ${p.bytes ? GB(p.bytes) : "?"}${p.lastUsed ? `, last used ${Math.round((now() - p.lastUsed) / DAY)} days ago` : ", never seen used"}`).join("; ")}`,
      `- Not used for a month: ${idle.length} (${GB(idle.reduce((a, p) => a + (p.bytes ?? 0), 0))}): ${idle.slice(0, 10).map((p) => p.name).join(", ")}`,
      `- Start with Windows: ${list.filter((p) => p.autostart.length).map((p) => p.name).join(", ") || "none"}`,
      `- Crashed in 30 days: ${list.filter((p) => p.crashes).map((p) => `${p.name} (${p.crashes})`).join(", ") || "none"}`,
    ].join("\n");
  },
  insights: async () => {
    const list = await call("pcmap_programs", { fresh: false });
    const idle = list.filter((p) => unused(p, now()));
    const bytes = idle.reduce((a, p) => a + (p.bytes ?? 0), 0);
    return bytes > 10 * 1_073_741_824 ? [{ id: "programs.idle", section: "programs", weight: 22, tone: "info", title: t("insight.idle.title", { count: idle.length, size: GB(bytes) }), text: t("insight.idle.text"), page: "programs" }] : [];
  },
  actions: [
    {
      id: "program.uninstall",
      description: "Start a program's own uninstaller (cannot be undone by DelphEye).",
      params: { name: { type: "string", description: "the program's name" } },
      required: ["name"],
      plan: async (a) => {
        const list = await call("pcmap_programs", { fresh: false });
        const p = match(list.filter((x) => x.canUninstall), String(a.name ?? ""), (x) => [x.name, ...x.exes]);
        if (!p) throw new Error(t("act.programNotFound", { name: a.name }));
        return { title: t("act.uninstall", { name: p.name }), lines: [p.bytes ? t("act.frees", { size: GB(p.bytes) }) : ""].filter(Boolean), warn: t("act.noUndo") };
      },
      run: async (a) => {
        const list = await call("pcmap_programs", { fresh: false });
        const p = match(list.filter((x) => x.canUninstall), String(a.name ?? ""), (x) => [x.name, ...x.exes]);
        if (!p) throw new Error(t("act.programNotFound", { name: a.name }));
        await call("pcmap_uninstall", { key: p.key });
        return null;
      },
    },
  ],
});

// The single stream of events: what happened, from every source, in order.
define({
  id: "events",
  look: async () => {
    const items = await call("events_list", { from: Math.floor(now() - DAY), limit: 40 });
    if (!items.length) return "Nothing happened on this computer in the last day.";
    const ago = (at: number) => (now() - at < 3600 ? `${Math.max(1, Math.round((now() - at) / 60))} min ago` : `${Math.round((now() - at) / 3600)} h ago`);
    return ["What happened in the last day (newest first):", ...items.slice(0, 30).map((e) => `- ${ago(e.at)}: ${e.titleEn ?? `${e.source} ${e.kind}`}${e.name ? ` — ${e.name}` : ""}${e.level !== "info" ? ` (${e.level})` : ""}`)].join("\n");
  },
  insights: async () => {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const items = await call("events_list", { from: Math.floor(midnight.getTime() / 1000), limit: 200 });
    const crashes = items.filter((e) => e.source === "timeline" && ["crash", "appcrash", "hang"].includes(e.kind));
    if (!crashes.length) return [];
    const bsod = crashes.some((e) => e.kind === "crash");
    return [{ id: "events.crashes", section: "events", weight: bsod ? 80 : 40, tone: bsod ? "bad" : "warn", title: t(bsod ? "insight.bsod.title" : "insight.crashes.title", { count: crashes.length, name: crashes[0].name }), text: t("insight.crashes.text"), page: "timeline" }];
  },
});

// Before and after: what DelphEye's changes did.
define({
  id: "effects",
  page: "journal",
  insights: async () => {
    const list = await call("effects_list", { days: 14 });
    const e = list.find((x) => x.verdict === "better" || x.verdict === "worse");
    if (!e || e.before === null || e.after === null) return [];
    const diff = e.metric === "boot" ? `${Math.abs((e.before - e.after) / 1000).toFixed(1)} ${i18n.language.startsWith("uk") ? "с" : "s"}` : e.metric === "idleRam" ? `${Math.abs(e.before - e.after).toFixed(0)}%` : GB(e.before);
    return [{ id: `effects.${e.id}`, section: "effects", weight: e.verdict === "worse" ? 45 : 20, tone: e.verdict === "worse" ? "warn" : "good", title: t(`insight.effect.${e.metric}.${e.verdict}`, { diff }), text: t("insight.effect.text"), page: "journal" }];
  },
});

// The moment: space, heat, unread alerts, what can be cleaned. Read from what the app already holds.
define({
  id: "moment",
  insights: async () => {
    const out: Insight[] = [];
    const m = useMetrics.getState().current;
    const sys = m?.disks.find((d) => /^c:/i.test(d.mount)) ?? m?.disks[0];
    if (sys && sys.total > 0) {
      // Little space is little in gigabytes, not in percent: 140 GB free on a big drive is plenty.
      const pct = (sys.available / sys.total) * 100;
      const gb = sys.available / 1_073_741_824;
      const bad = gb < 8 || pct < 3;
      if (bad || gb < 20 || pct < 5) out.push({ id: "disk.low", section: "disk", weight: bad ? 88 : 55, tone: bad ? "bad" : "warn", title: t("insight.disk.title", { drive: sys.mount.replace(/\\$/, ""), free: GB(sys.available) }), text: t("insight.disk.text"), page: "disk" });
    }
    const th = useMonitor.getState().frame?.throttle;
    if (th?.state === "thermal" || (th?.temp ?? 0) >= 92) out.push({ id: "heat", section: "health", weight: 58, tone: "warn", title: t("insight.heat.title", { temp: Math.round(th?.temp ?? 0) }), text: t("insight.heat.text"), page: "monitoring" });
    const alerts = useWatcher.getState().alerts;
    const n = unread(alerts);
    if (n) out.push({ id: "watcher.unread", section: "watcher", weight: Math.min(60, 30 + n * 3) + (alerts.some((a) => !a.read && a.level === "risk") ? 15 : 0), tone: alerts.some((a) => !a.read && a.level === "risk") ? "bad" : "warn", title: t("insight.alerts.title", { count: n }), text: t("insight.alerts.text"), page: "watcher" });
    const report = useCleanup.getState().report;
    const free = report?.categories.filter(isVisible).reduce((a, c) => a + c.bytes, 0) ?? 0;
    if (free > 2 * 1_073_741_824) out.push({ id: "cleanup", section: "cleanup", weight: 24, tone: "info", title: t("insight.cleanup.title", { size: GB(free) }), text: t("insight.cleanup.text"), page: "cleanup" });
    return out;
  },
});
