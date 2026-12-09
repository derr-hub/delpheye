import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface Package {
  name: string;
  id: string;
  version: string;
  available: string;
  source: string;
  /** winget only updates it when asked for it by name. */
  explicit: boolean;
  /** Kept up to date by its own launcher; not chosen by default. */
  ownUpdater: boolean;
}

export type RowState = { state: "running" } | { state: "done" } | { state: "failed"; reason: string; code: number };

export interface Auto {
  /** The Windows task is in place: no prompts. */
  ready: boolean;
  /** Updates install on their own once a day. */
  auto: boolean;
  last: number;
}

interface UpdatesState {
  phase: "idle" | "loading" | "list" | "installing";
  auto: Auto | null;
  /** The last run had no administrator rights. */
  noAdmin: boolean;
  list: Package[];
  error: string | null;
  checkedAt: number | null;
  rows: Record<string, RowState>;
}

export const useUpdates = create<UpdatesState>(() => ({ phase: "idle", auto: null, noAdmin: false, list: [], error: null, checkedAt: null, rows: {} }));

let listening = false;
function startEvents() {
  if (listening) return;
  listening = true;
  listen<{ id: string; state: "running" | "done" | "failed"; reason?: string; code?: number }>("updates:progress", ({ payload }) => {
    const row: RowState =
      payload.state === "failed" ? { state: "failed", reason: payload.reason ?? "failed", code: payload.code ?? -1 } : { state: payload.state };
    useUpdates.setState((s) => ({ rows: { ...s.rows, [payload.id]: row } }));
  });
  listen("updates:noadmin", () => useUpdates.setState({ noAdmin: true }));
}

export const loadAuto = () =>
  invoke<Auto>("updates_auto")
    .then((auto) => useUpdates.setState({ auto }))
    .catch(() => {});

/** Allows updates without prompts (one Windows prompt now), or removes that permission. */
export async function permitUpdates(on: boolean) {
  const auto = await invoke<Auto>("updates_permit", { on });
  useUpdates.setState({ auto });
}

export async function setAutoUpdates(on: boolean) {
  const auto = await invoke<Auto>("updates_auto_set", { on });
  useUpdates.setState({ auto });
}

export async function checkUpdates() {
  startEvents();
  useUpdates.setState({ phase: "loading", error: null });
  try {
    const list = (await invoke<Package[] | null>("updates_list")) ?? [];
    useUpdates.setState({ phase: "list", list, checkedAt: Date.now(), rows: {} });
  } catch (e) {
    useUpdates.setState({ phase: "idle", error: String(e) });
  }
}

export async function installUpdates(ids: string[]) {
  startEvents();
  useUpdates.setState((s) => {
    const rows = { ...s.rows };
    for (const id of ids) delete rows[id];
    return { phase: "installing", rows, noAdmin: false };
  });
  try {
    await invoke<string>("restore_before", { what: "updates" }).catch(() => "");
    await invoke("updates_install", { ids });
  } catch (e) {
    useUpdates.setState({ error: String(e) });
  }
  useUpdates.setState({ phase: "list" });
}

export const cancelUpdates = () => invoke("updates_cancel");

/** Closes the package's open programs and updates it again. */
export async function closeAndRetry(id: string) {
  startEvents();
  useUpdates.setState((s) => {
    const rows = { ...s.rows };
    delete rows[id];
    return { phase: "installing", rows };
  });
  try {
    await invoke("updates_close_and_retry", { id });
  } catch (e) {
    useUpdates.setState({ error: String(e) });
  }
  useUpdates.setState({ phase: "list" });
}
