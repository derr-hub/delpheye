import { create } from "zustand";

/** "system" follows Windows' own light/dark setting; "module:<id>" is a theme from a module. */
export type ThemePref = "system" | "dark" | "light" | `module:${string}`;

/** Themes added by modules: a base (light or dark) and the colours they change. */
export interface ModuleTheme {
  id: string;
  name: string;
  base: "dark" | "light";
  tokens: Record<string, string>;
}
let moduleThemes: ModuleTheme[] = [];
export const themesFromModules = () => moduleThemes;

const KEY = "delpheye.theme";
const load = (): ThemePref => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "light" || v?.startsWith("module:") ? (v as ThemePref) : "system";
  } catch {
    return "system";
  }
};

export const useTheme = create<{ pref: ThemePref; light: boolean; themes: ModuleTheme[] }>(() => ({ pref: load(), light: false, themes: [] }));

/** The module themes are here (or changed): paint again, in case one of them is chosen. */
export function registerThemes(list: ModuleTheme[]) {
  moduleThemes = list;
  useTheme.setState({ themes: list });
  if (useTheme.getState().pref.startsWith("module:")) apply();
}

const custom = (pref: ThemePref) => (pref.startsWith("module:") ? moduleThemes.find((t) => `module:${t.id}` === pref) ?? null : null);
let painted: string[] = [];

const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: light)") : null;

/** Counts choices, so a slow answer to an earlier one cannot override a later one. */
let turn = 0;

async function apply() {
  const mine = ++turn;
  const { pref } = useTheme.getState();
  const tauri = "__TAURI_INTERNALS__" in window;
  if (tauri && pref === "system") {
    // A window forced light or dark answers "prefers-color-scheme" with that, not with Windows'
    // own setting: let go of the window first.
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow()
      .setTheme(null)
      .catch(() => {});
    if (mine !== turn) return;
  }
  paint();
  if (tauri && pref !== "system") {
    // The Mica backdrop and the window frame follow the theme too.
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const frame = pref.startsWith("module:") ? (custom(pref)?.base ?? "dark") : pref;
    if (mine === turn) await getCurrentWindow().setTheme(frame as "dark" | "light").catch(() => {});
  }
}

function paint() {
  const { pref } = useTheme.getState();
  const theme = custom(pref);
  const light = theme ? theme.base === "light" : pref === "light" || (pref === "system" && !!media?.matches);
  const root = document.documentElement;
  root.classList.toggle("light", light);
  // A module's colours sit on top of the base theme; switching away takes them off again.
  for (const k of painted) root.style.removeProperty(k);
  painted = theme ? Object.keys(theme.tokens) : [];
  for (const [k, v] of Object.entries(theme?.tokens ?? {})) root.style.setProperty(k, v);
  document.documentElement.style.colorScheme = light ? "light" : "dark";
  useTheme.setState({ light });
}

let started = false;
export function startTheme() {
  if (started) return;
  started = true;
  // Painted at once, before anything is asked of the window: no flash of the wrong theme.
  paint();
  apply();
  media?.addEventListener("change", () => useTheme.getState().pref === "system" && paint());
}

export function setTheme(pref: ThemePref) {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* this session only */
  }
  useTheme.setState({ pref });
  apply();
}

/** System → dark → light → system. */
export const nextTheme = (p: ThemePref): ThemePref => (p === "system" ? "dark" : p === "dark" ? "light" : "system");
