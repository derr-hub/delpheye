import { create } from "zustand";
import type { Page } from "./app";

/**
 * Simple or Full (1.0). Simple is for working without the weight: fewer sections, each a verdict and one
 * main action, details folded away. Full is everything DelphEye has. New installs start Simple; one that
 * ran before 1.0 keeps Full, as it was. Any page in Simple can be opened in full for a while ("Show
 * everything"), and Ctrl+K still finds every section. An administrator may lock Simple on a PC (roles).
 */
export type Mode = "simple" | "full";

const KEY = "delpheye.mode";

function initial(): Mode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "simple" || v === "full") return v;
    // Someone who used DelphEye before 1.0 knows it in full: no surprise for them.
    return localStorage.getItem("delpheye.onboarded") === "1" ? "full" : "simple";
  } catch {
    return "simple";
  }
}

interface ModeState {
  mode: Mode;
  /** Set by the home's administrator: this PC stays Simple. */
  locked: boolean;
  /** Pages opened in full for now while the app is Simple. */
  unfolded: Page[];
}

export const useMode = create<ModeState>(() => ({ mode: initial(), locked: false, unfolded: [] }));

export function setMode(mode: Mode) {
  if (useMode.getState().locked && mode === "full") return;
  useMode.setState({ mode, unfolded: [] });
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    /* storage unavailable */
  }
}

/** "Show everything" on one page while the app stays Simple. */
export const showAll = (page: Page) => useMode.setState((s) => ({ unfolded: s.unfolded.includes(page) ? s.unfolded : [...s.unfolded, page] }));
export const showSimple = (page: Page) => useMode.setState((s) => ({ unfolded: s.unfolded.filter((p) => p !== page) }));

/** Whether this page shows its simple face now. */
export function useSimple(page: Page): boolean {
  return useMode((s) => s.mode === "simple" && !s.unfolded.includes(page));
}
