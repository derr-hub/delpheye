import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { call, loadNodes, saveNodes, type Node } from "./nodes";

/**
 * The home as the phone sees it: every paired PC and server, how each is right now, their alerts, and the
 * network seen from the main PC (and the servers). One place that asks, so every screen shows the same.
 */

export interface Alert {
  id: number;
  at: number;
  kind: string;
  level: "info" | "warn" | "risk";
  title: string;
  body: string;
  titleUk?: string;
  bodyUk?: string;
  /** Which kind of home event ("spoof", "canary", "forecast"…). */
  event?: string | null;
}

export interface Live {
  status: Record<string, any> | null;
  at: number;
  lost: boolean;
  forgotten: boolean;
  alerts: Alert[];
}

export interface Device {
  mac: string;
  ip: string;
  name: string;
  nameFrom?: string;
  maker?: string | null;
  kind: string;
  ports: number[];
  firstSeen: number;
  lastSeen: number;
  online: boolean;
  trusted: boolean;
  watched: boolean;
  randomMac: boolean;
  thisPc: boolean;
  gateway: boolean;
  /** The node it was seen by. */
  by?: string;
  /** A phone with the DelphEye app at this address: it can get messages. */
  app?: string | null;
  /** This PC's other addresses (a cable and Wi-Fi). */
  also?: string[];
}

export interface Forecast {
  id: string;
  level: "info" | "warn" | "risk";
  titleUk: string;
  textUk: string;
}

export interface HomeView {
  devices: Device[];
  nets: { own: string; gateway: string; adapter: string; dns: string[] }[];
  lastScan: number;
  upnp: { protocol: string; external: number; client: string; internal: number; description: string }[] | null;
  canary: boolean;
  canaryPorts: number[];
  signins: boolean;
  forecast: Forecast[];
  /** The first look; devices seen then were already here. */
  learnedAt?: number;
}

/** Joined the network in the last day (not one of those found on the very first look). */
export const isNew = (d: Device, h: HomeView | null) => !d.thisPc && d.firstSeen > Date.now() / 1000 - 86400 && d.firstSeen > (h?.learnedAt ?? 0) + 60;

interface State {
  nodes: Node[];
  live: Record<string, Live>;
  home: HomeView | null;
  homeAlerts: Alert[];
  homeAt: number;
  watch: boolean;
}

let state: State = { nodes: loadNodes(), live: {}, home: null, homeAlerts: [], homeAt: 0, watch: localStorage.getItem("companion.watch") !== "0" };
const listeners = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The whole home state; it changes as a new object, so components re-render only when something did. */
export function useHub(): State {
  return useSyncExternalStore(subscribe, () => state);
}
export const hub = () => state;

/** The PC that answers for the home (the network, the Eye): the first paired PC. */
export const mainPc = (s: State = state) => s.nodes.find((n) => n.kind === "pc") ?? null;

export function addNode(n: Node) {
  const nodes = [...state.nodes.filter((x) => x.id !== n.id && !(x.name === n.name && x.port === n.port)), n];
  saveNodes(nodes);
  set({ nodes });
  void refresh(n);
  void alerts(n);
  void refreshHome();
  void syncWatch();
}

export function removeNode(id: string) {
  const nodes = state.nodes.filter((n) => n.id !== id);
  saveNodes(nodes);
  const live = { ...state.live };
  delete live[id];
  set({ nodes, live, home: mainPc({ ...state, nodes }) ? state.home : null });
  void syncWatch();
}

function patch(id: string, p: Partial<Live>) {
  const was = state.live[id] ?? { status: null, at: 0, lost: false, forgotten: false, alerts: [] };
  set({ live: { ...state.live, [id]: { ...was, ...p } } });
}

export async function refresh(n: Node) {
  try {
    const status = await call<Record<string, any>>(n, "/status");
    patch(n.id, { status, at: Date.now(), lost: false, forgotten: false });
    // The name the machine gives itself now (a PC renamed, a server's host name).
    if (status.name && status.name !== n.name) {
      const nodes = state.nodes.map((x) => (x.id === n.id ? { ...x, name: status.name } : x));
      saveNodes(nodes);
      set({ nodes });
    }
  } catch (e) {
    const s = String(e);
    patch(n.id, { lost: true, forgotten: s.includes("not-paired") });
  }
}

const SEEN = "companion.seen";
const seen = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? "{}");
  } catch {
    return {};
  }
};
let notifyOk = false;

async function alerts(n: Node) {
  try {
    const r = await call<{ alerts: Alert[] }>(n, "/alerts", { after: 0 });
    patch(n.id, { alerts: r.alerts });
    const s = seen();
    const last = s[n.id];
    const top = Math.max(0, ...r.alerts.map((a) => a.id));
    if (top > (last ?? -1)) {
      s[n.id] = top;
      localStorage.setItem(SEEN, JSON.stringify(s));
      // The background watch tells them itself; without it, the app does while it is open.
      if (last !== undefined && !state.watch && notifyOk) {
        for (const a of r.alerts.filter((x) => x.id > last).slice(0, 3).reverse()) sendNotification({ title: a.titleUk || a.title, body: `${n.name} · ${a.bodyUk || a.body}` });
      }
    }
  } catch {
    /* the status says it is out of reach */
  }
}

export async function refreshHome() {
  const pc = mainPc();
  const devices: Device[] = [];
  let home: HomeView | null = null;
  let homeAlerts: Alert[] = [];
  if (pc) {
    try {
      const r = await call<{ home: HomeView; alerts: Alert[] }>(pc, "/home", {}, 15000);
      home = r.home;
      homeAlerts = r.alerts;
      devices.push(...r.home.devices.map((d) => ({ ...d, by: pc.name })));
    } catch {
      home = state.home;
    }
  }
  // What the servers see that the PC does not (they watch while the PCs sleep).
  for (const s of state.nodes.filter((n) => n.kind === "linux")) {
    try {
      const r = await call<{ home: { devices: { ip: string; mac: string; gateway: boolean; firstSeen: number }[] } }>(s, "/home");
      for (const d of r.home.devices) {
        if (!devices.some((x) => x.mac === d.mac)) devices.push({ mac: d.mac, ip: d.ip, name: "", kind: d.gateway ? "router" : "unknown", ports: [], firstSeen: d.firstSeen, lastSeen: Date.now() / 1000, online: true, trusted: false, watched: false, randomMac: false, thisPc: false, gateway: d.gateway, by: s.name });
      }
    } catch {
      /* out of reach */
    }
  }
  set({ home: home ? { ...home, devices } : devices.length ? ({ devices, nets: [], lastScan: 0, upnp: null, canary: false, canaryPorts: [], signins: false, forecast: [] } as HomeView) : null, homeAlerts, homeAt: Date.now() });
}

let started = false;
/** Asks every node now and then while the app is open. */
export function start() {
  if (started) return;
  started = true;
  (async () => {
    notifyOk = (await isPermissionGranted()) || (await requestPermission()) === "granted";
  })().catch(() => {});
  const all = () => state.nodes.forEach((n) => void refresh(n));
  const tellings = () => state.nodes.forEach((n) => void alerts(n));
  all();
  tellings();
  void refreshHome();
  window.setInterval(all, 8000);
  window.setInterval(tellings, 20_000);
  window.setInterval(() => void refreshHome(), 60_000);
  void syncWatch();
}

/** The background watch (Android's service) follows the list of nodes and the switch. */
export async function syncWatch(on = state.watch) {
  localStorage.setItem("companion.watch", on ? "1" : "0");
  set({ watch: on });
  try {
    await invoke("watch", { nodes: state.nodes.map((n) => ({ id: n.id, name: n.name, host: n.host, port: n.port, token: n.token })), lang: "uk", on: on && state.nodes.length > 0 });
  } catch {
    /* not on Android */
  }
}

/** A short summary of every node, for the Eye on the main PC. */
export function nodesForEye() {
  const main = mainPc();
  return state.nodes
    .filter((n) => n.id !== main?.id)
    .map((n) => {
      const l = state.live[n.id];
      const s = l?.status;
      const disks: { used: number; total: number }[] = s?.disks ?? [];
      const worst = disks.length ? Math.max(...disks.map((d) => (d.used / Math.max(1, d.total)) * 100)) : s?.diskTotal ? 100 - (s.diskFree / s.diskTotal) * 100 : null;
      const day = Date.now() / 1000 - 86400;
      return { name: `${n.name} (${n.kind === "linux" ? "сервер" : "ПК"})`, online: !!s && !l.lost, cpu: s?.cpu ?? null, ram: s?.ram ?? null, temp: s?.cpuTemp ?? null, disk: worst, alerts: (l?.alerts ?? []).filter((a) => a.at > day && a.level !== "info").length };
    });
}

/** How the whole home is, from every node's alerts: "calm", "check" or "alarm". */
export function verdict(s: State = state): { level: "calm" | "check" | "alarm"; risky: Alert[] } {
  const now = Date.now() / 1000;
  const all = [...Object.values(s.live).flatMap((l) => l.alerts), ...s.homeAlerts];
  // A forecast is something to see to, not an alarm.
  const risky = all.filter((a) => a.level === "risk" && a.event !== "forecast" && now - a.at < 3600);
  if (risky.length) return { level: "alarm", risky };
  const warn = all.filter((a) => (a.level === "warn" || a.event === "forecast") && now - a.at < 6 * 3600);
  const down = s.nodes.some((n) => s.live[n.id]?.lost);
  return { level: warn.length || down ? "check" : "calm", risky: warn };
}
