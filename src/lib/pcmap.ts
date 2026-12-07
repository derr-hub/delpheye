/** The map of the PC: one record per program, from every source DelphEye has (see pcmap.rs). */

export interface Program {
  key: string;
  name: string;
  publisher: string | null;
  version: string | null;
  folder: string | null;
  exes: string[];
  bytes: number | null;
  installed: number | null;
  lastUsed: number | null;
  useMinutes: number;
  runs: number;
  crashes: number;
  autostart: string[];
  running: boolean;
  memory: number;
  online: boolean;
  game: boolean;
  source: "installed" | "game" | "portable";
  canUninstall: boolean;
  steamAppid: string | null;
}

export type Filter = "all" | "running" | "autostart" | "unused" | "online" | "games" | "crashes";
export type Sort = "size" | "recent" | "use";
const DAY = 86_400;

/** Not used for a month though installed for longer: a candidate to remove. */
export function unused(p: Program, now: number): boolean {
  const old = p.installed === null || now - p.installed > 30 * DAY;
  return old && !p.running && (p.lastUsed === null || now - p.lastUsed > 30 * DAY) && p.source !== "portable";
}

export function pick(list: Program[], filter: Filter, query: string, sort: Sort, now: number): Program[] {
  const q = query.trim().toLowerCase();
  const out = list.filter((p) => {
    if (q && !`${p.name} ${p.publisher ?? ""} ${p.exes.join(" ")}`.toLowerCase().includes(q)) return false;
    switch (filter) {
      case "running":
        return p.running;
      case "autostart":
        return p.autostart.length > 0;
      case "unused":
        return unused(p, now);
      case "online":
        return p.online;
      case "games":
        return p.game;
      case "crashes":
        return p.crashes > 0;
      default:
        return true;
    }
  });
  const by: Record<Sort, (p: Program) => number> = { size: (p) => p.bytes ?? 0, recent: (p) => (p.running ? Infinity : (p.lastUsed ?? 0)), use: (p) => p.useMinutes };
  return out.sort((a, b) => by[sort](b) - by[sort](a) || a.name.localeCompare(b.name));
}

