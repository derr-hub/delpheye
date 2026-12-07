import { invoke } from "@tauri-apps/api/core";
import { L } from "./lang";

/** A machine the phone is paired with: a PC with DelphEye, or a Linux server with the DelphEye agent. */
export type Kind = "pc" | "linux";
export interface Node {
  /** host:port when first paired; it stays the same when the device answers at another address. */
  id: string;
  host: string;
  /** Every address the device has (a laptop on cable and Wi-Fi has two), to try when one goes quiet. */
  hosts?: string[];
  port: number;
  /** Before 0.10 (and on Linux servers): the secret the device gave at pairing, sent with every request. */
  token: string;
  kind: Kind;
  name: string;
  /** The PC's public key on DelphEye's secure link (from its QR code or the code pairing). With it every
   *  request is sealed to this PC alone, and only this PC can answer. */
  key?: string;
}

/** This phone's own key pair on the secure link: made once, kept in the app's private storage. */
const ME = "companion.linkKey";
let mine: { private: string; public: string } | null = null;
export async function myKeys(): Promise<{ private: string; public: string }> {
  if (mine) return mine;
  const kept = localStorage.getItem(ME);
  mine = await invoke<{ private: string; public: string }>("link_keys", { private: kept });
  if (!kept) localStorage.setItem(ME, mine.private);
  return mine;
}

/** A key's short form ("AB12-CD34-EF56"), the same the PC shows: compare them by eye. */
export const fingerprint = (key: string) => invoke<string>("link_fingerprint", { key });

export const PC_PORT = 47811;
export const AGENT_PORT = 47812;
const KEY = "companion.nodes";
const OLD = "companion.link";

export function loadNodes(): Node[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (Array.isArray(list)) return list;
  } catch {
    /* start over */
  }
  // The single computer of earlier versions becomes the first node.
  try {
    const l = JSON.parse(localStorage.getItem(OLD) ?? "null");
    if (l?.host && l?.token) {
      const port = l.port ?? PC_PORT;
      const nodes: Node[] = [{ id: `${l.host}:${port}`, host: l.host, port, token: l.token, kind: "pc", name: l.host }];
      saveNodes(nodes);
      return nodes;
    }
  } catch {
    /* nothing to bring over */
  }
  return [];
}

export function saveNodes(nodes: Node[]) {
  localStorage.setItem(KEY, JSON.stringify(nodes));
  localStorage.removeItem(OLD);
}

/** The phone's name, for the PC's and server's screens (Android tells it during discovery). */
export let deviceName = "Android";
export const setDeviceName = (n: string) => {
  deviceName = n.slice(0, 60);
};

/** One request to a node, over the home network only (the core refuses anything else). To a PC with its
 *  key: over the secure link. Otherwise (a Linux server, a PC before 0.10): with the token, in the open. */
export async function call<T = Record<string, unknown>>(node: Pick<Node, "host" | "port" | "token" | "key">, path: string, body: Record<string, unknown> = {}, timeout?: number): Promise<T> {
  const url = `http://${node.host}:${node.port}${path}`;
  if (node.key) return invoke<T>("call", { url, body, timeout, secure: { pc: node.key, me: (await myKeys()).private } });
  return invoke<T>("call", { url, body: { token: node.token, ...body }, timeout });
}

/** A PC paired before 0.10 moves to the secure link once: its token proves who asks, the keys are swapped. */
export async function upgrade(node: Node): Promise<Node | null> {
  if (node.key || node.kind !== "pc") return null;
  const h = await hello(node.host, node.port).catch(() => null);
  if (!h?.link?.includes(1)) return null;
  const r = await invoke<{ key: string }>("call", { url: `http://${node.host}:${node.port}/v1/upgrade`, body: { token: node.token, key: (await myKeys()).public } });
  return { ...node, key: r.key, token: "" };
}

export interface Hello {
  app?: string;
  kind?: string;
  name?: string;
  version?: string;
  /** Versions of the secure link the PC speaks (0.10 and later). */
  link?: number[];
}

export function hello(host: string, port: number) {
  return invoke<Hello>("call", { url: `http://${host}:${port}/hello` });
}

export interface Found {
  host: string;
  port: number;
  kind: Kind;
  name: string;
}

/** PCs with DelphEye and servers with the agent on this Wi-Fi (each once, even with two addresses). */
export async function findAll(): Promise<Found[]> {
  const r = await invoke<{ found?: { host: string; port: number }[]; hosts?: string[]; device?: string }>("find_pc", { port: PC_PORT, ports: [PC_PORT, AGENT_PORT] });
  if (r.device) setDeviceName(r.device);
  const doors = r.found ?? (r.hosts ?? []).map((host) => ({ host, port: PC_PORT }));
  const all = await Promise.all(
    doors.map(async ({ host, port }) => {
      try {
        const h = await hello(host, port);
        const kind: Kind | null = h.app === "delpheye" ? "pc" : h.app === "delpheye-agent" ? "linux" : null;
        return kind ? { host, port, kind, name: h.name || host } : null;
      } catch {
        return null;
      }
    }),
  );
  const seen = new Set<string>();
  return all.filter((f): f is Found => {
    if (!f || seen.has(`${f.name}:${f.port}`)) return false;
    seen.add(`${f.name}:${f.port}`);
    return true;
  });
}

/**
 * Pairs with a PC or a server by its code. A PC of 0.10 and later pairs over the secure link: its key comes
 * from its QR code (`key`) or, with the code alone, through SPAKE2 — which only the right code opens.
 */
export async function pairNode(hosts: string[], port: number, code: string, key?: string): Promise<Node> {
  let last = "unreachable";
  for (const host of hosts) {
    try {
      const h = await hello(host, port);
      const kind: Kind = h.app === "delpheye-agent" ? "linux" : "pc";
      const base = { id: `${host}:${port}`, host, port, kind, name: h.name || host };
      if (kind === "pc" && h.link?.includes(1)) {
        if (!code) throw new Error("need-code");
        const pc = key ?? (await invoke<{ key: string }>("link_pake", { base: `http://${host}:${port}`, code })).key;
        const node: Node = { ...base, token: "", key: pc };
        await call(node, "/pair", { code, device: deviceName });
        return node;
      }
      const r = await invoke<{ token: string }>("call", { url: `http://${host}:${port}/pair`, body: { code, device: deviceName } });
      return { ...base, token: r.token };
    } catch (e) {
      last = String(e);
      // A wrong code is the answer, not a reason to try the next address.
      if (last.includes("wrong-code") || last.includes("need-code")) break;
    }
  }
  throw new Error(last);
}

/** Words for an error of a request, for people. */
export function why(e: unknown): string {
  const s = String(e).replace(/^Error: /, "");
  if (s.includes("wrong-code")) return L("Неправильний код.", "Wrong code.");
  if (s.includes("not-the-pc")) return L("Відповів не той ПК, з яким під'єднано телефон. Перевір мережу; якщо ПК перевстановлено — під'єднай його знову.", "The answer did not come from the PC this phone is paired with. Check the network; if the PC was reinstalled, connect it again.");
  if (s.includes("update-app")) return L("Онови DelphEye на телефоні: цей ПК під'єднується лише захищено.", "Update DelphEye on the phone: this PC connects only securely.");
  if (s.includes("use-link")) return L("Цей телефон уже перейшов на захищений зв'язок — перезапусти застосунок.", "This phone already moved to the secure link — restart the app.");
  if (s.includes("stale")) return L("Годинник телефона й ПК розходиться більше ніж на 2 хвилини — постав автоматичний час.", "The phone's and the PC's clocks differ by more than 2 minutes — turn on automatic time.");
  if (s.includes("version")) return L("ПК і телефон говорять різними версіями протоколу — онови обидва.", "The PC and the phone speak different protocol versions — update both.");
  if (s.includes("not-paired")) return L("Пристрій забув цей телефон — під'єднай його знову.", "The device forgot this phone — connect it again.");
  if (s.includes("critical")) return L("Це системний процес, його не можна завершувати.", "This is a system process; it cannot be ended.");
  if (s.includes("own")) return L("Це сам DelphEye.", "This is DelphEye itself.");
  if (s.includes("gone")) return L("Процес уже завершився.", "The process has already ended.");
  if (s.includes("unknown-action") || s.includes("not-found")) return L("Цей пристрій ще не вміє цього — онови DelphEye на ньому.", "This device cannot do that yet — update DelphEye on it.");
  if (s.includes("unreachable") || s.includes("timed out") || s.includes("Timeout") || s.includes("failed to connect")) return L("Пристрій не відповідає. Він має бути увімкнений і в тій самій домашній мережі.", "The device does not answer. It must be on and in the same home network.");
  return s;
}
