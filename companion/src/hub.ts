import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { call, findAll, hello, loadNodes, myKeys, saveNodes, setRelay, upgrade, type Node } from "./nodes";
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
  /** From a group kept quiet: in the history, without a notification. */
  quiet?: boolean;
  /** A message from the Eye (a found cause, a report): Markdown, into the Eye's conversation. */
  eye?: boolean;
  /** The Eye asks, with answers to tap (2.0). */
  choices?: { label: string; route?: string; body?: Record<string, unknown>; ask?: string }[] | null;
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
  /** The home's groups (kept on the centre; 0.11 and later). */
  groups?: Group[];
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
  /** This phone's role in the home, as the home's PC knows it (1.0); null before it answered. */
  role: Role | null;
  /** A newer version of this app, served by a PC of the home (1.1). */
  update: { version: string; url: string; pc: string } | null;
}

export type Role = "admin" | "family" | "child" | "guest";

/**
 * The last picture of the home, kept on the phone: away from home (or before the first answer) the app shows
 * it, marked with when it was taken, instead of an empty screen.
 */
const SNAP = "companion.snapshot";
interface Snapshot {
  live: Record<string, Live>;
  home: HomeView | null;
  homeAlerts: Alert[];
  homeAt: number;
  at: number;
}
function loadSnapshot(): Snapshot | null {
  try {
    const s = JSON.parse(localStorage.getItem(SNAP) ?? "null") as Snapshot | null;
    // Older than a week: no longer a picture of the home.
    return s && Date.now() - s.at < 7 * 86_400_000 ? s : null;
  } catch {
    return null;
  }
}
const snap = loadSnapshot();
/** When the picture on screen was taken, while it is the kept one (0 once the home answered). */
export let snapshotAt = snap?.at ?? 0;

let state: State = {
  update: null,
  nodes: loadNodes(),
  // The kept picture is shown as last seen: out of touch until the device answers again.
  live: Object.fromEntries(Object.entries(snap?.live ?? {}).map(([k, v]) => [k, { ...v, lost: true }])),
  home: snap?.home ?? null,
  homeAlerts: snap?.homeAlerts ?? [],
  homeAt: snap?.homeAt ?? 0,
  watch: localStorage.getItem("companion.watch") !== "0",
  phones: [],
  role: (localStorage.getItem("companion.role") as Role | null) ?? null,
};

let saving = 0;
function keepSnapshot() {
  window.clearTimeout(saving);
  saving = window.setTimeout(() => {
    const live = Object.fromEntries(Object.entries(state.live).filter(([, l]) => l.status && !l.lost));
    if (!Object.keys(live).length && !state.home) return;
    const was = loadSnapshot();
    try {
      localStorage.setItem(SNAP, JSON.stringify({ live: { ...(was?.live ?? {}), ...live }, home: state.home ?? was?.home ?? null, homeAlerts: state.homeAlerts.slice(0, 40), homeAt: state.homeAt, at: Date.now() }));
    } catch {
      /* storage full: the picture is a nicety */
    }
  }, 1500);
}

/** Everything a machine told, into its conversation; messages from people into theirs. */
function ingest(n: Node, list: Alert[]) {
  const pcName = n.name;
  const events: Msg[] = [];
  for (const a of list) {
    const id = `a:${n.id}:${a.id}`;
    if (a.kind === "message") {
      const from = a.from ?? "";
      const chat = a.eye ? "eye" : from && from !== pcName && state.phones.includes(from) ? `phone:${from}` : `${n.kind === "linux" ? "server" : "pc"}:${n.id}`;
      addMsgs(chat, [{ id, at: a.at, who: "them", text: bodyOf(a), choices: a.choices ?? undefined }]);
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
  // A device answered: what is on screen is live now, and the picture is kept for next time.
  if (p.live && Object.values(state.live).some((l) => l.status && !l.lost)) snapshotAt = 0;
  if (p.live || p.home) {
    keepSnapshot();
    pushWidget();
  }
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

/** The PC whose picture of the home the phone shows: the home's centre if it is a PC, else the first PC. */
export const mainPc = (s: State = state) => {
  const pcs = s.nodes.filter((n) => n.kind === "pc");
  return pcs.find((n) => s.live[n.id]?.status?.role?.role === "centre" && s.live[n.id]?.status?.role?.at > 0) ?? pcs[0] ?? null;
};

// ───────────────────────── the home's centre (0.11) ─────────────────────────

/** A device's place in the home, as it said in its last status: "centre", "member", or unknown (older). */
export const roleOf = (id: string): "centre" | "member" | null => state.live[id]?.status?.role?.role ?? null;

const CENTRE = "companion.centre";
/** The centre the phone chose (a node id): a device out of touch at the time is told when it is back. */
export const chosenCentre = () => localStorage.getItem(CENTRE);

/** The home's devices as the centre and its members should know each other: names, keys, addresses. */
const peersFor = (centre: Node) =>
  state.nodes
    .filter((x) => x.key)
    .map((x) => ({ name: x.name, key: x.key, hosts: [...new Set([x.host, ...(x.hosts ?? [])])], port: x.port, kind: x.kind, role: x.id === centre.id ? "centre" : "member" }));

async function tellRole(n: Node, centre: Node) {
  const role = n.id === centre.id ? "centre" : "member";
  // The phone introduces them: the centre learns its members, each member its centre.
  await call(n, "/role/set", { role, centre: centre.name, peers: peersFor(centre).filter((p) => p.key !== n.key) });
}

/**
 * Makes `id` the home's centre: it watches the network for everyone; every other PC and server becomes a member
 * and leaves the network's alerts to it. Returns the devices that could not be told now (out of touch, or a
 * version without roles); those out of touch are told as soon as they are back.
 */
export async function setCentre(id: string): Promise<{ name: string; why: string }[]> {
  const centre = state.nodes.find((n) => n.id === id);
  if (!centre) return [];
  localStorage.setItem(CENTRE, id);
  const failed: { name: string; why: string }[] = [];
  await Promise.all(
    state.nodes.map(async (n) => {
      try {
        await tellRole(n, centre);
      } catch (e) {
        failed.push({ name: n.name, why: String(e) });
      }
    }),
  );
  await Promise.all(state.nodes.map((n) => refresh(n)));
  void refreshHome();
  return failed;
}

/** The home has no chosen centre any more: every device is its own again. */
export async function clearCentre(): Promise<{ name: string; why: string }[]> {
  localStorage.removeItem(CENTRE);
  const failed: { name: string; why: string }[] = [];
  await Promise.all(
    state.nodes.map(async (n) => {
      try {
        await call(n, "/role/set", { role: "none", peers: [] });
      } catch (e) {
        failed.push({ name: n.name, why: String(e) });
      }
    }),
  );
  await Promise.all(state.nodes.map((n) => refresh(n)));
  return failed;
}

/** After a status: a device that missed the phone's choice of centre (it was off) is told now. */
function catchUp(n: Node, status: Record<string, any>) {
  const id = chosenCentre();
  const centre = id ? state.nodes.find((x) => x.id === id) : null;
  if (!centre || !status.role) return;
  const want = n.id === centre.id ? "centre" : "member";
  if (status.role.role !== want || status.role.at === 0) void tellRole(n, centre).catch(() => {});
}

// ───────────────────────── groups ─────────────────────────

export interface Group {
  id: string;
  name: string;
  macs: string[];
  quiet: boolean;
  /** Off the router's Wi-Fi now; a daily pause ("22:00"–"07:00"). */
  wifiOff?: boolean;
  pause?: { from: string; to: string } | null;
  /** Off the Wi-Fi until then (Unix seconds): a pause for a while from the phone. */
  offUntil?: number | null;
}

/** Saves the home's groups on the main PC (the centre): every phone of the family sees the same. */
export async function saveGroups(groups: Group[]) {
  const pc = mainPc();
  if (!pc) throw new Error("no-pc");
  const r = await call<{ groups: Group[] }>(pc, "/home/groups", { groups });
  if (state.home) set({ home: { ...state.home, groups: r.groups } });
  return r.groups;
}

/** One step on every device of a group: whose they are, watch them, keep quiet about them. */
export async function groupAct(id: string, action: "trust" | "watch" | "quiet" | "wifi" | "pause", extra: Record<string, unknown> = {}) {
  const pc = mainPc();
  if (!pc) throw new Error("no-pc");
  const r = await call<{ groups: Group[]; home: HomeView }>(pc, "/home/group/act", { id, action, ...extra });
  set({ home: r.home ? { ...r.home, groups: r.groups } : state.home });
}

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

/** The centre that can stand for the whole home (0.12): a PC on the link, chosen as centre, that says its power. */
export function hubCentre(s: State = state): Node | null {
  return s.nodes.find((n) => n.kind === "pc" && n.key && roleOf(n.id) === "centre" && s.live[n.id]?.status?.role?.at > 0 && s.live[n.id]?.status?.power) ?? null;
}

// The centre carries requests to devices the phone cannot reach itself.
setRelay((node) => {
  const c = hubCentre();
  return c && c.key !== node.key ? c : null;
});

/** Alerts that arrived (by events or by asking): into the device's list and conversation, told if new. */
function takeAlerts(n: Node, list: Alert[], replace = false) {
  const was = state.live[n.id]?.alerts ?? [];
  const merged = replace ? list : [...list, ...was.filter((a) => !list.some((b) => b.id === a.id))].sort((x, y) => y.id - x.id).slice(0, 60);
  patch(n.id, { alerts: merged.filter((a) => a.kind !== "message") });
  ingest(n, list);
  const s = seen();
  const last = s[n.id];
  const top = Math.max(0, ...list.map((a) => a.id));
  if (top > (last ?? -1)) {
    s[n.id] = top;
    localStorage.setItem(SEEN, JSON.stringify(s));
    // The background watch tells them itself; without it, the app does while it is open.
    if (last !== undefined && !state.watch && notifyOk) {
      for (const a of list.filter((x) => x.id > last && !x.quiet).slice(0, 3).reverse()) sendNotification({ title: titleOf(a), body: `${n.name} · ${bodyOf(a)}` });
    }
  }
}

/** When the centre's events last came: while they flow, the phone does not ask every device itself. */
let eventsAt = 0;
const eventsFlow = () => Date.now() - eventsAt < 40_000;

/** What the centre said about every member: state and power, in place of asking each one. */
function takeMembers(members: { key: string; power: string; status: Record<string, any> | null; seen: number }[]) {
  for (const m of members) {
    const n = state.nodes.find((x) => x.key && x.key === m.key);
    if (!n) continue;
    if (m.power === "active" && m.status && Object.keys(m.status).length) {
      patch(n.id, { status: { ...m.status, power: "active" }, at: Date.now(), lost: false, forgotten: false });
      // Seen through the centre: no need to ask it directly for a while.
      due[n.id] = Date.now() + 60_000;
    } else {
      patch(n.id, { lost: true, status: { ...(state.live[n.id]?.status ?? {}), power: m.power } });
    }
  }
}

/**
 * The phone waits on the centre for what happens anywhere in the home: the answer comes the moment there is
 * news, then the phone asks again at once. Nothing is asked while the app is in the background.
 */
let eventsOn = false;
async function eventsLoop() {
  if (eventsOn) return;
  eventsOn = true;
  let seq = 0;
  let own = -1;
  for (;;) {
    const c = hubCentre();
    if (!c || document.hidden) {
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    try {
      const r = await call<{ seq: number; members: any[]; memberAlerts: (Alert & { nodeKey: string })[]; alerts: Alert[] }>(c, "/events", { after: seq, own: Math.max(0, own), wait: seq ? 25 : 0 }, 32_000);
      eventsAt = Date.now();
      seq = r.seq;
      takeMembers(r.members ?? []);
      if (r.alerts?.length) {
        takeAlerts(c, r.alerts);
        own = Math.max(own, ...r.alerts.map((a) => a.id));
      }
      const byNode = new Map<string, Alert[]>();
      for (const a of r.memberAlerts ?? []) byNode.set(a.nodeKey, [...(byNode.get(a.nodeKey) ?? []), a]);
      for (const [key, list] of byNode) {
        const n = state.nodes.find((x) => x.key === key);
        if (n) takeAlerts(n, list);
      }
    } catch {
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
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

/** Devices being asked now: a second check of the same one (the app coming back to front) waits its turn. */
const asking = new Set<string>();

export async function refresh(n: Node) {
  if (asking.has(n.id)) return;
  asking.add(n.id);
  try {
    await refreshOnce(n);
  } finally {
    asking.delete(n.id);
  }
}

async function refreshOnce(n: Node) {
  const hosts = [n.host, ...(n.hosts ?? []).filter((h) => h !== n.host)];
  let last = "";
  for (const host of hosts) {
    try {
      const status = await call<Record<string, any>>({ ...n, host }, "/status", {}, host === n.host ? 4000 : 2500);
      patch(n.id, { status, at: Date.now(), lost: false, forgotten: false });
      catchUp(n, status);
      // Kept for when it sleeps: where to send the "wake up" packet.
      if (Array.isArray(status.wake) && status.wake.length) localStorage.setItem(`companion.wake.${n.id}`, JSON.stringify(status.wake));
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
  // One slow answer (a PC busy with a game, Wi-Fi waking with the phone) is not "not answering": the second
  // miss in a row is. A refused pairing is said at once.
  const seenBefore = !!state.live[n.id]?.status && !state.live[n.id]?.lost;
  if (m >= 2 || !seenBefore || last.includes("not-paired")) patch(n.id, { lost: true, forgotten: last.includes("not-paired") });
  else due[n.id] = Date.now() + 3000;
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
    takeAlerts(n, r.alerts, true);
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
      const r = await call<{ phones: string[]; role?: Role | null }>(pc, "/phones");
      // A PC before 1.0 has no roles: everyone is an admin there.
      const role: Role = r?.role ?? "admin";
      localStorage.setItem("companion.role", role);
      set({ phones: Array.isArray(r?.phones) ? r.phones : [], role });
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
  // Alerts: from the centre's events while they flow; else each device is asked itself.
  const tellings = () => !document.hidden && state.nodes.forEach((n) => (!eventsFlow() || !n.key ? void alerts(n) : undefined));
  void eventsLoop();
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
  void refreshPresence();
  window.setInterval(() => !document.hidden && void refreshPresence(), 60_000);
  void checkUpdate();
  window.setInterval(() => !document.hidden && void checkUpdate(), 3_600_000);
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
    await invoke("watch", { nodes: state.nodes.map((n) => ({ id: n.id, name: n.name, host: n.host, port: n.port, token: n.token, key: n.key, me: n.key ? me : undefined })), lang: lang(), on: on && state.nodes.length > 0, quiet: quietHours() });
  } catch {
    /* not on Android */
  }
}

// ───────────────────────── quiet hours, presence, widgets ─────────────────────────

const QUIET = "companion.quiet";
/** Quiet hours, "22:00-07:00": alerts then come without a sound, except threats. Empty: none. */
export const quietHours = () => localStorage.getItem(QUIET) ?? "22:00-07:00";
export function setQuietHours(v: string) {
  localStorage.setItem(QUIET, v);
  void syncWatch();
}

const PRESENCE = "companion.presence";
/** This phone agreed to show the family when it is at home (off until its owner turns it on). */
export const sharesPresence = () => localStorage.getItem(PRESENCE) === "1";
export async function setPresence(on: boolean) {
  localStorage.setItem(PRESENCE, on ? "1" : "0");
  const pc = mainPc();
  if (pc) await call(pc, "/presence/set", { on });
  void refreshPresence();
}

/** Who is at home now: the family's phones whose owners agreed to show it. */
export interface Presence {
  name: string;
  home: boolean;
  since: number;
}
let presence: Presence[] = [];
export const presenceList = () => presence;
export async function refreshPresence() {
  const pc = mainPc();
  if (!pc) return;
  try {
    const r = await call<{ people: Presence[] }>(pc, "/presence");
    presence = Array.isArray(r?.people) ? r.people : [];
    set({});
  } catch {
    /* an older PC: no presence */
  }
}

/** What the device widget shows besides the load (1.2.2): the card, the disk, the network, how long it runs. */
function widgetExtras(st: Record<string, any> | null | undefined): Record<string, unknown> {
  if (!st) return {};
  const x: Record<string, unknown> = {};
  for (const k of ["gpu", "gpuTemp", "diskFree", "diskTotal", "netRx", "netTx", "uptime"]) if (typeof st[k] === "number") x[k] = st[k];
  if (st.battery && typeof st.battery.percent === "number") x.battery = st.battery;
  const top = Array.isArray(st.busy) ? st.busy[0] : null;
  if (top?.name) x.top = { name: String(top.name).replace(/\.exe$/i, ""), cpu: Math.round(top.cpu ?? 0) };
  // A Linux server tells its disks one by one: the fullest stands for all.
  if (x.diskFree === undefined && Array.isArray(st.disks) && st.disks.length) {
    const d = [...st.disks].sort((a, b) => b.used / Math.max(1, b.total) - a.used / Math.max(1, a.total))[0];
    x.diskFree = d.total - d.used;
    x.diskTotal = d.total;
  }
  return x;
}

/** The picture for the home-screen widgets, while the app is open and sees the home. */
let widgetAt = 0;
const cpuHist: Record<string, number[]> = {};
function pushWidget() {
  if (Date.now() - widgetAt < 20_000) return;
  widgetAt = Date.now();
  const v = verdict(state);
  const devices = state.nodes.map((n) => {
    const l = state.live[n.id];
    const st = l?.status;
    const power = st?.power as string | undefined;
    if (typeof st?.cpu === "number" && l && !l.lost) {
      const h = (cpuHist[n.id] ??= []);
      h.push(Math.round(st.cpu));
      if (h.length > 30) h.shift();
    }
    return { id: n.id, name: n.name, kind: n.kind, state: !l ? "lost" : !l.lost ? "active" : power === "asleep" ? "asleep" : power === "off" ? "off" : "lost", cpu: st?.cpu ?? 0, ram: st?.ram ?? 0, ...(st?.cpuTemp ? { temp: st.cpuTemp } : {}), ...(st?.game?.name ? { game: st.game.name, fps: st.fps ?? null } : {}), hist: cpuHist[n.id] ?? [], wake: wakeOf(n.id), ...widgetExtras(st) };
  });
  const alerts = [...Object.entries(state.live).flatMap(([id, l]) => l.alerts.map((a) => ({ a, node: state.nodes.find((n) => n.id === id)?.name ?? "" }))), ...state.homeAlerts.map((a) => ({ a, node: L("Дім", "Home") }))]
    .filter(({ a }) => !a.quiet && a.kind !== "message")
    .sort((x, y) => y.a.at - x.a.at)
    .slice(0, 3)
    .map(({ a, node }) => ({ title: titleOf(a), node, at: a.at, level: a.level }));
  // For the network, child and remote widgets (2.0): the home's newest unsorted device, the child's group, who I am.
  const all = state.home?.devices ?? [];
  // Sorted as the app shows them: the router and devices marked trusted are the home's own, not "new".
  const own = (d: Device) => d.trust === "mine" || d.trust === "family" || d.trusted || d.thisPc || d.gateway;
  const unsortedNow = all.filter((d) => !d.trust && !own(d) && d.online).sort((a, b) => b.firstSeen - a.firstSeen);
  const tOf = (d: Device) => (d.trust === "stranger" ? "stranger" : d.trust === "guest" ? "guest" : own(d) ? "mine" : "new");
  const order = { new: 0, stranger: 1, guest: 2, mine: 3 } as const;
  const list = all
    .filter((d) => d.online)
    .sort((a, b) => order[tOf(a)] - order[tOf(b)] || Number(b.thisPc) - Number(a.thisPc) || (a.name || a.ip).localeCompare(b.name || b.ip))
    .slice(0, 6)
    .map((d) => ({ name: d.name || d.maker || d.ip, ip: d.ip, t: tOf(d), pc: d.thisPc, router: d.gateway }));
  const kid = (state.home?.groups ?? []).find((g) => /дит|kid|child|діт|син|доч/i.test(g.name));
  const home = { online: all.filter((d) => d.online).length, strangers: all.filter((d) => d.trust === "stranger" && d.online).length, guests: all.filter((d) => d.trust === "guest" && d.online).length, mine: all.filter((d) => own(d) && d.online).length, list, fresh: unsortedNow.slice(0, 1).map((d) => ({ mac: d.mac, name: d.name || d.maker || d.ip, ip: d.ip })), unsorted: unsortedNow.length };
  const child = kid ? { id: kid.id, name: kid.name, off: !!kid.wifiOff, until: kid.offUntil ?? null, devices: kid.macs.length } : null;
  const picture = { at: Date.now(), level: v.level, online: devices.filter((d) => d.state === "active").length, devices, alerts, home, child, role: state.role, main: mainPc(state)?.id ?? null, uk: L("1", "") === "1" };
  invoke("widget", { picture }).catch(() => {});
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

/** What this phone may do in the home (mirrors the PC's check; the PC decides). */
export const can = {
  control: (r: Role | null) => r === null || r === "admin",
  seeHome: (r: Role | null) => r === null || r === "admin" || r === "family",
};

// ───────────────────────── people (admin) ─────────────────────────

export interface Person {
  device: string;
  role: Role;
  seen: number;
  secure: boolean;
}

export async function people(): Promise<Person[]> {
  const pc = mainPc();
  if (!pc) return [];
  return (await call<{ phones: Person[] }>(pc, "/phones/list")).phones ?? [];
}

export async function setRole(device: string, role: Role): Promise<Person[]> {
  const pc = mainPc();
  if (!pc) throw new Error("no-pc");
  return (await call<{ phones: Person[] }>(pc, "/phones/role", { device, role })).phones ?? [];
}

export async function invite(role: Role, name: string): Promise<{ pages: string[]; link: string; invite: { until: number } }> {
  const pc = mainPc();
  if (!pc) throw new Error("no-pc");
  return call(pc, "/invite", { role, name });
}

// ───────────────────────── the app's own new version (1.1) ─────────────────────────

/** "1.10.2" > "1.9.0". */
export const newer = (a: string, b: string) => {
  const p = (v: string) => v.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** A PC of the home with a newer DelphEye carries this app's newer version too (they ship together). */
async function checkUpdate() {
  const mine = await import("@tauri-apps/api/app").then((m) => m.getVersion()).catch(() => "");
  if (!mine) return;
  let best: State["update"] = null;
  for (const n of state.nodes.filter((x) => x.kind !== "linux")) {
    const h = await hello(n.host, n.port).catch(() => null);
    // The phone app the PC carries has its own version (1.2 and later say it); an older PC only its own.
    const offered = h?.phoneApp;
    if (offered && newer(offered, best?.version ?? mine)) best = { version: offered, url: `http://${n.host}:${n.port}/DelphEye-Companion.apk`, pc: n.name };
  }
  set({ update: best });
}

/** Downloads the new version from the PC; Android then asks to install it over this one. */
export const installUpdate = (url: string) => invoke("open_update", { url });

/** The PC's cards to wake it with (what it said while awake). */
export const wakeOf = (id: string): { mac: string; ip: string; kind: string }[] => {
  try {
    return JSON.parse(localStorage.getItem(`companion.wake.${id}`) ?? "[]");
  } catch {
    return [];
  }
};

/** Wake-on-LAN: the magic packet to every card the PC told about. */
export async function wakeUp(id: string): Promise<boolean> {
  const { invoke } = await import("@tauri-apps/api/core");
  const cards = wakeOf(id);
  if (!cards.length) return false;
  for (const c of cards) await invoke("wake", { mac: c.mac, ip: c.ip });
  return true;
}
