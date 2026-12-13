import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { useMetrics } from "./metrics";
import { useMonitor } from "./monitor";
import { when as pastWhen } from "./past";

/**
 * The Eye's mind. In simple mode it understands common requests by itself, with no model and nothing sent
 * anywhere. In advanced mode a language model reads the request: the person's own service (Claude, GPT,
 * Gemini, DeepSeek) or the local Qwen3. Either way the Eye only reads by itself; anything that changes the
 * computer is shown as a plan and done after the person says yes.
 */
export type Provider = "claude" | "gpt" | "gemini" | "deepseek";
export type Brain = "api" | "local";
export interface Settings {
  mode: "simple" | "advanced";
  brain: Brain;
  provider: Provider;
  model: string;
  /** May the Eye keep notes about this computer and its person (off unless turned on). */
  memory: boolean;
  memoryMb: 10 | 25 | 50;
  /** Minutes of quiet before the local model is unloaded; 0 keeps it loaded. */
  idleMin: 0 | 5 | 15 | 30;
}
export interface Place {
  name: string;
  path: string;
  source: string;
  kind: "game" | "program" | "mods" | "saves" | "config";
}
export interface Context {
  folder: string | null;
  selected: string[];
  desktop: string | null;
  documents: string | null;
  elevated: boolean;
}
export interface Move {
  from: string;
  to: string;
  group: string;
}
export type Tone = "ok" | "warn" | "bad" | "info";

/** What the Eye says or proposes, drawn as a card. */
export type Card =
  | { kind: "answer"; title?: string; sentence: string; tone: Tone; facts?: { label: string; value: string }[]; todo?: string[] }
  | { kind: "places"; sentence: string; places: Place[] }
  | { kind: "mkdirs"; base: string; folders: string[]; state: "plan" | "done" | "cancelled"; undo?: number }
  | { kind: "desktop"; moves: Move[]; state: "plan" | "done" | "cancelled"; undo?: number }
  | { kind: "run"; path: string; admin: boolean; state: "plan" | "done" | "cancelled" }
  /** One of a section's actions (see sections.ts): planned in plain words, confirmed, and taken back by `undo`. */
  | { kind: "act"; action: string; args: Record<string, unknown>; title: string; lines: string[]; warn?: string; undoable: boolean; state: "plan" | "done" | "cancelled"; undo?: string }
  | { kind: "help" }
  | { kind: "error"; sentence: string };

export interface Turn {
  id: number;
  who: "me" | "eye";
  text?: string;
  card?: Card;
}

const KEY = "delpheye.eye";
const load = (): Settings => {
  const base: Settings = { mode: "simple", brain: "api", provider: "claude", model: "", memory: false, memoryMb: 10, idleMin: 15 };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return base;
  }
};

interface State {
  open: boolean;
  settings: Settings;
  turns: Turn[];
  busy: boolean;
  /** What the Eye is waiting for right now, shown instead of "Thinking…" (the local model's cold start). */
  phase?: "starting" | null;
  /** The skill the Eye is looking at now (shown while it thinks). */
  looking?: string | null;
  /** A report ("while you were away") the person has not opened yet: the Eye in the title bar shows a dot. */
  unread?: boolean;
  /** For the advanced mind: the conversation as the model sees it. */
  history: { role: string; content: string; call?: string; calls?: { id: string; name: string; args: unknown }[] }[];
}
export const useEye = create<State>(() => ({ open: false, settings: load(), turns: [], busy: false, history: [] }));

let next = 1;
export const say = (t: Omit<Turn, "id">) => useEye.setState((s) => ({ turns: [...s.turns, { ...t, id: next++ }] }));
export const patch = (id: number, card: Card) => useEye.setState((s) => ({ turns: s.turns.map((x) => (x.id === id ? { ...x, card } : x)) }));
export const openEye = (open = true) => useEye.setState(open ? { open, unread: false } : { open });
/** The brain the Eye uses, told to DelphEye's core too: the Eye on the phone answers with the same one. */
function mirror(s: Settings) {
  Promise.resolve()
    .then(() => invoke("settings_set", { key: "eye_brain", value: JSON.stringify({ mode: s.mode, brain: s.brain, provider: s.provider, model: s.model }) }))
    .catch(() => {});
}
mirror(useEye.getState().settings);

export function saveSettings(p: Partial<Settings>) {
  const settings = { ...useEye.getState().settings, ...p };
  useEye.setState({ settings });
  mirror(settings);
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* this session only */
  }
}

// ───────────────────────── simple mode: understanding by itself ─────────────────────────

export type Intent =
  | { type: "mods"; query: string }
  | { type: "find"; query: string }
  | { type: "mkdirs"; folders: string[] }
  | { type: "run"; admin: boolean }
  | { type: "desktop" }
  | { type: "slow" }
  | { type: "memory" }
  | { type: "disk" }
  | { type: "hot" }
  /** About the past, from the time machine: heat at a moment, a crash, what happened. */
  | { type: "pastHeat"; text: string }
  | { type: "pastCrash"; query: string }
  | { type: "pastSummary"; text: string }
  | { type: "help" }
  | { type: "unknown" };

const clean = (s: string) => s.replace(/[«»"'“”„]/g, "").replace(/\s+/g, " ").trim();
/** Word edges that work for Cyrillic too (JavaScript's \b only knows Latin letters). */
const L = "[\\p{L}\\p{N}_]";
const word = (alts: string) => new RegExp(`(?<!${L})(?:${alts})(?!${L})`, "iu");
const list = (s: string) =>
  s
    .split(new RegExp(`\\s*(?:,|;|(?<!${L})(?:і|та|й|и|and)(?!${L}))\\s*`, "iu"))
    .map((x) => clean(x).replace(/[.!?]+$/, ""))
    .filter((x) => x && x.length <= 60);

/**
 * "Створи папку Моди з підпапками Карти, Скіни, а в Карти — Великі, Малі" → Моди/Карти/Великі, Моди/Карти/Малі,
 * Моди/Скіни. Also "Mods/Maps, Mods/Skins" written as paths.
 */
export function folderTree(text: string): string[] {
  const t = clean(text);
  const paths = [...t.matchAll(/[\p{L}\p{N}_.-]+(?:[\\/][\p{L}\p{N}_.-]+)+/gu)].map((m) => m[0].replace(/\\/g, "/"));
  if (paths.length) return [...new Set(paths)];
  const stop = "(?=\\s+(?:з|із|зі|с|со|with|в якій|де|у якій|в которой|где)\\s|[,:;.]|$)";
  const root = (t.match(new RegExp(`(?:пап(?:ку|ки|ка|ок)|folder)\\s+(?:для\\s+|for\\s+)?(\\S+(?:\\s+\\S+)??)${stop}`, "iu"))?.[1] ?? "").trim();
  const kidsAt = t.search(/(?:під|под)\s?пап\p{L}*|sub\s?folders?/iu);
  const tail = kidsAt >= 0 ? t.slice(kidsAt).replace(/^((?:під|под)\s?пап\p{L}*|sub\s?folders?)\s*:?\s*/iu, "") : "";
  // "…, а в Карти — Великі, Малі": what goes inside one of the subfolders.
  const inner = new RegExp(`[,;.]?\\s*(?:а\\s+|and\\s+)?(?:в|у|in)\\s+(\\S+)\\s*(?:[—–:-]|є|будуть|має)\\s*`, "iu");
  const parts = tail.split(inner);
  const subs = list(parts[0] ?? "");
  const nested = new Map<string, string[]>();
  for (let i = 1; i + 1 < parts.length; i += 2) nested.set(parts[i].toLowerCase(), list(parts[i + 1]));
  const out: string[] = [];
  const prefix = root ? `${root}/` : "";
  if (root && !subs.length) out.push(root);
  for (const s of subs) {
    const kids = nested.get(s.toLowerCase());
    if (kids?.length) for (const k of kids) out.push(`${prefix}${s}/${k}`);
    else out.push(`${prefix}${s}`);
  }
  return [...new Set(out)];
}

/** What a request is about, from its words. Ukrainian, English and Russian phrasings. */
export function understand(text: string): Intent {
  const t = text.toLowerCase();
  const has = (alts: string) => word(alts).test(t);
  const any = (re: RegExp) => re.test(t);
  const strip = (alts: string) =>
    clean(text.replace(new RegExp(`(?<!${L})(?:${alts})(?!${L})`, "giu"), " "))
      .replace(/^[,.:\s-]+|[,.:?!\s-]+$/g, "")
      .trim();
  const FIND = "знайди|найди|відкрий|открой|покажи|де|где|лежать|лежат|лежить|лежит|знаходяться|находятся|знаходиться|находится|мої|мои|мені|мне|find|open|show|where|are|is|the|my|for|from|of|від|для|гри|игры|гру|игру|ігри|ігор|игр|games|game|програми|программы|програму|программу|папку|папка|папки|файли|файлы|файл";
  if (any(/пап(ку|ки|ок)|folder|підпап|subfolder/iu) && has("створи|зроби|створити|зробити|make|create|создай|сделай")) return { type: "mkdirs", folders: folderTree(text) };
  if (any(/робоч\p{L}* ст[оі]л|desktop|ярлик|іконк|иконк|значк/iu) && any(/впоряд|структур|розклад|розсорт|сорт|упоряд|organi|sort|tidy|прибер|групу/iu)) return { type: "desktop" };
  // The past: the time machine answers.
  const crashed = /вилеті|вилета|виліт|вылет|крашн|краш|впал[аои]|упал[аои]?|завис|закрил\p{L}* сам|crash|froze|hung|closed by itself/iu;
  if (any(crashed)) {
    const q = strip(`чому|почему|why|did|was|the|my|в мене|у мене|у меня|мені|мне|вилетіла|вилетів|вилетіло|вилетила|вилетили|вылетела|вылетел|вылетело|крашнулась|крашнувся|крашнулася|крашнулся|впала|впав|упала|упал|зависла|завис|зависло|закрилась|закрилася|сама|сам|crashed|crash|froze|hung|програма|программа|program|додаток|приложение|app|щойно|только что|недавно|вчора|вчера|сьогодні|сегодня|yesterday|today|just|now|тому|назад|ago|хв|хвилин|минут|min|годину|час|hour`);
    return { type: "pastCrash", query: q };
  }
  if (any(/що (сталося|відбувалося|було)|что (случилось|произошло|было|происходило)|what happened|що нового сталося/iu)) return { type: "pastSummary", text };
  const heatWord = /гріл|грів|гріє|нагр|грел|греет|перегр|температур|гаряч|горяч|hot|heat|temperature/iu;
  if (any(heatWord) && (any(/гріл[оа]с|грівся|нагрівся|грелс|грелось|нагрелс|was hot|got hot|overheated|heated up/iu) || pastWhen(text) !== null)) return { type: "pastHeat", text };
  if (has("запусти|запусть|виконай|выполни|run|execute|start")) return { type: "run", admin: any(/адмін|админ|admin/iu) };
  if (has("моди|мод|модів|моды|модов|mods|mod|воркшоп|workshop")) return { type: "mods", query: strip(`моди|мод|модів|моды|модов|mods|mod|воркшоп|workshop|${FIND}`) };
  if (has("знайди|найди|відкрий|открой|покажи|find|open|show") || any(/(де|где) (лежить|лежит|лежать|лежат|знаходиться|находится|знаходяться|находятся)|where (is|are)/iu)) {
    const q = strip(FIND);
    if (q) return { type: "find", query: q };
  }
  if (any(/гальм|тормоз|повільн|медлен|лаг|slow|lag/iu)) return { type: "slow" };
  if (any(/гріє|греет|перегр|температур|гаряч|hot|temperature|overheat/iu)) return { type: "hot" };
  if (any(/пам'?ят|памят|memory|озп|оперативк|оперативн|оперативу/iu) || has("ram")) return { type: "memory" };
  if (any(/місц|места|диск|space|disk|storage/iu)) return { type: "disk" };
  if (any(/вмієш|умеешь|what can you|^допомога$|^help$|^\?$/iu)) return { type: "help" };
  return { type: "unknown" };
}

/** Facts about now, from what DelphEye already watches: no new look needed. */
export function facts() {
  const m = useMetrics.getState().current;
  const th = useMonitor.getState().frame?.throttle;
  const disk = m ? [...m.disks].sort((a, b) => a.available / Math.max(1, a.total) - b.available / Math.max(1, b.total))[0] : null;
  return {
    cpu: m ? Math.round(m.cpuUsage) : null,
    mem: m ? Math.round((m.memUsed / Math.max(1, m.memTotal)) * 100) : null,
    memUsed: m?.memUsed ?? 0,
    memTotal: m?.memTotal ?? 0,
    temp: th?.temp ? Math.round(th.temp) : null,
    thermal: th?.state === "thermal",
    top: m?.topProcesses ?? [],
    disk: disk ? { mount: disk.mount.replace(/\\$/, ""), free: disk.available, total: disk.total } : null,
  };
}

export const context = () => invoke<Context>("eye_context");
/** Programs the time machine saw running in the last half year, as [name, folder]. */
async function seen(): Promise<[string, string][]> {
  const now = Math.floor(Date.now() / 1000);
  const runs = await invoke<{ name: string; exe: string; title: string | null }[]>("timeline_runs", { from: now - 180 * 86_400, to: now }).catch(() => []);
  // One name per folder: the program whose exe is named like its folder wins over a trainer or a launcher beside it.
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const out = new Map<string, [string, string, number]>();
  for (const r of runs) {
    const cut = r.exe.lastIndexOf("\\");
    const dir = r.exe.slice(0, cut);
    if (!dir) continue;
    const folder = norm(dir.slice(dir.lastIndexOf("\\") + 1));
    const stem = norm(r.exe.slice(cut + 1).replace(/\.exe$/i, ""));
    const fit = stem === folder ? 3 : folder && stem && (stem.includes(folder) || folder.includes(stem)) ? 2 : /trainer|launcher|crash|helper|updater|setup/i.test(stem) ? 0 : 1;
    const name = (r.title || r.name).replace(/\.exe$/i, "");
    const had = out.get(dir.toLowerCase());
    if (!had || fit > had[2]) out.set(dir.toLowerCase(), [name, dir, fit]);
  }
  return [...out.values()].map(([n, d]): [string, string] => [n, d]);
}
export const findPlaces = async (query: string, mods: boolean) => invoke<Place[]>("eye_find", { query, mods, seen: await seen() });
export const openPath = (path: string) => invoke("eye_open", { path });
