import { startTour } from "./Tour";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUp, Check, Download, FolderOpen, FolderTree, Loader2, Play, Settings2, Trash2, Undo2, X, Wand2 } from "lucide-react";
import { LiveEye, useEyeData } from "./LiveEye";
import { Button, Switch } from "./ui";
import { openEye, openPath, patch, saveSettings, useEye, type Card, type Provider, type Tone } from "../lib/eye";
import { ask, confirm, memory, undo, type Note } from "../lib/eyeBrain";
import { Markdown } from "../lib/md";

const TONE: Record<Tone, string> = { ok: "var(--color-safe)", warn: "var(--color-warn)", bad: "var(--color-risk)", info: "var(--color-accent)" };
const PROVIDERS: Provider[] = ["claude", "gpt", "gemini", "deepseek"];
/** Ready questions by topic (1.1): about 30, so a person never has to invent how to ask. */
const TOPICS: Record<string, string[]> = {
  pc: ["slow", "memory", "disk", "hot", "startup", "updates"],
  home: ["home", "who", "router", "wifi", "phones", "night"],
  protect: ["safe", "threats", "camera", "drivers", "extensions", "rollback"],
  games: ["fps", "lastgame", "crash", "freeze", "off", "bsod"],
  past: ["report", "yesterday", "changed", "journal", "boot", "self"],
  do: ["desktop", "folders", "mods", "run", "space", "dumps"],
};


/**
 * Answers as text a person reads: paragraphs, "- " and "1. " lists, bold. Language models write Markdown, often
 * with a list squeezed into one line ("…: - **CPU**: 14% - **Memory**: …"), which is opened up first.
 */
/** Full Windows paths in an answer become «last part» (the cards above hold the whole path); bold around them goes. */
export function shortPaths(s: string): string {
  let out = "";
  let i = 0;
  const re = /[A-Za-z]:\\/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index;
    let k = start;
    let depth = 0;
    for (; k < s.length; k++) {
      const ch = s[k];
      if (s.startsWith("**", k) || ch === "\n" || ch === "`" || ch === "«" || ch === "»" || ch === '"') break;
      if (ch === "(") {
        // "Program Files (x86)" is part of a path; any other "(" starts a remark.
        if (!s.startsWith("(x86)", k)) break;
        depth++;
      }
      if (ch === ")") {
        if (depth === 0) break;
        depth--;
      }
      if ((ch === "," || ch === ";" || ch === ".") && (k + 1 === s.length || /\s/.test(s[k + 1]))) break;
      if (ch === " " && /[—–-]/.test(s[k + 1] ?? "")) break;
    }
    const path = s.slice(start, k).trim();
    const name = path.replace(/\\+$/, "").split("\\").pop() || path;
    let head = s.slice(i, start);
    const quoted = head.endsWith("`") && s[k] === "`";
    if (head.endsWith("**") || quoted) head = head.slice(0, quoted ? -1 : -2);
    out += `${head}«${name}»`;
    i = quoted ? k + 1 : s.startsWith("**", k) ? k + 2 : k;
    re.lastIndex = i;
  }
  return out + s.slice(i);
}

function Rich({ text }: { text: string }) {
  // A numbered list squeezed into one line ("…: 1. … 2. … 3. …") opens up into lines first.
  const numbered = !text.includes("\n") && /(?:^|\s)1\.\s/.test(text) && (text.match(/(?:^|\s)\d{1,2}\.\s/g) ?? []).length >= 2;
  // Full Windows paths are already in the cards above; in the text a folder is named by its last part.
  const tidy = shortPaths(numbered ? text.replace(/\s(\d{1,2})\.\s(?=\S)/g, "\n$1. ") : text);
  // A bulleted list squeezed into one line ("…: - «A» — … - «B» — …") opens up too.
  const squeezed = /:\s+-\s+\S/.test(tidy) && !tidy.includes("\n- ");
  const open = squeezed ? tidy.replace(/:\s+-\s+(?=\*\*|\S)/g, ":\n- ").replace(/([.)»!?;])\s+-\s+(?=\S)/g, "$1\n- ") : tidy;
  return <Markdown text={open} className="text-[0.8125rem]" />;
}

function CardView({ id, card }: { id: number; card: Card }) {
  const { t } = useTranslation();
  const [edit, setEdit] = useState(card.kind === "mkdirs" ? card.folders.join("\n") : "");
  const plan = (card.kind === "mkdirs" || card.kind === "desktop" || card.kind === "run" || card.kind === "act") && card.state === "plan";
  const shell = "rounded-xl border border-line bg-surface/80 p-3.5";
  if (card.kind === "answer")
    return (
      <div className={shell} style={{ boxShadow: `inset 3px 0 0 ${TONE[card.tone]}` }}>
        {card.title && <div className="mb-1 text-[0.6875rem] text-muted">{card.title}</div>}
        {card.sentence.length > 160 || /\n|\*\*|`|\s-\s\*\*/.test(card.sentence) ? <Rich text={card.sentence} /> : <p className="break-words text-[0.875rem] font-medium leading-snug">{shortPaths(card.sentence)}</p>}
        {!!card.todo?.length && (
          <ul className="mt-2 grid gap-1 text-[0.75rem] leading-relaxed text-muted">
            {card.todo.map((x) => (
              <li key={x} className="flex gap-1.5">
                <span className="text-accent">→</span>
                <span>{x}</span>
              </li>
            ))}
          </ul>
        )}
        {!!card.facts?.length && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {card.facts.map((f) => (
              <span key={f.label} className="rounded-full bg-raised/70 px-2.5 py-0.5 text-[0.6875rem]">
                <span className="text-muted">{f.label} </span>
                <span className="num font-medium">{f.value}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    );
  if (card.kind === "error") return <div className={`${shell} text-[0.8125rem] text-risk`}>{card.sentence}</div>;
  if (card.kind === "help")
    return (
      <div className={shell}>
        <p className="text-[0.8125rem] font-medium">{t("eye.help.title")}</p>
        <ul className="mt-2 grid gap-1 text-[0.75rem] text-muted">
          {["find", "mods", "folders", "desktop", "run", "state"].map((k) => (
            <li key={k}>• {t(`eye.help.${k}`)}</li>
          ))}
        </ul>
        <button onClick={() => (openEye(false), startTour())} className="mt-3 text-[0.75rem] text-accent hover:underline" data-testid="tour-again">
          {t("tour.again")}
        </button>
      </div>
    );
  if (card.kind === "places")
    return (
      <div className={shell}>
        <p className="text-[0.8125rem] font-medium">{card.sentence}</p>
        <ul className="mt-2 grid gap-1">
          {card.places.map((p) => (
            <li key={p.path}>
              <button onClick={() => openPath(p.path)} className="group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-raised/70" title={p.path}>
                <FolderOpen size={15} className="shrink-0 text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.75rem]">{p.name}</span>
                  <span className="block truncate text-[0.625rem] text-muted">{p.path}</span>
                </span>
                <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-[0.5625rem] text-muted">{t(`eye.kind.${p.kind}`)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  const status = card.state === "done" ? t("eye.done") : card.state === "cancelled" ? t("eye.cancelled") : null;
  return (
    <div className={shell} style={{ boxShadow: plan ? "inset 3px 0 0 var(--color-warn)" : undefined }} data-testid="eye-plan">
      <div className="mb-2 flex items-center gap-2 text-[0.8125rem] font-medium">
        {card.kind === "run" ? <Play size={15} className="text-accent" /> : card.kind === "act" ? <Wand2 size={15} className="text-accent" /> : <FolderTree size={15} className="text-accent" />}
        {card.kind === "mkdirs" ? t("eye.plan.mkdirs", { n: card.folders.length }) : card.kind === "desktop" ? t("eye.plan.desktop", { n: card.moves.length }) : card.kind === "act" ? card.title : t(card.admin ? "eye.plan.runAdmin" : "eye.plan.run")}
        {status && <span className="ml-auto text-[0.6875rem] font-normal text-muted">{status}</span>}
      </div>
      {card.kind === "mkdirs" && (
        <>
          <p className="mb-1.5 truncate text-[0.6875rem] text-muted" title={card.base}>
            {t("eye.plan.where", { base: card.base || "—" })}
          </p>
          {plan ? (
            <textarea value={edit} onChange={(e) => setEdit(e.target.value)} rows={Math.min(8, Math.max(3, card.folders.length + 1))} className="num w-full resize-y rounded-lg border border-line bg-bg/60 px-2.5 py-2 text-[0.75rem]" data-testid="eye-folders" />
          ) : (
            <ul className="num grid gap-0.5 text-[0.75rem] text-muted">
              {card.folders.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {card.kind === "desktop" && (
        <ul className="grid max-h-40 gap-0.5 overflow-y-auto text-[0.6875rem] text-muted">
          {card.moves.slice(0, 60).map((m) => (
            <li key={m.from} className="flex gap-2">
              <span className="w-24 shrink-0 text-accent">{t(`eye.group.${m.group}`)}</span>
              <span className="truncate">{m.from.split("\\").pop()}</span>
            </li>
          ))}
        </ul>
      )}
      {card.kind === "run" && <p className="num break-all text-[0.75rem] text-muted">{card.path}</p>}
      {card.kind === "act" && (
        <>
          <ul className="grid gap-0.5 text-[0.75rem] leading-relaxed text-muted" data-testid="eye-act">
            {card.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {card.warn && <p className="mt-1.5 text-[0.75rem] text-warn">{card.warn}</p>}
        </>
      )}
      {plan && (
        <div className="mt-3 flex gap-2">
          <Button
            variant="primary"
            className="h-8 px-3 text-[0.75rem]"
            icon={<Check size={14} />}
            onClick={() => confirm(id, card.kind === "mkdirs" ? { ...card, folders: edit.split("\n").map((x) => x.trim()).filter(Boolean) } : card)}
            data-testid="eye-yes"
          >
            {t("eye.yes")}
          </Button>
          <Button className="h-8 px-3 text-[0.75rem]" onClick={() => patch(id, { ...card, state: "cancelled" } as Card)}>
            {t("eye.no")}
          </Button>
        </div>
      )}
      {card.state === "done" && card.kind !== "run" && (card.kind !== "act" || (card.undoable && card.undo)) && (
        <button onClick={() => undo(id, card)} className="mt-2 flex items-center gap-1 text-[0.6875rem] text-muted hover:text-fg" data-testid="eye-undo">
          <Undo2 size={12} />
          {t("eye.undo")}
        </button>
      )}
    </div>
  );
}

function SettingsView() {
  const { t } = useTranslation();
  const s = useEye((x) => x.settings);
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [check, setCheck] = useState<string | null>(null);
  const [local, setLocal] = useState<{
    server: boolean;
    model: boolean;
    running: boolean;
    modelMb: number;
    chosen: string;
    recommended: string;
    ramGb: number;
    vramGb: number;
    models: { id: string; gb: number; needRamGb: number; installed: boolean; fits: boolean }[];
  } | null>(null);
  const [dl, setDl] = useState<{ part: string; model?: string; done: number; total: number } | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const refresh = () => {
    invoke<Record<string, boolean>>("eye_ai_status").then(setKeys).catch(() => {});
    invoke<typeof local>("eye_local_status")
      .then((l) => {
        setLocal(l);
        // A download that runs on (the settings were closed meanwhile) shows again where it is.
        const d = (l as { download?: { part: string; model: string; done: number; total: number } | null } | null)?.download;
        if (d) setDl(d);
      })
      .catch(() => {});
    memory().then(setNotes);
  };
  useEffect(refresh, []);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const un = listen<{ part: string; model?: string; done: number; total: number }>("eye-download", (e) => setDl(e.payload));
    return () => {
      un.then((f) => f());
    };
  }, []);
  useEffect(() => {
    setModels([]);
    if (s.mode === "advanced" && s.brain === "api" && keys[s.provider])
      invoke<string[]>("eye_ai_models", { provider: s.provider })
        .then((m) => {
          setModels(m);
          if (!m.includes(s.model)) saveSettings({ model: m.find((x) => /haiku|mini|flash|chat/i.test(x)) ?? m[0] ?? "" });
        })
        .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.provider, s.brain, s.mode, keys[s.provider]]);
  const seg = (on: boolean) => `rounded-md px-2.5 py-1 ${on ? "is-on text-fg" : "text-muted hover:text-fg"}`;
  return (
    <div className="grid gap-4 text-[0.75rem]" data-testid="eye-settings">
      <div>
        <div className="mb-1.5 font-medium">{t("eye.set.mode")}</div>
        <div className="segmented flex rounded-lg p-0.5">
          {(["simple", "advanced"] as const).map((m) => (
            <button key={m} onClick={() => saveSettings({ mode: m })} className={`flex-1 ${seg(s.mode === m)}`}>
              {t(`eye.set.${m}`)}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[0.6875rem] leading-relaxed text-muted">{t(`eye.set.${s.mode}Hint`)}</p>
      </div>
      {s.mode === "advanced" && (
        <>
          <div className="segmented flex rounded-lg p-0.5">
            {(["local", "api"] as const).map((b) => (
              <button key={b} onClick={() => saveSettings({ brain: b })} className={`flex-1 ${seg(s.brain === b)}`}>
                {t(`eye.set.${b}`)}
              </button>
            ))}
          </div>
          {s.brain === "api" ? (
            <div className="grid gap-2">
              <div className="segmented flex rounded-lg p-0.5">
                {PROVIDERS.map((p) => (
                  <button key={p} onClick={() => saveSettings({ provider: p, model: "" })} className={`flex-1 ${seg(s.provider === p)}`}>
                    {t(`eye.provider.${p}`)}
                    {keys[p] && " ✓"}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={keys[s.provider] ? t("eye.set.keySaved") : t("eye.set.keyHere")} className="min-w-0 flex-1 rounded-lg border border-line bg-bg/60 px-2.5 py-1.5" autoComplete="off" />
                <Button
                  className="h-8 px-3 text-[0.75rem]"
                  disabled={!key.trim()}
                  onClick={() =>
                    invoke("eye_ai_key", { provider: s.provider, key })
                      .then(() => {
                        setKey("");
                        refresh();
                      })
                      .catch(() => {})
                  }
                >
                  {t("eye.set.save")}
                </Button>
              </div>
              {keys[s.provider] && (
                <div className="flex flex-wrap items-center gap-2">
                  <select value={s.model} onChange={(e) => saveSettings({ model: e.target.value })} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1.5">
                    {(models.length ? models : [s.model]).filter(Boolean).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <Button
                    className="h-8 px-3 text-[0.75rem]"
                    onClick={() => {
                      setCheck("…");
                      invoke("eye_ai_chat", { provider: s.provider, model: s.model, system: "Reply with: ok", messages: [{ role: "user", content: "ping" }], tools: [] })
                        .then(() => setCheck(t("eye.set.works")))
                        .catch((e) => setCheck(String(e).slice(0, 120)));
                    }}
                  >
                    {t("eye.set.check")}
                  </Button>
                  <button onClick={() => invoke("eye_ai_key", { provider: s.provider, key: null }).then(refresh)} className="text-muted hover:text-risk" title={t("eye.set.forgetKey")}>
                    <Trash2 size={14} />
                  </button>
                </div>
              )}
              {check && <p className="text-[0.6875rem] text-muted">{check}</p>}
              <p className="text-[0.6875rem] leading-relaxed text-muted">{t("eye.set.apiNote")}</p>
            </div>
          ) : (
            <div className="grid gap-2">
              <p className="text-[0.6875rem] leading-relaxed text-muted">{t("eye.set.localNote")}</p>
              {local && (
                <div className="grid gap-1.5" data-testid="eye-model-size">
                  <span className="text-muted">{t("eye.set.size.title")}</span>
                  <p className="text-[0.6875rem] leading-relaxed text-muted">{t("eye.set.size.hint", { ram: local.ramGb, vram: local.vramGb })}</p>
                  {local.models.map((m) => {
                    const on = local.chosen === m.id;
                    return (
                      <button
                        key={m.id}
                        disabled={!!dl}
                        onClick={() => invoke<typeof local>("eye_local_choose", { id: m.id }).then(setLocal).catch(() => {})}
                        className={`rounded-lg border px-3 py-2 text-left transition-colors ${on ? "border-accent bg-accent/[0.07]" : "border-line hover:bg-raised/60"}`}
                        data-testid={`eye-model-${m.id}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{t(`eye.set.size.${m.id}.name`)}</span>
                          {local.recommended === m.id && <span className="rounded-full bg-safe/15 px-1.5 text-[0.625rem] text-safe">{t("eye.set.size.recommended")}</span>}
                          {!m.fits && <span className="rounded-full bg-warn/15 px-1.5 text-[0.625rem] text-warn">{t("eye.set.size.heavy")}</span>}
                          {m.installed && <span className="rounded-full bg-raised px-1.5 text-[0.625rem] text-muted">{t("eye.set.size.installed")}</span>}
                        </div>
                        <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-muted">{t(`eye.set.size.${m.id}.text`, { gb: m.gb, ram: m.needRamGb })}</div>
                      </button>
                    );
                  })}
                  {local.models.some((m) => m.installed && m.id !== local.chosen) && <p className="text-[0.6875rem] text-muted">{t("eye.set.size.switch")}</p>}
                </div>
              )}
              {local?.server && local.model ? (
                <p className="text-safe">{t("eye.set.localReady", { mb: local.modelMb })}</p>
              ) : dl ? (
                <div>
                  <div className="mb-1 flex justify-between text-[0.6875rem] text-muted">
                    <span>{t(`eye.set.dl.${dl.part}`, { name: dl.model ? t(`eye.set.size.${dl.model}.name`) : "" })}</span>
                    <span className="num">{dl.total ? `${Math.round((dl.done / dl.total) * 100)}%` : `${Math.round(dl.done / 1_048_576)} ${i18n.language.startsWith("uk") ? "МБ" : "MB"}`}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-raised">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${dl.total ? (dl.done / dl.total) * 100 : 5}%` }} />
                  </div>
                </div>
              ) : (
                <Button
                  variant="primary"
                  className="h-8 px-3 text-[0.75rem]"
                  icon={<Download size={14} />}
                  onClick={() => {
                    setDl({ part: "server", done: 0, total: 0 });
                    invoke("eye_local_install")
                      .then(refresh)
                      .then(() => setDl(null))
                      .catch((e) => {
                        // Already downloading (a press before): keep showing that one.
                        if (String(e).includes("busy")) return;
                        setDl(null);
                        setCheck(t("eye.set.dlFailed", { error: String(e) }));
                      });
                  }}
                  data-testid="eye-local-install"
                >
                  {t("eye.set.download")}
                </Button>
              )}
              <div className="grid gap-1.5">
                <span className="text-muted">{t("eye.set.idle")}</span>
                <div className="segmented flex rounded-lg p-0.5">
                  {([5, 15, 30, 0] as const).map((m) => (
                    <button key={m} onClick={() => saveSettings({ idleMin: m })} className={`flex-1 whitespace-nowrap ${seg(s.idleMin === m)}`}>
                      {m ? t("eye.set.min", { n: m }) : t("eye.set.always")}
                    </button>
                  ))}
                </div>
              </div>
              {(local?.server || local?.model) && (
                <button onClick={() => invoke("eye_local_remove").then(refresh)} className="flex items-center gap-1.5 self-start text-risk hover:underline" data-testid="eye-local-remove">
                  <Trash2 size={13} />
                  {t("eye.set.removeLocal")}
                </button>
              )}
              {check && <p className="text-[0.6875rem] text-muted">{check}</p>}
            </div>
          )}
          <div className="grid gap-2 border-t border-line/60 pt-3">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{t("eye.set.memory")}</div>
                <div className="text-[0.6875rem] leading-relaxed text-muted">{t("eye.set.memoryHint")}</div>
              </div>
              <Switch on={s.memory} onChange={() => saveSettings({ memory: !s.memory })} label={t("eye.set.memory")} />
            </div>
            {s.memory && (
              <>
                <div className="grid gap-1.5">
                  <span className="text-muted">{t("eye.set.memorySize")}</span>
                  <div className="segmented flex rounded-lg p-0.5">
                    {([10, 25, 50] as const).map((m) => (
                      <button key={m} onClick={() => saveSettings({ memoryMb: m })} className={`flex-1 whitespace-nowrap ${seg(s.memoryMb === m)}`}>
                        {m} {i18n.language.startsWith("uk") ? "МБ" : "MB"}
                      </button>
                    ))}
                  </div>
                </div>
                <ul className="grid max-h-32 gap-1 overflow-y-auto">
                  {notes.map((n) => (
                    <li key={n.id} className="flex items-start gap-2 text-[0.6875rem]">
                      <span className="min-w-0 flex-1">{n.text}</span>
                      <button onClick={() => invoke("eye_forget", { id: n.id }).then(refresh)} className="text-muted hover:text-risk">
                        <X size={12} />
                      </button>
                    </li>
                  ))}
                  {!notes.length && <li className="text-[0.6875rem] text-muted">{t("eye.set.noNotes")}</li>}
                </ul>
                {notes.length > 0 && (
                  <button onClick={() => invoke("eye_forget", { id: null }).then(refresh)} className="self-start text-[0.6875rem] text-risk hover:underline">
                    {t("eye.set.forgetAll")}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** The Eye's panel: ask in words, get answers as cards, confirm what it proposes. */
export function EyePanel() {
  const { t } = useTranslation();
  const { open, turns, busy, settings, phase, looking } = useEye();
  const eye = useEyeData();
  const [text, setText] = useState("");
  const [topic, setTopic] = useState("pc");
  const [setup, setSetup] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: in new WebView versions scrolling returns a promise, which React would take for a clean-up.
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns.length, busy]);
  const send = (q = text) => {
    setText("");
    void ask(q);
  };
  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 24 }}
          transition={{ type: "spring", stiffness: 380, damping: 34 }}
          className="glass-float fixed bottom-3 right-3 top-12 z-40 flex w-[25rem] max-w-[calc(100vw-1.5rem)] flex-col rounded-card border border-line"
          data-testid="eye-panel"
        >
          <header className="flex items-center gap-2.5 border-b border-line/60 px-4 py-3">
            <LiveEye data={eye} mini className="h-8 w-8" />
            <div className="min-w-0 flex-1">
              <div className="text-[0.875rem] font-semibold">{t("eye.title")}</div>
              <div className="text-[0.6875rem] text-muted">{settings.mode === "simple" ? t("eye.set.simple") : settings.brain === "local" ? t("eye.set.local") : t(`eye.provider.${settings.provider}`)}</div>
            </div>
            <button onClick={() => setSetup(!setup)} aria-pressed={setup} className={`rounded-lg p-1.5 hover:bg-raised ${setup ? "text-accent" : "text-muted"}`} title={t("eye.set.title")} data-testid="eye-settings-open">
              <Settings2 size={16} />
            </button>
            <button onClick={() => openEye(false)} className="rounded-lg p-1.5 text-muted hover:bg-raised" title={t("eye.close")}>
              <X size={16} />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3">
            {setup ? (
              <SettingsView />
            ) : (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
                {!turns.length && <p className="text-[0.8125rem] leading-relaxed text-muted">{t("eye.hello")}</p>}
                {turns.map((x) =>
                  x.who === "me" ? (
                    <motion.div key={x.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="ml-10 min-w-0 max-w-[calc(100%-2.5rem)] justify-self-end whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-accent/15 px-3 py-2 text-[0.8125rem]">
                      {x.text}
                    </motion.div>
                  ) : (
                    <motion.div key={x.id} initial={{ opacity: 0, y: 8, filter: "blur(4px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} transition={{ duration: 0.3 }} className="mr-4 min-w-0">
                      {x.card && <CardView id={x.id} card={x.card} />}
                    </motion.div>
                  ),
                )}
                {busy && (
                  <div className="flex items-center gap-2 text-[0.75rem] text-muted">
                    <Loader2 size={13} className="animate-spin" />
                    {phase === "starting" ? t("eye.starting") : looking ? t("eye.looking", { what: t(`eye.skill.${looking}`, { defaultValue: looking }) }) : t("eye.thinking")}
                  </div>
                )}
                <div ref={end} />
              </div>
            )}
          </div>
          {!setup && (
            <footer className="border-t border-line/60 px-3 py-3">
              <div className="mb-1.5 flex gap-1 overflow-x-auto" role="tablist" aria-label={t("eye.topics")}>
                {Object.keys(TOPICS).map((k) => (
                  <button key={k} role="tab" aria-selected={topic === k} onClick={() => setTopic(k)} className={`no-ring shrink-0 rounded-md px-2 py-0.5 text-[0.6875rem] ${topic === k ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}>
                    {t(`eye.topic.${k}`)}
                  </button>
                ))}
              </div>
              <div className="mb-2 flex flex-wrap gap-1.5" data-testid="eye-chips">
                {TOPICS[topic].map((c) => (
                  <button key={c} onClick={() => send(t(`eye.ask.${c}`))} disabled={busy} className="rounded-full border border-line px-2.5 py-1 text-[0.6875rem] text-muted hover:bg-raised hover:text-fg">
                    {t(`eye.ask.${c}`)}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  send();
                }}
                className="flex items-end gap-2"
              >
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  rows={1}
                  placeholder={t("eye.placeholder")}
                  className="max-h-32 min-h-[2.25rem] flex-1 resize-none rounded-xl border border-line bg-bg/60 px-3 py-2 text-[0.8125rem]"
                  data-testid="eye-input"
                />
                <button type="submit" disabled={busy || !text.trim()} className="btn-lit flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-bg disabled:opacity-40" title={t("eye.send")}>
                  <ArrowUp size={16} />
                </button>
              </form>
            </footer>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
