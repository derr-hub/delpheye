import { invoke } from "@tauri-apps/api/core";
import i18n from "../i18n";
import { advice, investigate, type Finding, type Maker } from "./investigate";
import type { Deep, Run } from "./levels";
import type { Reading, TimelineEvent } from "./timeline";

/**
 * The time machine answering in plain words: why it was hot at a given moment, why a program or game went
 * down, what happened over a day or a week. Used by the simple time machine and by the Eye, so both say
 * the same thing. Everything comes from what the recorder stored; nothing is guessed when data is missing.
 */

export type Tone = "ok" | "warn" | "bad" | "info";
export interface Story {
  tone: Tone;
  sentence: string;
  facts: { label: string; value: string }[];
  /** What to try, in words. */
  todo?: string[];
}

const t = (k: string, v?: Record<string, unknown>) => i18n.t(`past.${k}`, v ?? {}) as string;
const DAY = 86_400;
export const nowS = () => Math.floor(Date.now() / 1000);
const readings = (from: number, to: number, step: number) => invoke<Reading[]>("timeline_readings", { from, to, step }).catch(() => [] as Reading[]);
const events = (from: number, to: number) => invoke<Omit<TimelineEvent, "id">[]>("timeline_events", { from, to }).then((l) => l.map((e, i) => ({ ...e, id: `p${i}` }) as TimelineEvent).sort((a, b) => a.t - b.t)).catch(() => [] as TimelineEvent[]);
const time = (s: number) => new Date(s * 1000).toLocaleTimeString(i18n.language.startsWith("en") ? "en-GB" : "uk-UA", { hour: "2-digit", minute: "2-digit" });
const day = (s: number) => {
  const d = new Date(s * 1000);
  const today = new Date();
  const y = new Date(Date.now() - DAY * 1000);
  if (d.toDateString() === today.toDateString()) return t("today");
  if (d.toDateString() === y.toDateString()) return t("yesterday");
  return d.toLocaleDateString(i18n.language.startsWith("en") ? "en-GB" : "uk-UA", { day: "numeric", month: "long" });
};
export const moment = (s: number) => `${day(s)}, ${time(s)}`;

/** A stretch of time named in words: "15 хв тому", "годину тому", "вчора ввечері", "just now", "today". */
export function when(text: string, now = nowS()): { from: number; to: number } | null {
  const s = text.toLowerCase();
  const n = (m: RegExpMatchArray | null, i = 1) => (m ? (/^\d+$/.test(m[i]) ? Number(m[i]) : 1) : 0);
  const mins = s.match(/(\d+|пару|кілька|несколько|a few)?\s*(?:хв|хвилин\p{L}*|мин\p{L}*|min\p{L}*)\.?\s*(?:тому|назад|ago)/u);
  if (mins) {
    const k = /^\d+$/.test(mins[1] ?? "") ? Number(mins[1]) : 5;
    const at = now - k * 60;
    return { from: at - Math.max(5, k * 0.3) * 60, to: Math.min(now, at + Math.max(5, k * 0.3) * 60) };
  }
  const hours = s.match(/(\d+|годину|годинку|час|an?|one)?\s*(?:год\p{L}*|годину|час\p{L}*|hours?)\.?\s*(?:тому|назад|ago)/u);
  if (hours) {
    const k = n(hours) || 1;
    const at = now - k * 3600;
    return { from: at - 1800, to: Math.min(now, at + 1800) };
  }
  if (/щойно|тільки що|только что|just now|зараз|сейчас|right now/u.test(s)) return { from: now - 15 * 60, to: now };
  const part = (base: number): { from: number; to: number } => {
    if (/вранці|зранку|утром|morning/u.test(s)) return { from: base + 6 * 3600, to: base + 12 * 3600 };
    if (/вдень|днем|днём|afternoon/u.test(s)) return { from: base + 12 * 3600, to: base + 18 * 3600 };
    if (/ввечері|увечері|вечером|evening|tonight/u.test(s)) return { from: base + 18 * 3600, to: base + 24 * 3600 };
    if (/вночі|уночі|ночью|night/u.test(s)) return { from: base, to: base + 6 * 3600 };
    return { from: base, to: base + DAY };
  };
  const midnight = Math.floor(new Date(new Date().toDateString()).getTime() / 1000);
  if (/позавчора|позавчера|day before yesterday/u.test(s)) return part(midnight - 2 * DAY);
  if (/вчора|вчера|yesterday/u.test(s)) return part(midnight - DAY);
  if (/сьогодні|сегодня|today/u.test(s)) {
    const p = part(midnight);
    return { from: p.from, to: Math.min(now, p.to) };
  }
  // "What happened at night?" with no day named: the last night, 22:00 to 7:00 (not the whole day).
  if (/вночі|уночі|ночью|ночь|за ніч|night/u.test(s)) {
    const start = now - midnight < 7 * 3600 ? midnight - 2 * 3600 : midnight - 2 * 3600 + (now - midnight >= 22 * 3600 ? DAY : 0);
    return { from: start, to: Math.min(now, start + 9 * 3600) };
  }
  if (/тиждень|неділ|недел|week/u.test(s)) return { from: now - 7 * DAY, to: now };
  return null;
}

// ───────────────────────── heat ─────────────────────────

const temp = (r: Reading) => r.cpuTempMax ?? r.cpuTemp;

/** Why it was hot (or that it was not), over a stretch of time; the last three hours when none is named. */
export async function heatStory(range?: { from: number; to: number; at?: number } | null): Promise<Story> {
  const now = nowS();
  const { from, to } = range ?? { from: now - 3 * 3600, to: now };
  const rs = (await readings(from, to, 60)).filter((r) => temp(r) !== null);
  const at = range?.at;
  if (!rs.length) return { tone: "info", sentence: t("heat.none", { from: moment(from), to: time(to) }), facts: [] };
  // About one alert: the reading at its moment (the hottest within two minutes of it), not the day's peak.
  const close = at !== undefined ? rs.filter((r) => Math.abs(r.t - at) <= 120) : [];
  const peak = (close.length ? close : rs).reduce((a, b) => ((temp(b) ?? 0) > (temp(a) ?? 0) ? b : a));
  const top = Math.round(temp(peak) ?? 0);
  const hotMin = rs.filter((r) => r.hot > 0).length;
  // Who ran during the hot minutes: the most frequent busiest program near the peak.
  const near = rs.filter((r) => (temp(r) ?? 0) >= top - 5);
  const count = new Map<string, number>();
  for (const r of near) if (r.top) count.set(r.top, (count.get(r.top) ?? 0) + 1);
  const who = ([...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? peak.top ?? "").replace(/\.exe$/i, "");
  const cpu = Math.round(peak.cpu ?? 0);
  const gpu = Math.round(peak.gpu ?? 0);
  const facts = [
    { label: t("f.peak"), value: `${top} °C` },
    { label: t("f.when"), value: moment(peak.t) },
    { label: t("f.cpu"), value: `${cpu}%` },
    ...(peak.gpu !== null ? [{ label: t("f.gpu"), value: `${gpu}%` }] : []),
    ...(who ? [{ label: t("f.program"), value: who }] : []),
    ...(hotMin ? [{ label: t("f.throttled"), value: t("minutes", { count: hotMin }) }] : []),
  ];
  if (top < 80) return { tone: "ok", sentence: t("heat.cool", { temp: top, at: moment(peak.t) }), facts };
  // The graphics card's work belongs to what was on screen, not to the program busiest on the processor.
  let front = "";
  if (gpu >= 60) {
    const runs = await invoke<Run[]>("timeline_runs", { from: peak.t - 120, to: peak.t + 60 }).catch(() => [] as Run[]);
    const at = (r: Run) => r.spans?.some(([a, b]) => a <= peak.t && b >= peak.t - 60);
    const pick = runs.find((r) => r.game && (at(r) || (r.start <= peak.t && r.end >= peak.t))) ?? runs.find(at);
    front = (pick?.title || pick?.name || "").replace(/\.exe$/i, "");
  }
  const why = cpu >= 60 ? t("heat.byCpu", { who: who || t("someProgram"), cpu }) : gpu >= 60 ? t("heat.byGpu", { gpu, who: front || who || t("someProgram") }) : t("heat.byCooling", { cpu });
  const slowed = hotMin ? ` ${t("heat.slowed", { count: hotMin })}` : "";
  const todo = cpu < 60 && gpu < 60 ? [t("todo.cooling")] : top >= 90 ? [t("todo.cooling"), t("todo.heavy", { who: (gpu >= 60 && front) || who || t("someProgram") })] : [];
  return { tone: top >= 92 || hotMin ? "bad" : "warn", sentence: `${t("heat.was", { temp: top, at: moment(peak.t) })} ${why}${slowed}`, facts, todo };
}

// ───────────────────────── crashes ─────────────────────────

const PROBLEM = ["appcrash", "hang", "crash"] as const;
const norm = (s: string) => s.toLowerCase().replace(/\.exe$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The latest crash or hang matching a name (a program or a game title), or the latest of any when no name. */
async function findProblem(hint: string, now: number, id?: string): Promise<{ e: TimelineEvent; title: string } | null> {
  const recent = (await events(now - 14 * DAY, now)).filter((e) => (PROBLEM as readonly string[]).includes(e.kind));
  if (!recent.length) return null;
  const runs = await invoke<Run[]>("timeline_runs", { from: now - 14 * DAY, to: now }).catch(() => [] as Run[]);
  const titleOf = new Map<string, string>();
  for (const r of runs) if (r.title) titleOf.set(r.name.toLowerCase(), r.title);
  const label = (e: TimelineEvent) => (e.kind === "crash" ? t("system") : titleOf.get(e.name.toLowerCase()) ?? e.name.replace(/\.exe$/i, ""));
  const GAME = /^(гра|гру|гри|грі|ігри|ігор|игра|игру|игры|игр|game|games)$/u;
  const h = norm(hint);
  const words = h.split(" ").filter((w) => w.length >= 3 && !GAME.test(w));
  const game = h.split(" ").some((w) => GAME.test(w));
  const fits = (e: TimelineEvent) => {
    if (!words.length) return true;
    const hay = norm(`${e.name} ${e.was ?? ""} ${titleOf.get(e.name.toLowerCase()) ?? ""}`);
    return words.some((w) => hay.includes(w));
  };
  const isGame = (e: TimelineEvent) => e.kind !== "crash" && runs.some((r) => r.name.toLowerCase() === e.name.toLowerCase() && r.game);
  // "The game crashed" without a name: only programs the time machine knows as games.
  const pool = words.length ? recent.filter(fits) : game ? recent.filter(isGame) : recent;
  // A row's own "Why?" asks about that very event, not the latest one like it.
  const e = (id !== undefined && recent.find((x) => x.id === id)) || pool[pool.length - 1];
  return e ? { e, title: label(e) } : null;
}

const CONDITION_WORDS: Record<string, string> = { hot: "cond.hot", ram: "cond.ram", commit: "cond.ram", gpu: "cond.gpu", samePlace: "cond.samePlace", chain: "cond.chain", together: "cond.together", afterWake: "cond.afterWake", onBattery: "cond.onBattery", normal: "cond.normal", hour: "cond.hour", program: "cond.program" };

/** Why a program, a game or Windows went down, in words, with the facts behind it. */
export async function crashStory(hint = "", id?: string): Promise<Story> {
  const now = nowS();
  const found = await findProblem(hint, now, id);
  const gameAsked = norm(hint).split(" ").some((w) => /^(гра|гру|гри|грі|ігри|ігор|игра|игру|игры|игр|game|games)$/u.test(w)) && !norm(hint).split(" ").some((w) => w.length >= 3 && !/^(гра|гру|гри|грі|ігри|ігор|игра|игру|игры|игр|game|games)$/u.test(w));
  if (!found) return { tone: "ok", sentence: hint.trim() && !gameAsked ? t("crash.noneNamed", { name: hint.trim() }) : gameAsked ? t("crash.noGames") : t("crash.none"), facts: [] };
  const { e, title } = found;
  const all = await events(now - 120 * DAY, now);
  const f: Finding = await investigate(e, all.length ? all : [e], {
    readings,
    maker: (path) => invoke<Maker | null>("timeline_module", { path }).catch(() => null),
    runs: (a, b) => invoke<Run[]>("timeline_runs", { from: a, to: b }).catch(() => [] as Run[]),
    deep: (a, b) => invoke<Deep[]>("timeline_deep", { from: a, to: b }).catch(() => [] as Deep[]),
    now,
  });
  const what = e.kind === "hang" ? t("crash.hung", { name: title, at: moment(e.t) }) : e.kind === "crash" ? t("crash.system", { at: moment(e.t), how: i18n.t(`monitor.verdict.cause.${(e.now ?? "").split("|")[0] || "unknown"}.title`, { defaultValue: t("crash.unknownHow") }) }) : t("crash.fell", { name: title, at: moment(e.t) });
  const parts: string[] = [];
  const top = f.suspects[0];
  if (top && top.level !== "timing") parts.push(top.cause.e.kind === "alert" ? t(`crash.heatBefore.${top.level}`, { temp: top.cause.e.now ?? "" }) : t(`crash.suspect.${top.level}`, { kind: t(`kind.${top.cause.e.kind}`, { defaultValue: top.cause.e.kind }), name: top.cause.e.name }));
  for (const c of f.conditions) {
    const key = CONDITION_WORDS[c.id];
    if (key && !(c.id === "normal" && parts.length)) parts.push(t(key, { ...(c.values ?? {}) }));
    if (parts.length >= 3) break;
  }
  if (f.maker?.exists && !f.maker.windows && f.maker.company && !parts.length) parts.push(t("cond.maker", { company: f.maker.company }));
  if (!parts.length) parts.push(f.siblings <= 2 ? t("crash.tooFew") : t("crash.noPattern"));
  const facts = [
    { label: t("f.when"), value: moment(e.t) },
    { label: t("f.times"), value: t("times", { count: f.siblings }) },
    ...(f.siblings > 1 ? [{ label: t("f.first"), value: moment(f.first) }] : []),
    ...(e.kind === "appcrash" && e.now ? [{ label: t("f.module"), value: e.now }] : []),
  ];
  const todo = advice(e, f).map((k) => i18n.t(`timeline.search.advice.${k}`, { defaultValue: "" }) as string).filter(Boolean).slice(0, 2);
  const tone: Tone = e.kind === "crash" || f.siblings >= 3 ? "bad" : "warn";
  return { tone, sentence: `${what} ${parts.join(" ")}`.trim(), facts, todo };
}

// ───────────────────────── a day, a week ─────────────────────────

/** What happened over a stretch: problems first, then what changed; "all calm" when nothing did. */
export async function summary(range?: { from: number; to: number } | null): Promise<Story> {
  const now = nowS();
  const { from, to } = range ?? { from: now - DAY, to: now };
  const [ev, rs, runs] = await Promise.all([events(from, to), readings(from, to, 300), invoke<Run[]>("timeline_runs", { from, to }).catch(() => [] as Run[])]);
  const title = new Map(runs.filter((r) => r.title).map((r) => [r.name.toLowerCase(), r.title as string]));
  const n = (k: string) => ev.filter((e) => e.kind === k).length;
  const crashes = ev.filter((e) => e.kind === "appcrash" || e.kind === "hang");
  const names = [...new Set(crashes.map((e) => title.get(e.name.toLowerCase()) ?? e.name.replace(/\.exe$/i, "")))].slice(0, 3).join(", ");
  const heat = ev.filter((e) => e.kind === "alert").length;
  const peak = Math.round(Math.max(0, ...rs.map((r) => temp(r) ?? 0)));
  const installed = ev.filter((e) => (e.kind === "program" && e.action === "added") || e.kind === "update" || e.kind === "driver").length;
  const bits: string[] = [];
  if (n("crash")) bits.push(t("sum.system", { count: n("crash") }));
  if (crashes.length) bits.push(t("sum.apps", { count: crashes.length, names }));
  if (heat) bits.push(t("sum.heat", { count: heat }));
  if (installed) bits.push(t("sum.installed", { count: installed }));
  const facts = [
    { label: t("f.recorded"), value: t("minutes", { count: rs.length * 5 }) },
    ...(peak ? [{ label: t("f.peak"), value: `${peak} °C` }] : []),
    { label: t("f.events"), value: String(ev.length) },
  ];
  if (!rs.length && !ev.length) return { tone: "info", sentence: t("sum.noData"), facts: [] };
  return { tone: n("crash") ? "bad" : crashes.length || heat ? "warn" : "ok", sentence: bits.length ? t("sum.some", { list: bits.join(", ") }) : t("sum.calm"), facts };
}
