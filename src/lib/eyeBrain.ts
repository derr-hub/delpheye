import { invoke } from "@tauri-apps/api/core";
import i18n from "../i18n";
import { crashStory, heatStory, summary, when, type Story } from "./past";
import { context, facts, findPlaces, openPath, patch, say, understand, useEye, type Card, type Context, type Move, type Provider } from "./eye";
import { LOOK_TOOL, look } from "./eyeLook";
import { action, actTool, type Args } from "./sections";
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

const GROUPS = ["games", "browsers", "chat", "dev", "media", "docs", "tools", "other"];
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
      return say({ who: "eye", card: { kind: "answer", tone: "info", sentence: t("a.didNotGet") } });
  }
}

// ───────────────────────── advanced: a language model with the Eye's tools ─────────────────────────

const TOOLS = [
  { name: "find_places", description: "Find where a game or program is installed, or where a game's mods are. Returns folders.", parameters: { type: "object", properties: { query: { type: "string", description: "game or program name" }, mods: { type: "boolean", description: "true to look for mod folders" } }, required: ["query"] } },
  { name: "system_state", description: "Processor, memory, temperature, disk space and the programs using most memory, right now.", parameters: { type: "object", properties: {} } },
  { name: "list_folder", description: "What a folder holds: its biggest files and subfolders with sizes. Use it before describing what is inside a folder; never guess contents.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "open_path", description: "Open a folder in Explorer, or show a file in its folder.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "propose_folders", description: "Propose creating folders (the person confirms). Paths are relative to base, '/' separated, e.g. 'Mods/Maps'.", parameters: { type: "object", properties: { base: { type: "string", description: "absolute folder; empty = the open Explorer folder or the Desktop" }, folders: { type: "array", items: { type: "string" } } }, required: ["folders"] } },
  { name: "propose_desktop_tidy", description: "Propose grouping the Desktop's shortcuts and files into folders by theme (the person confirms).", parameters: { type: "object", properties: {} } },
  { name: "propose_run", description: "Propose running a program, script (.ps1, .bat) or file (the person confirms). Use the selected file when the person says 'this'.", parameters: { type: "object", properties: { path: { type: "string" }, admin: { type: "boolean" } }, required: ["path"] } },
  { name: "past_heat", description: "From the time machine: how hot the computer was over a stretch of time and why (which program loaded it, throttling). Give 'when' in the person's own words, e.g. '15 хв тому', 'вчора ввечері'; empty = the last three hours.", parameters: { type: "object", properties: { when: { type: "string" } } } },
  { name: "past_crash", description: "From the time machine: the latest crash or hang of a program or game (or of Windows) and its likely cause, found by comparing every time it happened with what changed and what the computer was like. 'name' = program or game name, empty = the latest of any.", parameters: { type: "object", properties: { name: { type: "string" } } } },
  { name: "past_summary", description: "From the time machine: what happened over a stretch (crashes, overheating, installs). 'when' in words, empty = the last day.", parameters: { type: "object", properties: { when: { type: "string" } } } },
  LOOK_TOOL,
  { name: "remember", description: "Remember a short fact about this computer or its person for later (only when it will help next time).", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
];

/** The language of a question: a small model drifts into English after an English system prompt unless told. */
function language(text: string): string {
  if (!/[а-яёіїєґ]/i.test(text)) return "English";
  if (/[іїєґ]/i.test(text)) return "Ukrainian";
  if (/[ыэъё]/i.test(text)) return "Russian";
  // Cyrillic without a telling letter: the interface language decides; Ukrainian unless it is Russian.
  return i18n.language.startsWith("ru") ? "Russian" : "Ukrainian";
}

function system(ctx: Context | null, notes: Note[], question = "") {
  const s = useEye.getState().settings;
  return [
    "You are the Eye, the assistant inside DelphEye, a Windows system tool. Answer in the language the person writes in, briefly and plainly.",
    "You can read the system with tools and propose changes; anything that changes the computer must go through a propose_* tool, never claim you did it yourself.",
    "Never invent paths: find them with find_places or take them from the context below.",
    "For anything about disks and space, cleanup, leftovers, startup, updates, processes, network, Wi-Fi, camera and microphone, protection, health, game sessions or what DelphEye changed, call look_section first and answer from what it returns.",
    "Style: plain, friendly text like a person talking — usually 1 to 3 short sentences. Use a list only for 3 or more items, one item per line starting with '- '. Never use ** bold, # headings or code blocks; no JSON field names, no raw true/false, no percent signs without saying of what.",
    "The person already sees found folders and plans as cards above your answer: never copy full paths from them; name a folder by its last part (\"the Community folder\") and answer what was asked — e.g. what is inside (call list_folder for it before answering), which one matters.",
    "Your tools are yours alone: never name them or tell the person to use them; if you need one, call it.",
    "You are also the voice of the computer's time machine: for anything about the past (it was hot, a game crashed, what happened yesterday) call past_heat, past_crash or past_summary and answer from what they return; never guess causes.",
    `Context: open Explorer folder: ${ctx?.folder ?? "none"}; selected: ${ctx?.selected.join("; ") || "nothing"}; Desktop: ${ctx?.desktop ?? "?"}; Documents: ${ctx?.documents ?? "?"}; DelphEye runs ${ctx?.elevated ? "as administrator" : "without administrator rights"}.`,
    s.memory && notes.length ? `What you remember about this computer and its person:\n${notes.map((n) => `- ${n.text}`).join("\n")}` : "",
    // Last, so it is the freshest rule in a small model's attention.
    `Answer only in ${language(question)}. Never switch to another language.`,
  ]
    .filter(Boolean)
    .join("\n");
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

async function advanced(text: string) {
  const s = useEye.getState().settings;
  const provider: Provider | "local" = s.brain === "local" ? "local" : s.provider;
  if (provider === "local") {
    await waitLocal();
    touchLocal();
  }
  const [ctx, notes] = await Promise.all([context().catch(() => null), s.memory ? memory() : Promise.resolve([] as Note[])]);
  const history = [...useEye.getState().history.slice(-12), { role: "user", content: text }];
  for (let round = 0; round < 5; round++) {
    const reply = await invoke<{ text: string; calls: { id: string; name: string; args: Record<string, unknown> }[] }>("eye_ai_chat", {
      provider,
      model: provider === "local" ? "local" : s.model,
      system: system(ctx, notes, text),
      messages: history,
      tools: [...TOOLS.filter((x) => x.name !== "remember" || s.memory), actTool()],
    });
    history.push({ role: "assistant", content: reply.text, calls: reply.calls } as never);
    if (!reply.calls.length) {
      if (reply.text) say({ who: "eye", card: { kind: "answer", tone: "info", sentence: reply.text } });
      break;
    }
    let proposed = false;
    for (const c of reply.calls) {
      const a = c.args ?? {};
      let result = "ok";
      if (c.name === "find_places") {
        const places = await findPlaces(String(a.query ?? ""), !!a.mods).catch(() => []);
        // An empty list made a small model guess folders; it gets a plain verdict to pass on instead.
        result = places.length
          ? JSON.stringify(places.slice(0, 8))
          : `Nothing found on this computer for "${a.query}"${a.mods ? " mods" : ""}: it is probably not installed (or was removed), or it is under another name. Say exactly that, ask whether it has another name or where it was installed; do not guess folders.`;
        if (places.length) say({ who: "eye", card: { kind: "places", sentence: t(a.mods ? "a.modsFound" : "a.found", { query: a.query, n: places.length }), places } });
      } else if (c.name === "system_state") {
        // Ready words and the same gigabytes the app shows: a small model repeats raw fields as they are.
        const f = facts();
        result = JSON.stringify({
          processor_load: f.cpu === null ? "unknown" : `${f.cpu}%`,
          memory: f.memTotal ? `${gb(f.memUsed)} used of ${gb(f.memTotal)} (${f.mem}%)` : "unknown",
          processor_temperature: f.temp === null ? "unknown" : `${f.temp} °C (for a laptop up to about 90 °C under load is normal)`,
          slowing_down_from_heat: f.thermal ? "yes, the processor is throttling now" : "no",
          emptiest_drive: f.disk ? `${f.disk.mount}: ${gb(f.disk.free)} free of ${gb(f.disk.total)}` : "unknown",
          most_memory: f.top.slice(0, 5).map((p) => `${p.name.replace(/\.exe$/i, "")}: ${gb(p.memory)} in ${p.count} processes`),
        });
      } else if (c.name === "past_heat" || c.name === "past_crash" || c.name === "past_summary") {
        const s = c.name === "past_heat" ? await heatStory(when(String(a.when ?? ""))) : c.name === "past_crash" ? await crashStory(String(a.name ?? "")) : await summary(when(String(a.when ?? "")));
        result = [s.sentence, ...s.facts.map((f) => `${f.label}: ${f.value}`), ...(s.todo ?? []).map((x) => `Tip: ${x}`)].join("\n");
      } else if (c.name === "list_folder") {
        const items = await invoke<{ name: string; dir: boolean; bytes: number }[]>("eye_list", { path: String(a.path ?? "") }).catch((e) => String(e));
        result = typeof items === "string" ? `failed: ${items}` : items.length ? items.map((i) => `${i.dir ? "folder" : "file"} ${i.name} — ${i.bytes >= 1_073_741_824 ? gb(i.bytes) : `${Math.max(1, Math.round(i.bytes / 1_048_576))} MB`}`).join("\n") : "empty";
      } else if (c.name === "open_path") {
        result = await openPath(String(a.path ?? "")).then(() => "opened", (e) => `failed: ${e}`);
      } else if (c.name === "propose_folders") {
        const base = String(a.base || ctx?.folder || ctx?.desktop || "");
        say({ who: "eye", card: { kind: "mkdirs", base, folders: (a.folders as string[]) ?? [], state: "plan" } });
        result = "shown to the person for confirmation";
        proposed = true;
      } else if (c.name === "propose_desktop_tidy") {
        const moves = await invoke<Move[]>("eye_desktop_plan", { names: groupNames() }).catch(() => []);
        say({ who: "eye", card: { kind: "desktop", moves, state: "plan" } });
        result = `shown: ${moves.length} items`;
        proposed = true;
      } else if (c.name === "propose_run") {
        say({ who: "eye", card: { kind: "run", path: String(a.path ?? ""), admin: !!a.admin, state: "plan" } });
        result = "shown to the person for confirmation";
        proposed = true;
      } else if (c.name === "propose_action") {
        const id = String(a.action ?? "");
        const card = await planAct(id, (a.args ?? {}) as Args).catch((e) => String(e instanceof Error ? e.message : e));
        if (typeof card === "string") result = `cannot: ${card}. Tell the person plainly.`;
        else {
          say({ who: "eye", card });
          result = "shown to the person for confirmation";
          proposed = true;
        }
      } else if (c.name === "look_section") {
        result = await look(String(a.section ?? ""));
      } else if (c.name === "remember" && s.memory) {
        await invoke("eye_remember", { text: String(a.text ?? ""), limitMb: s.memoryMb }).catch(() => {});
      }
      history.push({ role: "tool", content: result, call: c.id });
    }
    if (proposed) {
      if (reply.text) say({ who: "eye", card: { kind: "answer", tone: "info", sentence: reply.text } });
      break;
    }
  }
  useEye.setState({ history: history.slice(-20) });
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
      const undo = await invoke<number>("eye_desktop_apply", { moves: card.moves });
      patch(turn, { ...card, state: "done", undo });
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
    say({ who: "eye", card: { kind: "error", sentence: t("e.other", { msg: String(e).slice(0, 160) }) } });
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
