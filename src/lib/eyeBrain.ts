import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import i18n from "../i18n";
import { crashStory, heatStory, summary, when, type Story } from "./past";
import { context, facts, findPlaces, patch, say, understand, useEye, type Card, type Move } from "./eye";
import { action, actionsText, type Args } from "./sections";
import "./games";
import "./space";

const t = (k: string, v?: Record<string, unknown>) => i18n.t(`eye.${k}`, v ?? {}) as string;
const gb = (b: number) => `${(b / 1_073_741_824).toFixed(1)} ${i18n.language.startsWith("uk") ? "ГБ" : "GB"}`;

export interface Note {
  id: number;
  at: number;
  text: string;
}
export const memory = () => invoke<Note[]>("eye_memory").catch(() => [] as Note[]);

/** Answers from what DelphEye already measures. */
function stateCard(kind: "slow" | "hot" | "memory" | "disk"): Card {
  const f = facts();
  if (kind === "memory") {
    const top = f.top[0];
    return { kind: "answer", title: t("q.memory"), tone: (f.mem ?? 0) >= 90 ? "bad" : (f.mem ?? 0) >= 80 ? "warn" : "ok", sentence: top ? t("a.memory", { name: top.name.replace(/\.exe$/i, ""), size: gb(top.memory), count: top.count }) : t("a.unknown"), facts: [{ label: t("f.used"), value: `${f.mem}%` }, ...f.top.slice(1, 3).map((p) => ({ label: p.name.replace(/\.exe$/i, ""), value: gb(p.memory) }))] };
  }
  if (kind === "disk") {
    const d = f.disk;
    const pct = d ? Math.round((d.free / Math.max(1, d.total)) * 100) : 100;
    return { kind: "answer", title: t("q.disk"), tone: pct < 5 ? "bad" : pct < 15 ? "warn" : "ok", sentence: d ? t(pct < 15 ? "a.diskLow" : "a.diskOk", { drive: d.mount, free: gb(d.free), pct }) : t("a.unknown") };
  }
  const facts2 = [
    { label: t("f.cpu"), value: f.cpu === null ? "—" : `${f.cpu}%` },
    { label: t("f.memory"), value: f.mem === null ? "—" : `${f.mem}%` },
    ...(f.temp ? [{ label: t("f.temp"), value: `${f.temp} °C` }] : []),
  ];
  if (kind === "hot") {
    const tone = f.thermal || (f.temp ?? 0) >= 92 ? "bad" : (f.temp ?? 0) >= 85 ? "warn" : "ok";
    return { kind: "answer", title: t("q.hot"), tone, sentence: f.temp === null ? t("a.noTemp") : t(tone === "ok" ? "a.coolOk" : "a.hot", { temp: f.temp }), facts: facts2 };
  }
  const sentence = f.thermal ? t("a.slowHot", { temp: f.temp }) : (f.mem ?? 0) >= 90 ? t("a.slowMem", { name: f.top[0]?.name ?? "" }) : (f.cpu ?? 0) >= 60 ? t("a.slowCpu", { value: f.cpu }) : t("a.slowNone");
  return { kind: "answer", title: t("q.slow"), tone: f.thermal || (f.cpu ?? 0) >= 85 || (f.mem ?? 0) >= 90 ? "bad" : (f.cpu ?? 0) >= 60 || (f.mem ?? 0) >= 80 ? "warn" : "ok", sentence, facts: facts2 };
}

/** A time-machine answer as the Eye's card. */
function fromStory(s: Story, title: string): Card {
  return { kind: "answer", title, tone: s.tone, sentence: s.sentence, facts: s.facts, todo: s.todo };
}

const GROUPS = ["games", "browsers", "chat", "dev", "media", "docs", "tools", "other", "versions"];
const groupNames = () => Object.fromEntries(GROUPS.map((g) => [g, t(`group.${g}`)]));

async function simple(text: string) {
  const intent = understand(text);
  switch (intent.type) {
    case "slow":
    case "hot":
    case "memory":
    case "disk":
      return say({ who: "eye", card: stateCard(intent.type) });
    case "mods":
    case "find": {
      if (!intent.query) return say({ who: "eye", card: { kind: "answer", tone: "info", sentence: t(intent.type === "mods" ? "a.whichGame" : "a.whichProgram") } });
      const places = await findPlaces(intent.query, intent.type === "mods").catch(() => []);
      return say({ who: "eye", card: places.length ? { kind: "places", sentence: t(intent.type === "mods" ? "a.modsFound" : "a.found", { query: intent.query, n: places.length }), places } : { kind: "answer", tone: "warn", sentence: t("a.notFound", { query: intent.query }) } });
    }
    case "mkdirs": {
      const ctx = await context().catch(() => null);
      const base = ctx?.folder ?? ctx?.desktop ?? "";
      return say({ who: "eye", card: { kind: "mkdirs", base, folders: intent.folders.length ? intent.folders : [t("a.newFolder")], state: "plan" } });
    }
    case "desktop": {
      const moves = await invoke<Move[]>("eye_desktop_plan", { names: groupNames() }).catch(() => []);
      return say({ who: "eye", card: moves.length ? { kind: "desktop", moves, state: "plan" } : { kind: "answer", tone: "ok", sentence: t("a.desktopClean") } });
    }
    case "run": {
      const ctx = await context().catch(() => null);
      const path = ctx?.selected[0];
      return say({ who: "eye", card: path ? { kind: "run", path, admin: intent.admin, state: "plan" } : { kind: "answer", tone: "info", sentence: t("a.selectFirst") } });
    }
    case "pastHeat":
      return say({ who: "eye", card: fromStory(await heatStory(when(intent.text)), t("q.pastHeat")) });
    case "pastCrash":
      return say({ who: "eye", card: fromStory(await crashStory(intent.query), t("q.pastCrash")) });
    case "pastSummary":
      return say({ who: "eye", card: fromStory(await summary(when(intent.text)), t("q.pastSummary")) });
    case "help":
      return say({ who: "eye", card: { kind: "help" } });
    default:
      // Not one of the ready answers: the Eye's core picks what to look at (or what to do) by the question's words.
      return viaCore(text, false);
  }
}

// ───────────────────────── advanced: a language model with the Eye's tools ─────────────────────────

/** The language of a question: a small model drifts into English after an English system prompt unless told. */
function language(text: string): string {
  if (!/[а-яёіїєґ]/i.test(text)) return "English";
  if (/[іїєґ]/i.test(text)) return "Ukrainian";
  if (/[ыэъё]/i.test(text)) return "Russian";
  // Cyrillic without a telling letter: the interface language decides; Ukrainian unless it is Russian.
  return i18n.language.startsWith("ru") ? "Russian" : "Ukrainian";
}


async function waitLocal() {
  await invoke("eye_local_start");
  // A cold start reads 2.5 GB from disk: seconds on an SSD, up to a few minutes on a slow drive. The person
  // sees "Starting the local model…" meanwhile, not an error.
  try {
    // Up to ten minutes: the biggest model is 18 GB to read from disk.
    for (let i = 0; i < 600; i++) {
      try {
        const r = await fetch("http://127.0.0.1:18792/health");
        if (r.ok) return;
      } catch {
        /* not up yet */
      }
      if (i === 1) useEye.setState({ phase: "starting" });
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    useEye.setState({ phase: null });
  }
  throw new Error("slowstart");
}

let idle: number | undefined;
function touchLocal() {
  const min = useEye.getState().settings.idleMin;
  window.clearTimeout(idle);
  if (min > 0) idle = window.setTimeout(() => invoke("eye_local_stop").catch(() => {}), min * 60_000);
}

type Step = { kind: "looking"; skill: string } | { kind: "plan"; skill: string; card: Record<string, unknown> } | { kind: "answer"; text: string; evidence: string[]; via: string };

/** With a model: the Eye's core (Rust) thinks with its skills; its steps arrive as events while it works. */
const advanced = (text: string) => viaCore(text, true);

async function viaCore(text: string, model: boolean) {
  const s = useEye.getState().settings;
  if (model && s.brain === "local") {
    await waitLocal();
    touchLocal();
  }
  const history = useEye.getState().history.slice(-12);
  const un = await listen<Step>("eye-step", async (e) => {
    const step = e.payload;
    if (step.kind === "looking") useEye.setState({ looking: step.skill });
    else if (step.kind === "plan") {
      const c = step.card;
      // DelphEye's page actions are planned by the page that owns them.
      if (c.kind === "core-plan") {
        say({ who: "eye", card: { kind: "act", action: `core:${String(c.skill)}`, args: (c.args ?? {}) as Args, title: String(c.title ?? ""), lines: (c.lines as string[]) ?? [], warn: (c.warn as string | undefined) ?? undefined, undoable: false, state: "plan" } });
      } else if (c.kind === "act-plan") {
        const card = await planAct(String(c.action ?? ""), (c.args ?? {}) as Args).catch((err) => String(err instanceof Error ? err.message : err));
        say({ who: "eye", card: typeof card === "string" ? { kind: "error", sentence: card } : card });
      } else say({ who: "eye", card: c as unknown as Card });
    }
  });
  try {
    const step = await invoke<Step>("eye_think", { question: text, history, uk: language(text) === "Ukrainian", actions: actionsText() });
    if (step.kind === "answer" && step.text) say({ who: "eye", card: { kind: "answer", tone: "info", sentence: step.text } });
    const answer = step.kind === "answer" ? step.text : "";
    useEye.setState({ history: [...history, { role: "user", content: text }, { role: "assistant", content: answer }].slice(-20) });
  } finally {
    un();
    useEye.setState({ looking: null });
  }
}

/** One request from the person. */
export async function ask(text: string) {
  const q = text.trim();
  if (!q || useEye.getState().busy) return;
  say({ who: "me", text: q });
  useEye.setState({ busy: true });
  try {
    if (useEye.getState().settings.mode === "advanced") await advanced(q);
    else await simple(q);
  } catch (e) {
    const msg = String(e);
    say({ who: "eye", card: { kind: "error", sentence: msg.includes("nokey") ? t("e.nokey") : msg.includes("slowstart") ? t("e.slowStart") : msg.includes("noserver") || msg.includes("nomodel") ? t("e.local") : t("e.other", { msg: msg.slice(0, 160) }) } });
  } finally {
    useEye.setState({ busy: false });
  }
}

// ───────────────────────── doing, after the person said yes ─────────────────────────

export async function confirm(turn: number, card: Card) {
  try {
    if (card.kind === "mkdirs") {
      const undo = await invoke<number>("eye_mkdirs", { base: card.base, folders: card.folders });
      patch(turn, { ...card, state: "done", undo });
    } else if (card.kind === "desktop") {
      const r = await invoke<{ undo: number; moved: number; failed: number; sharedFailed: number }>("eye_desktop_apply", { moves: card.moves });
      patch(turn, { ...card, state: "done", undo: r.undo });
      if (r.failed) say({ who: "eye", card: { kind: "answer", tone: "warn", sentence: r.sharedFailed ? t("a.desktopShared", { moved: r.moved, n: r.sharedFailed }) : t("a.desktopSome", { moved: r.moved, n: r.failed }) } });
    } else if (card.kind === "run") {
      await invoke("eye_run", { path: card.path, admin: card.admin });
      patch(turn, { ...card, state: "done" });
    } else if (card.kind === "act") {
      const a = action(card.action);
      if (!a) throw new Error(card.action);
      const token = await a.run(card.args);
      patch(turn, { ...card, state: "done", undo: token ?? undefined });
    }
  } catch (e) {
    say({ who: "eye", card: { kind: "error", sentence: String(e).includes("needs-admin") ? t("e.needsAdmin") : String(e).includes("still-open") ? t("e.stillOpen") : String(e).includes("not-this-one") ? t("e.notThisOne") : t("e.other", { msg: String(e).slice(0, 160) }) } });
  }
}

export async function undo(turn: number, card: Card) {
  if (card.kind === "act") {
    const a = action(card.action);
    if (!a?.undo || !card.undo) return;
    try {
      await a.undo(card.undo);
      patch(turn, { ...card, state: "cancelled" });
      say({ who: "eye", card: { kind: "answer", tone: "ok", sentence: t("a.actUndone") } });
    } catch (e) {
      say({ who: "eye", card: { kind: "error", sentence: t("e.other", { msg: String(e).slice(0, 160) }) } });
    }
    return;
  }
  if ((card.kind !== "mkdirs" && card.kind !== "desktop") || !card.undo) return;
  const n = await invoke<number>("eye_undo", { id: card.undo }).catch(() => 0);
  patch(turn, { ...card, state: "cancelled" });
  say({ who: "eye", card: { kind: "answer", tone: "ok", sentence: t("a.undone", { n }) } });
}

/** A section's action as a card: the plan in the person's words, waiting for "yes". */
export async function planAct(id: string, args: Args): Promise<Card> {
  const a = action(id);
  if (!a) throw new Error(`no such action ${id}`);
  const p = await a.plan(args);
  return { kind: "act", action: id, args, title: p.title, lines: p.lines, warn: p.warn, undoable: !!a.undo, state: "plan" };
}

/** Opens the Eye with an action ready to confirm (from the Overview's "three main things"). */
export async function proposeAct(id: string, args: Args) {
  useEye.setState({ open: true });
  try {
    say({ who: "eye", card: await planAct(id, args) });
  } catch (e) {
    say({ who: "eye", card: { kind: "error", sentence: String(e instanceof Error ? e.message : e) } });
  }
}


/** "Who is holding this?" for a file, folder or drive (Explorer's menu, the Disk page): the answer in the Eye. */
export async function whoHolds(path: string) {
  useEye.setState({ open: true });
  say({ who: "me", text: t("whoHolds", { path }) });
  useEye.setState({ busy: true, looking: "who_holds" });
  try {
    const r = await invoke<{ md: string; plans?: Record<string, unknown>[] }>("eye_skill", { name: "who_holds", args: { path }, uk: i18n.language.startsWith("uk") });
    say({ who: "eye", card: { kind: "answer", tone: r.plans?.length ? "warn" : "ok", sentence: r.md } });
    for (const c of r.plans ?? []) say({ who: "eye", card: { kind: "act", action: `core:${String(c.skill)}`, args: (c.args ?? {}) as Args, title: String(c.title ?? ""), lines: (c.lines as string[]) ?? [], undoable: false, state: "plan" } });
  } catch (e) {
    say({ who: "eye", card: { kind: "error", sentence: String(e) } });
  } finally {
    useEye.setState({ busy: false, looking: null });
  }
}
