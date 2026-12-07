import { create } from "zustand";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { invoke } from "@tauri-apps/api/core";

type Phase = "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error";

interface State {
  phase: Phase;
  version: string | null;
  notes: string | null;
  /** 0–1 while downloading. */
  progress: number;
  error: string | null;
  /** Found by the look at start: the dialog opens by itself, in the middle of the window. */
  ask: boolean;
}

/** Release notes hold Ukrainian, a line "---", then English; this picks the reader's language. */
export function notesFor(notes: string, lang: string): string {
  const [uk, en] = notes.split(/\r?\n-{3,}\r?\n/);
  if (en === undefined) return notes.trim();
  return (lang.startsWith("en") ? en : uk).trim();
}

export const useUpdate = create<State>(() => ({ phase: "idle", version: null, notes: null, progress: 0, error: null, ask: false }));

let pending: Update | null = null;
const LAST_CHECK = "delpheye.updateChecked";
const DAY = 24 * 60 * 60 * 1000;

/** The hour of the daily look, local time. */
export const DAILY_HOUR = 9;

/**
 * Whether the daily look is due: the latest 9:00 that has passed (today's, or yesterday's before 9:00)
 * came after the last look. A PC that slept through 9:00 is due the moment it wakes.
 */
export function dailyDue(now: Date, lastCheck: number, hour = DAILY_HOUR): boolean {
  const slot = new Date(now);
  slot.setHours(hour, 0, 0, 0);
  if (now.getTime() < slot.getTime()) slot.setDate(slot.getDate() - 1);
  return lastCheck < slot.getTime();
}

const lastCheck = () => {
  try {
    return Number(localStorage.getItem(LAST_CHECK) ?? 0);
  } catch {
    return 0;
  }
};

/** Asks GitHub whether a newer release exists. `quiet` stays silent on errors; `ask` opens the dialog if one is found. */
export async function checkForUpdate(quiet = false, ask = false) {
  if (!("__TAURI_INTERNALS__" in window) || import.meta.env.DEV) return;
  useUpdate.setState({ phase: "checking", error: null });
  try {
    pending = await check();
    try {
      localStorage.setItem(LAST_CHECK, String(Date.now()));
    } catch {
      /* this session only */
    }
    useUpdate.setState(pending ? { phase: "available", version: pending.version, notes: pending.body ?? null, ask: ask && !skipped(pending.version) } : { phase: "none" });
  } catch (e) {
    useUpdate.setState(quiet ? { phase: "idle" } : { phase: "error", error: String(e) });
  }
}

let scheduled = false;
/**
 * Besides the look at every start: every day at 9:00, and right after the PC wakes if it slept through it.
 * A minute's tick notices both — a tick that comes much later than a minute means the PC was asleep.
 */
export function startUpdateSchedule() {
  if (scheduled) return;
  scheduled = true;
  let lastTick = Date.now();
  window.setInterval(() => {
    const now = Date.now();
    const woke = now - lastTick > 3 * 60_000;
    lastTick = now;
    const busy = ["checking", "downloading", "ready"].includes(useUpdate.getState().phase);
    if (!busy && dailyDue(new Date(now), lastCheck())) void checkForUpdate(true, true);
    else if (woke && !busy && now - lastCheck() > DAY) void checkForUpdate(true, true);
  }, 60_000);
}

const SKIP = "delpheye.updateLater";
/** "Later" once for a version: asked again at the next start, not again in this session. */
function skipped(version: string) {
  try {
    return sessionStorage.getItem(SKIP) === version;
  } catch {
    return false;
  }
}
export function later() {
  const v = useUpdate.getState().version;
  try {
    if (v) sessionStorage.setItem(SKIP, v);
  } catch {
    /* fine */
  }
  useUpdate.setState({ ask: false });
}

/** Downloads and installs the update, then restarts into the new version. */
export async function installUpdate() {
  if (!pending) return;
  let total = 0;
  let done = 0;
  useUpdate.setState({ phase: "downloading", progress: 0 });
  try {
    // The watchdog must let the installer close DelphEye (otherwise it starts it again and the install stops).
    await invoke("watchdog_stand_down").catch(() => {});
    await pending.downloadAndInstall((event) => {
      if (event.event === "Started") total = event.data.contentLength ?? 0;
      else if (event.event === "Progress") {
        done += event.data.chunkLength;
        useUpdate.setState({ progress: total ? done / total : 0 });
      } else if (event.event === "Finished") useUpdate.setState({ phase: "ready", progress: 1 });
    });
    await relaunch();
  } catch (e) {
    useUpdate.setState({ phase: "error", error: String(e) });
  }
}
