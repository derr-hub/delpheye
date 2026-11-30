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
    i18n.addResourceBundle(a.lang, "translation", a.strings, true, true);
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

/** A language module with the app's English texts, for someone to translate. */
export function languageTemplate(): string {
  const en = i18n.getResourceBundle("en", "translation");
  return JSON.stringify(
    { format: 1, id: "lang-xx", kind: "language", name: "My language", version: "1.0", author: "", lang: "xx", short: "XX", strings: en },
    null,
    2,
  );
}

/** A theme module with the current dark colours, for someone to recolour. */
export function themeTemplate(): string {
  const css = getComputedStyle(document.documentElement);
  const names = ["--color-bg", "--color-surface", "--color-raised", "--color-floating", "--color-line", "--color-line-strong", "--color-fg", "--color-muted", "--color-accent", "--color-accent-hover", "--color-safe", "--color-warn", "--color-risk"];
  const tokens = Object.fromEntries(names.map((n) => [n, css.getPropertyValue(n).trim()]).filter(([, v]) => v));
  return JSON.stringify({ format: 1, id: "theme-my", kind: "theme", name: "My theme", version: "1.0", author: "", base: document.documentElement.classList.contains("light") ? "light" : "dark", tokens }, null, 2);
}
