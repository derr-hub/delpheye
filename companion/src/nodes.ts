import { invoke } from "@tauri-apps/api/core";

/** A machine the phone is paired with: a PC with DelphEye, or a Linux server with the DelphEye agent. */
export type Kind = "pc" | "linux";
export interface Node {
  /** host:port when first paired; it stays the same when the device answers at another address. */
  id: string;
  host: string;
  /** Every address the device has (a laptop on cable and Wi-Fi has two), to try when one goes quiet. */
  hosts?: string[];
  port: number;
  token: string;
  kind: Kind;
  name: string;
}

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

/** One request to a node, over the home network only (the core refuses anything else). */
export function call<T = Record<string, unknown>>(node: Pick<Node, "host" | "port" | "token">, path: string, body: Record<string, unknown> = {}, timeout?: number): Promise<T> {
  return invoke<T>("call", { url: `http://${node.host}:${node.port}${path}`, body: { token: node.token, ...body }, timeout });
}

export interface Hello {
  app?: string;
  kind?: string;
  name?: string;
  version?: string;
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

/** Pairs with a PC or a server by its code (an empty code works on the PC whose QR page this phone opened). */
export async function pairNode(hosts: string[], port: number, code: string): Promise<Node> {
  let last = "unreachable";
  for (const host of hosts) {
    try {
      const h = await hello(host, port);
      const r = await invoke<{ token: string }>("call", { url: `http://${host}:${port}/pair`, body: { code, device: deviceName } });
      return { id: `${host}:${port}`, host, port, token: r.token, kind: h.app === "delpheye-agent" ? "linux" : "pc", name: h.name || host };
    } catch (e) {
      last = String(e);
    }
  }
  throw new Error(last);
}

/** Words for an error of a request, for people. */
export function why(e: unknown): string {
  const s = String(e).replace(/^Error: /, "");
  if (s.includes("wrong-code")) return "Неправильний код.";
  if (s.includes("not-paired")) return "Пристрій забув цей телефон — під'єднай його знову.";
  if (s.includes("critical")) return "Це системний процес, його не можна завершувати.";
  if (s.includes("own")) return "Це сам DelphEye.";
  if (s.includes("gone")) return "Процес уже завершився.";
  if (s.includes("unknown-action") || s.includes("not-found")) return "Цей пристрій ще не вміє цього — онови DelphEye на ньому.";
  if (s.includes("unreachable") || s.includes("timed out") || s.includes("Timeout") || s.includes("failed to connect")) return "Пристрій не відповідає. Він має бути увімкнений і в тій самій домашній мережі.";
  return s;
}
