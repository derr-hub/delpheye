import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import i18n, { wantedLang } from "../i18n";
import { registerThemes } from "./theme";

/** A module as the Modules page shows it: built-in (function) or added from a file (language, theme). */
export interface ModuleItem {
  id: string;
  kind: "function" | "language" | "theme";
  builtin: boolean;
  on: boolean;
  name: string;
  version: string;
  author: string;
  listens: string[];
  actions: string[];
  rights: string[];
  lang: string;
  short: string;
  base: string;
}

/** An add-on's content, to apply. */
export interface Addon {
  format: number;
  id: string;
  kind: "language" | "theme";
  name: string;
  version: string;
  author: string;
  lang: string;
  short: string;
  base: "dark" | "light";
  strings: Record<string, unknown> | null;
  tokens: Record<string, string>;
}

interface ModulesState {
  items: ModuleItem[];
  /** Languages added by modules, for the language switcher. */
  languages: { lang: string; short: string; name: string }[];
}

export const useModules = create<ModulesState>(() => ({ items: [], languages: [] }));

const tauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function loadModules() {
  if (!tauri()) return;
  useModules.setState({ items: await invoke<ModuleItem[]>("modules_list") });
}

/** Applies the add-on modules that are on: their texts become a language, their colours a theme. */
export async function applyAddons() {
  if (!tauri()) return;
  const addons = await invoke<Addon[]>("modules_addons").catch(() => [] as Addon[]);
  const languages: ModulesState["languages"] = [];
  for (const a of addons.filter((x) => x.kind === "language" && x.strings)) {
    i18n.addResourceBundle(a.lang, "translation", arrays(a.strings), true, true);
    languages.push({ lang: a.lang, short: a.short, name: a.name });
  }
  useModules.setState({ languages });
  registerThemes(addons.filter((x) => x.kind === "theme").map((x) => ({ id: x.id, name: x.name, base: x.base, tokens: x.tokens })));
  // A language chosen from a module last time comes back once its texts are here.
  const wanted = wantedLang();
  if (wanted && wanted !== i18n.language && languages.some((l) => l.lang === wanted)) i18n.changeLanguage(wanted);
  // A language whose module was removed or switched off falls back to the app's own.
  if (!["uk", "en"].includes(i18n.language) && !languages.some((l) => l.lang === i18n.language)) i18n.changeLanguage("en");
}

/** Lists in the app's texts (suggestion chips) come back from a module file as {"0": …, "1": …}: made lists again. */
function arrays(v: unknown): unknown {
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length && keys.every((k, i) => k === String(i))) return keys.map((k) => arrays(o[k]));
  return Object.fromEntries(keys.map((k) => [k, arrays(o[k])]));
}

export async function setModule(id: string, on: boolean) {
  await invoke("module_set", { id, on });
  await Promise.all([loadModules(), applyAddons()]);
}

export async function installModule(path: string) {
  const item = await invoke<ModuleItem>("module_install", { path });
  await Promise.all([loadModules(), applyAddons()]);
  return item;
}

export async function removeModule(id: string) {
  await invoke("module_remove", { id });
  await Promise.all([loadModules(), applyAddons()]);
}
