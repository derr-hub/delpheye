import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { call, findAll, loadNodes, myKeys, saveNodes, upgrade, type Node } from "./nodes";
import { add as addMsgs, markRead, messages, type Msg } from "./talk";
import { L, lang, uk } from "./lang";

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
  titleEn?: string;
  bodyEn?: string;
  /** Which kind of home event ("spoof", "canary", "forecast"…). */
  event?: string | null;
  /** A message: who wrote it, and to whom. */
  from?: string | null;
  to?: string | null;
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
  /** What it is to this home: "" (not sorted), "mine", "family", "guest", "stranger". */
  trust?: string;
  guestUntil?: number;
}

export interface Forecast {
  id: string;
  level: "info" | "warn" | "risk";
  titleUk: string;
  textUk: string;
  titleEn?: string;
  textEn?: string;
}

/** An alert's words in the app's language (older DelphEye sends one language only). */
export const titleOf = (a: { title: string; titleUk?: string; titleEn?: string }) => (uk() ? a.titleUk : a.titleEn) || a.title;
export const bodyOf = (a: { body: string; bodyUk?: string; bodyEn?: string }) => (uk() ? a.bodyUk : a.bodyEn) || a.body;
export const forecastTitle = (f: Forecast) => (uk() ? f.titleUk : f.titleEn || f.titleUk);
export const forecastText = (f: Forecast) => (uk() ? f.textUk : f.textEn || f.textUk);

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
  /** The other phones paired to the main PC (family members to write to). */
  phones: string[];
}

let state: State = { nodes: loadNodes(), live: {}, home: null, homeAlerts: [], homeAt: 0, watch: localStorage.getItem("companion.watch") !== "0", phones: [] };

/** Everything a machine told, into its conversation; messages from people into theirs. */
function ingest(n: Node, list: Alert[]) {
  const pcName = n.name;
  const events: Msg[] = [];
  for (const a of list) {
    const id = `a:${n.id}:${a.id}`;
    if (a.kind === "message") {
      const from = a.from ?? "";
      const chat = from && from !== pcName && state.phones.includes(from) ? `phone:${from}` : `${n.kind === "linux" ? "server" : "pc"}:${n.id}`;
      addMsgs(chat, [{ id, at: a.at, who: "them", text: bodyOf(a) }]);
    } else {
      events.push({ id, at: a.at, who: "event", title: titleOf(a), text: bodyOf(a), level: a.level });
    }
  }
  const chat = `${n.kind === "linux" ? "server" : "pc"}:${n.id}`;
  // The first look brings the machine's past: history, not something unread.
  const first = !messages(chat).length;
  addMsgs(chat, events);
  if (first && events.length) markRead(chat);
}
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

/**
 * The connection check, cheap by design: a device on the line is asked every 15 s; one that went quiet is
 * tried at its other addresses first (a laptop on cable and Wi-Fi has two), then less and less often
 * (5 s → 2 min), and only after several misses is the network looked through for where it went. Nothing
 * is asked while the app is in the background (the watch service brings the alerts then).
 */
const misses: Record<string, number> = {};
const due: Record<string, number> = {};
let lastLook = 0;
const BACKOFF = [5, 15, 30, 60, 120];

function keepNode(id: string, p: Partial<Node>) {
  const nodes = state.nodes.map((x) => (x.id === id ? { ...x, ...p } : x));
  saveNodes(nodes);
  set({ nodes });
}

export async function refresh(n: Node) {
  const hosts = [n.host, ...(n.hosts ?? []).filter((h) => h !== n.host)];
  let last = "";
  for (const host of hosts) {
    try {
      const status = await call<Record<string, any>>({ ...n, host }, "/status", {}, host === n.host ? 4000 : 2500);
      patch(n.id, { status, at: Date.now(), lost: false, forgotten: false });
      misses[n.id] = 0;
      due[n.id] = Date.now() + 15_000;
      // Where it answered, and every address it has now; the name it gives itself now.
      const addrs: string[] = Array.isArray(status.addresses) ? status.addresses : [];
      const p: Partial<Node> = {};
      if (host !== n.host) p.host = host;
      if (addrs.length && addrs.join() !== (n.hosts ?? []).join()) p.hosts = addrs;
      if (status.name && status.name !== n.name) p.name = status.name;
      if (Object.keys(p).length) keepNode(n.id, p);
      return;
    } catch (e) {
      last = String(e);
      if (last.includes("not-paired")) break;
    }
  }
  const m = (misses[n.id] = (misses[n.id] ?? 0) + 1);
  due[n.id] = Date.now() + BACKOFF[Math.min(m - 1, BACKOFF.length - 1)] * 1000;
  patch(n.id, { lost: true, forgotten: last.includes("not-paired") });
  // Several misses: look through the network (at most once in 2 minutes) for where it went.
  if (m >= 3 && !last.includes("not-paired") && Date.now() - lastLook > 120_000) {
    lastLook = Date.now();
    try {
      const found = (await findAll()).find((f) => f.name === n.name && f.port === n.port);
      if (found && found.host !== n.host) {
        keepNode(n.id, { host: found.host });
        misses[n.id] = 0;
        void refresh({ ...n, host: found.host });
      }
    } catch {
      /* the next turn tries again */
    }
  }
}

/** "Check now": every device at once, as if all were due, and a look through the network if any is missing. */
export async function checkNow() {
  lastLook = 0;
  await Promise.all(state.nodes.map((n) => refresh(n)));
  if (state.nodes.some((n) => state.live[n.id]?.lost)) {
    lastLook = Date.now();
    try {
      const all = await findAll();
      for (const n of state.nodes.filter((x) => state.live[x.id]?.lost)) {
        const f = all.find((x) => x.name === n.name && x.port === n.port);
        if (f) {
          keepNode(n.id, { host: f.host });
          await refresh({ ...n, host: f.host });
        }
      }
    } catch {
      /* nothing more to try */
    }
  }
  void refreshHome();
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
    patch(n.id, { alerts: r.alerts.filter((a) => a.kind !== "message") });
    ingest(n, r.alerts);
    const s = seen();
    const last = s[n.id];
    const top = Math.max(0, ...r.alerts.map((a) => a.id));
    if (top > (last ?? -1)) {
      s[n.id] = top;
      localStorage.setItem(SEEN, JSON.stringify(s));
      // The background watch tells them itself; without it, the app does while it is open.
      if (last !== undefined && !state.watch && notifyOk) {
        for (const a of r.alerts.filter((x) => x.id > last).slice(0, 3).reverse()) sendNotification({ title: titleOf(a), body: `${n.name} · ${bodyOf(a)}` });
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
  if (pc) {
    try {
      const r = await call<{ phones: string[] }>(pc, "/phones");
      set({ phones: r.phones });
    } catch {
      /* an older DelphEye: no family chats */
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
  // PCs paired before 0.10 move to the secure link, once each.
  void (async () => {
    for (const n of state.nodes) {
      const moved = await upgrade(n).catch(() => null);
      if (moved) {
        const nodes = state.nodes.map((x) => (x.id === n.id ? moved : x));
        saveNodes(nodes);
        set({ nodes });
        void syncWatch();
      }
    }
  })();
  const tellings = () => !document.hidden && state.nodes.forEach((n) => void alerts(n));
  state.nodes.forEach((n) => void refresh(n));
  tellings();
  void refreshHome();
  // Each device when it is due (see refresh); nothing while the app is in the background.
  window.setInterval(() => {
    if (document.hidden) return;
    const t = Date.now();
    for (const n of state.nodes) if ((due[n.id] ?? 0) <= t) {
      due[n.id] = t + 60_000;
      void refresh(n);
    }
  }, 2500);
  window.setInterval(tellings, 20_000);
  window.setInterval(() => !document.hidden && void refreshHome(), 60_000);
  // Back in front: look at once instead of waiting for the next turn.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void checkNow();
  });
  void syncWatch();
}

/** The background watch (Android's service) follows the list of nodes and the switch. */
export async function syncWatch(on = state.watch) {
  localStorage.setItem("companion.watch", on ? "1" : "0");
  set({ watch: on });
  try {
    // The watch seals its requests to a PC's key itself, with this phone's key (both stay on the phone).
    const me = state.nodes.some((n) => n.key) ? (await myKeys()).private : undefined;
    await invoke("watch", { nodes: state.nodes.map((n) => ({ id: n.id, name: n.name, host: n.host, port: n.port, token: n.token, key: n.key, me: n.key ? me : undefined })), lang: lang(), on: on && state.nodes.length > 0 });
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
      return { name: `${n.name} (${n.kind === "linux" ? L("сервер", "server") : L("ПК", "PC")})`, online: !!s && !l.lost, cpu: s?.cpu ?? null, ram: s?.ram ?? null, temp: s?.cpuTemp ?? null, disk: worst, alerts: (l?.alerts ?? []).filter((a) => a.at > day && a.level !== "info").length };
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
