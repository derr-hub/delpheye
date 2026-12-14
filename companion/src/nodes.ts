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
// One promise for everyone: at the first start several requests ask at once, and each must get the same key
// (before 0.12.1 each made its own — the PC was told one, the phone kept another).
let mine: Promise<{ private: string; public: string }> | null = null;
export function myKeys(): Promise<{ private: string; public: string }> {
  mine ??= (async () => {
    const kept = localStorage.getItem(ME);
    const k = await invoke<{ private: string; public: string }>("link_keys", { private: kept });
    if (!kept) localStorage.setItem(ME, k.private);
    return k;
  })().catch((e) => {
    mine = null;
    throw e;
  });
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

/** What this phone tells its PCs about itself with each request: the app's version and its battery (1.0.1). */
const about: { phoneApp?: string; phoneBattery?: number } = {};
void (async () => {
  about.phoneApp = await import("@tauri-apps/api/app").then((m) => m.getVersion()).catch(() => undefined);
  const nav = navigator as Navigator & { getBattery?: () => Promise<{ level: number; addEventListener: (e: string, f: () => void) => void }> };
  const b = await nav.getBattery?.().catch(() => undefined);
  if (b) {
    const read = () => (about.phoneBattery = Math.round(b.level * 100));
    read();
    b.addEventListener("levelchange", read);
  }
})();

/** One request to a node, over the home network only (the core refuses anything else). To a PC with its
 *  key: over the secure link. Otherwise (a Linux server, a PC before 0.10): with the token, in the open. */
export async function call<T = Record<string, unknown>>(node: Pick<Node, "host" | "port" | "token" | "key">, path: string, body: Record<string, unknown> = {}, timeout?: number): Promise<T> {
  const url = `http://${node.host}:${node.port}${path}`;
  if (!node.key) return invoke<T>("call", { url, body: { token: node.token, ...body }, timeout });
  const me = (await myKeys()).private;
  try {
    return await invoke<T>("call", { url, body: { ...about, ...body }, timeout, secure: { pc: node.key, me } });
  } catch (e) {
    // Out of the phone's reach, but maybe not of the home's centre: it carries the sealed request.
    const via = relayVia?.(node);
    if (!via?.key || !String(e).includes("unreachable")) throw e;
    return invoke<T>("call_relay", { centre: `http://${via.host}:${via.port}`, secure: { pc: via.key, me }, to: node.key, path, body, timeout });
  }
}

/** The home's centre to carry a request to `node` (set by the hub; none without a centre). */
let relayVia: ((node: Pick<Node, "key">) => Node | null) | null = null;
export const setRelay = (f: typeof relayVia) => {
  relayVia = f;
};

/** A PC paired before 0.10 moves to the secure link once: its token proves who asks, the keys are swapped. */
export async function upgrade(node: Node): Promise<Node | null> {
  if (node.key) return null;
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
  /** The version of the phone app this PC carries (1.2.2 and later); empty when it has none. */
  phoneApp?: string;
  /** The PC's clock, ms (1.2.2 and later). */
  now?: number;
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
export async function pairNode(hosts: string[], port: number, code: string, key?: string, invite?: string): Promise<Node> {
  let last = "unreachable";
  for (const host of hosts) {
    try {
      const h = await hello(host, port);
      const kind: Kind = h.app === "delpheye-agent" ? "linux" : "pc";
      const base = { id: `${host}:${port}`, host, port, kind, name: h.name || host };
      // A PC of 0.10+ and a server agent of 0.12+ pair over the secure link.
      if (h.link?.includes(1)) {
        // An invite carries the PC's key itself (from its QR); a code alone brings it through SPAKE2.
        if (!code && !(invite && key)) throw new Error("need-code");
        const pc = key ?? (await invoke<{ key: string }>("link_pake", { base: `http://${host}:${port}`, code })).key;
        const node: Node = { ...base, token: "", key: pc };
        await call(node, "/pair", invite ? { invite, device: deviceName } : { code, device: deviceName });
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
  if (s.includes("no-answer")) return L("ПК отримав запит, але ще не відповів. Модель Ока могла саме завантажуватись — спитай ще раз за хвилину.", "The PC got the request but has not answered yet. The Eye's model may still be loading — ask again in a minute.");
  if (s.includes("wrong-code")) return L("Неправильний код.", "Wrong code.");
  if (s.includes("bad-invite")) return L("Запрошення вже використане або застаріле (діє 24 год). Попроси нове.", "The invite is used up or expired (it lasts 24 h). Ask for a new one.");
  if (s.includes("not-allowed")) return L("Твоя роль у домі цього не дозволяє — попроси адміністратора.", "Your role in the home does not allow this — ask the admin.");
  if (s.includes("last-admin")) return L("Це останній адміністратор дому — спершу признач іншого.", "This is the home's last admin — make someone else admin first.");
  if (s.includes("unsupported")) return L("Твій роутер так не вміє (поки лише ASUS).", "Your router cannot do that (ASUS only for now).");
  if (s.includes("no-saved")) return L("На центрі не збережено входу в роутер: увійди в роутер у DelphEye на ПК (Wi-Fi → Роутер) і збережи вхід.", "The centre has no saved router login: sign in to the router in DelphEye on the PC (Wi-Fi → Router) and save it.");
  if (s.includes("filter-unsafe")) return L("У роутері ввімкнено список дозволених пристроїв — DelphEye не змінює, хто взагалі може під'єднатися.", "The router uses an allow-list — DelphEye does not change who may join at all.");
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
