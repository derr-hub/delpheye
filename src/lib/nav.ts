import { create } from "zustand";
import type { Page } from "./app";

/**
 * The left panel's shape: the home first, then this computer (its state, its care), then protection; the
 * journal, modules and answers stay at the bottom. Groups fold; sections can be pinned to the top; the whole
 * panel can shrink to icons. The choices are remembered on this computer.
 */
export interface NavGroup {
  id: "home" | "pc" | "protect";
  /** Sub-groups (this computer has two); a group without them lists its pages directly. */
  parts?: { id: "state" | "care"; pages: Page[] }[];
  pages?: Page[];
}

export const NAV_TOP: Page[] = ["overview"];
export const NAV_GROUPS: NavGroup[] = [
  { id: "home", pages: ["home", "phone", "network", "wifi"] },
  {
    id: "pc",
    parts: [
      { id: "state", pages: ["monitoring", "timeline", "processes", "disk"] },
      { id: "care", pages: ["cleanup", "programs", "leftovers", "startup", "updates"] },
    ],
  },
  { id: "protect", pages: ["security", "privacy", "watcher"] },
];
export const NAV_BOTTOM: Page[] = ["widgets", "journal", "modules", "lab"];

/** Simple mode (1.0): fewer sections, each in its simple form. Care is one page that puts things in order. */
export const SIMPLE_TOP: Page[] = ["overview"];
// Six sections (1.2): is all OK (the top), speed, space, programs, safety, the home and the phone.
export const SIMPLE_GROUPS: NavGroup[] = [
  { id: "pc", pages: ["monitoring", "disk", "programs"] },
  { id: "protect", pages: ["security"] },
  { id: "home", pages: ["home", "phone"] },
];
export const SIMPLE_BOTTOM: Page[] = ["widgets", "journal", "modules"];

/** The panel's shape for a mode. */
export const navFor = (mode: "simple" | "full") =>
  mode === "simple" ? { top: SIMPLE_TOP, groups: SIMPLE_GROUPS, bottom: SIMPLE_BOTTOM } : { top: NAV_TOP, groups: NAV_GROUPS, bottom: NAV_BOTTOM };

export const groupPages = (g: NavGroup): Page[] => g.pages ?? g.parts?.flatMap((p) => p.pages) ?? [];
/** Every page the panel shows, in its order. */
export const NAV_ALL: Page[] = [...NAV_TOP, ...NAV_GROUPS.flatMap(groupPages), ...NAV_BOTTOM];
export const groupOf = (page: Page) => NAV_GROUPS.find((g) => groupPages(g).includes(page)) ?? SIMPLE_GROUPS.find((g) => groupPages(g).includes(page));

const KEY = "delpheye.nav";

interface NavState {
  /** Groups (and sub-groups, as "pc.state") folded shut. */
  folded: string[];
  pins: Page[];
  compact: boolean;
  search: boolean;
}

function load(): Pick<NavState, "folded" | "pins" | "compact"> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      folded: Array.isArray(v.folded) ? v.folded.filter((x: unknown) => typeof x === "string") : [],
      pins: Array.isArray(v.pins) ? v.pins.filter((x: unknown) => NAV_ALL.includes(x as Page)) : [],
      compact: v.compact === true,
    };
  } catch {
    return { folded: [], pins: [], compact: false };
  }
}

export const useNav = create<NavState>(() => ({ ...load(), search: false }));

function save() {
  const { folded, pins, compact } = useNav.getState();
  try {
    localStorage.setItem(KEY, JSON.stringify({ folded, pins, compact }));
  } catch {
    /* storage unavailable */
  }
}

export function toggleFold(id: string) {
  useNav.setState((s) => ({ folded: s.folded.includes(id) ? s.folded.filter((x) => x !== id) : [...s.folded, id] }));
  save();
}

export function togglePin(page: Page) {
  useNav.setState((s) => ({ pins: s.pins.includes(page) ? s.pins.filter((x) => x !== page) : [...s.pins, page] }));
  save();
}

export function setCompact(compact: boolean) {
  useNav.setState({ compact });
  save();
}

export const openSearch = (search = true) => useNav.setState({ search });

/** Finds sections by name in any language DelphEye speaks, its group's name too; best matches first. */
export function searchPages(query: string, names: (page: Page) => string[], groupNames: (page: Page) => string[]): Page[] {
  const q = query.trim().toLowerCase();
  if (!q) return NAV_ALL;
  const score = (page: Page) => {
    const own = names(page).map((n) => n.toLowerCase());
    if (own.some((n) => n.startsWith(q))) return 3;
    if (own.some((n) => n.split(/[\s-]+/).some((w) => w.startsWith(q)))) return 2;
    if (own.some((n) => n.includes(q))) return 1.5;
    if (groupNames(page).some((n) => n.toLowerCase().includes(q))) return 1;
    return 0;
  };
  return NAV_ALL.map((p) => [p, score(p)] as const)
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([p]) => p);
}
