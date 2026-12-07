import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { addLook } from "./eyeLook";

/** Advice on space (see src-tauri/src/space.rs). */
export interface GameAdvice {
  name: string;
  path: string;
  source: "steam" | "epic" | "gog";
  bytes: number;
  lastPlayed: number | null;
  installed: number | null;
  uninstall: string | null;
}

export interface OldFile {
  path: string;
  bytes: number;
  modified: number;
}

export interface Advice {
  idleGames: GameAdvice[];
  gamesBytes: number;
  gamesCount: number;
  recordingSince: number | null;
  downloads: string;
  oldDownloads: OldFile[];
  oldDownloadsBytes: number;
}

export const useSpace = create<{ advice: Advice | null; loading: boolean }>(() => ({ advice: null, loading: false }));

export async function loadSpace() {
  useSpace.setState({ loading: true });
  try {
    useSpace.setState({ advice: await invoke<Advice>("space_advice") });
  } finally {
    useSpace.setState({ loading: false });
  }
}

/** Moves the chosen old downloads to the Recycle Bin; returns how many went. */
export async function trashDownloads(paths: string[]) {
  const n = await invoke<number>("space_trash", { paths });
  await loadSpace();
  return n;
}

export const uninstallSteam = (uninstall: string) => invoke("space_uninstall_steam", { appid: uninstall.replace(/^steam:\/\/uninstall\//, "") });
export const showFolder = (path: string) => invoke("space_show", { path });

const GB = (b: number) => `${(b / 1_073_741_824).toFixed(1)} GB`;
const days = (u: number) => Math.round((Date.now() / 1000 - u) / 86_400);

// The Eye reads the same advice as plain lines.
addLook("space", async () => {
  const a = await invoke<Advice>("space_advice");
  const games = a.idleGames.slice(0, 8).map((g) => `${g.name} (${g.source}): ${GB(g.bytes)}, ${g.lastPlayed ? `last played ${days(g.lastPlayed)} days ago` : a.recordingSince ? `not played in the ${days(a.recordingSince)} days DelphEye has been recording` : "no record of play"}`);
  return [
    `Games installed: ${a.gamesCount}, ${GB(a.gamesBytes)} in all.`,
    games.length ? "Games not played for a month or more (removed in their own launcher; the Disk page has the buttons):" : "Every big game was played in the last month.",
    ...games.map((x) => `- ${x}`),
    a.oldDownloads.length ? `Downloads: ${a.oldDownloads.length} files untouched for half a year, ${GB(a.oldDownloadsBytes)} (the Disk page can move them to the Recycle Bin). Biggest: ${a.oldDownloads.slice(0, 4).map((f) => `${f.path.split("\\").pop()} ${GB(f.bytes)}`).join(", ")}` : "No old files in Downloads.",
    "For caches and leftovers of removed programs, look at the cleanup and leftovers sections.",
  ].join("\n");
});
