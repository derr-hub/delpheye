import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Kind = "device" | "twin" | "heat" | "disk" | "autostart" | "crash" | "threat" | "sensor" | "guard" | "updates" | "home" | "message";
export const KINDS: Kind[] = ["device", "twin", "heat", "disk", "autostart", "crash", "threat", "sensor", "home"];


/** The registry as this version knows it, for when the core cannot be asked (it answers the same). */
export const KNOWN_KINDS: KindInfo[] = [
  { id: "heat", group: "pc", page: "monitoring", icon: "cpu", switchable: true },
  { id: "disk", group: "pc", page: "cleanup", icon: "disk", switchable: true },
  { id: "crash", group: "pc", page: "monitoring", icon: "zap", switchable: true },
  { id: "updates", group: "pc", page: "updates", icon: "package", switchable: false },
  { id: "threat", group: "security", page: "security", icon: "shield", switchable: true },
  { id: "autostart", group: "security", page: "startup", icon: "rocket", switchable: true },
  { id: "sensor", group: "security", page: "privacy", icon: "webcam", switchable: true },
  { id: "guard", group: "security", page: "security", icon: "shield", switchable: false },
  { id: "device", group: "network", page: "home", icon: "phone", switchable: true },
  { id: "twin", group: "network", page: "wifi", icon: "wifi", switchable: true },
  { id: "home", group: "network", page: "home", icon: "house", switchable: true },
  { id: "message", group: "network", page: "home", icon: "message", switchable: false },
];

/** Generated from the core's own types (src-tauri, `cargo test`): they cannot drift apart. */
import type { WatcherSettings } from "../bindings/WatcherSettings";
import type { KindInfo } from "../bindings/KindInfo";
export type Settings = WatcherSettings;
export type { KindInfo };

export interface Alert {
  id: number;
  at: number;
  kind: Kind;
  level: "info" | "warn" | "risk";
  values: Record<string, unknown>;
  read: boolean;
}

interface WatcherStore {
  settings: Settings | null;
  alerts: Alert[];
  autostart: boolean | null;
  kinds: KindInfo[];
}

export const useWatcher = create<WatcherStore>(() => ({ settings: null, alerts: [], autostart: null, kinds: KNOWN_KINDS }));

export const unread = (alerts: Alert[]) => alerts.filter((a) => !a.read).length;

export async function loadWatcher() {
  const [settings, alerts, autostart, kinds] = await Promise.all([
    invoke<Settings>("watcher_settings"),
    invoke<Alert[]>("watcher_alerts", { limit: 200 }),
    invoke<boolean>("watcher_autostart", { enable: null }).catch(() => null),
    invoke<KindInfo[]>("watcher_kinds").catch(() => null),
  ]);
  useWatcher.setState({ settings, alerts: alerts ?? [], autostart, kinds: kinds?.length ? kinds : KNOWN_KINDS });
}

export async function saveWatcher(patch: Partial<Settings>) {
  const current = useWatcher.getState().settings;
  if (!current) return;
  const settings = { ...current, ...patch };
  useWatcher.setState({ settings });
  await invoke("watcher_save", { settings });
}

export async function setAutostart(enable: boolean) {
  const autostart = await invoke<boolean>("watcher_autostart", { enable });
  useWatcher.setState({ autostart });
}

export async function readAll() {
  await invoke("watcher_read_all");
  useWatcher.setState((s) => ({ alerts: s.alerts.map((a) => ({ ...a, read: true })) }));
}

export const testNotification = () => invoke("watcher_test");

let started = false;
/** Loads the watcher's state and keeps the list current as alerts arrive. */
export function startWatcher(lang: string) {
  if (started) return;
  started = true;
  loadWatcher()
    .then(() => {
      // Notifications are written by the backend: tell it the interface language.
      if (useWatcher.getState().settings?.lang !== lang) saveWatcher({ lang });
    })
    .catch(console.error);
  listen("watcher:alert", () => invoke<Alert[]>("watcher_alerts", { limit: 200 }).then((alerts) => useWatcher.setState({ alerts })));
}
