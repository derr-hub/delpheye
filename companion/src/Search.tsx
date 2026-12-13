import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useHub, type Device } from "./hub";
import { useChatList } from "./Chats";
import { Icon, KIND_ICON, type IconName } from "./icons";
import { L } from "./lang";
import type { Node } from "./nodes";
import { haptic } from "./ui";

/**
 * Search everything (2.0), like Spotlight: the home's PCs and their rooms ("диск D", "ігри на Home-PC"), the
 * devices on the network ("телефон Марії", an IP, a MAC), the chats, the controls ("пауза", "гості", "розбудити")
 * — and, always last, asking the Eye the same words.
 */
export interface Go {
  node: (n: Node, path?: string[]) => void;
  tab: (t: "home" | "devices" | "network" | "chats") => void;
  chat: (id: string) => void;
  eye: (q: string) => void;
}

interface Hit {
  key: string;
  icon: IconName;
  title: string;
  sub: string;
  score: number;
  run: () => void;
}

const norm = (s: string) => s.toLowerCase().replace(/[’'`]/g, "").trim();

export function Search({ close, go }: { close: () => void; go: Go }) {
  const s = useHub();
  const chats = useChatList();
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    haptic(6);
  }, []);

  const hits = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return [] as Hit[];
    const score = (...fields: (string | undefined | null)[]) => {
      const hay = fields.filter(Boolean).map((f) => norm(String(f)));
      let n = 0;
      for (const w of words) {
        const best = Math.max(0, ...hay.map((h) => (h.startsWith(w) ? 3 : h.split(/[\s._-]+/).some((p) => p.startsWith(w)) ? 2 : h.includes(w) ? 1 : 0)));
        if (!best) return 0;
        n += best;
      }
      return n;
    };
    const out: Hit[] = [];
    const add = (h: Omit<Hit, "score">, sc: number) => sc > 0 && out.push({ ...h, score: sc });
    const rooms: [string, string, string[], IconName][] = [
      ["state", L("стан навантаження процесор пам'ять температура", "state load cpu memory temperature"), [L("Стан", "State")], "spark"],
      ["games", L("ігри гра fps фпс", "games game fps"), [L("Ігри", "Games")], "game"],
      ["procs", L("програми процеси закрити", "programs processes close"), [L("Програми", "Programs")], "devices"],
      ["disk", L("диски диск місце папки файли", "drives disk space folders files"), [L("Диски", "Drives")], "nas"],
      ["remote", L("пульт сон приспати заблокувати вимкнути перезавантажити розбудити очистити", "remote sleep lock shut down restart wake clean"), [L("Пульт", "Remote")], "power"],
      ["protect", L("захист пауза щит", "protection pause shield"), [L("Захист", "Protection")], "shield"],
      ["alerts", L("події тривоги", "events alarms"), [L("Події", "Events")], "bell"],
    ];
    for (const n of s.nodes) {
      const live = s.live[n.id];
      add({ key: `n${n.id}`, icon: n.kind === "linux" ? "server" : "pc", title: n.name, sub: live?.lost ? L("не на зв'язку", "out of touch") : L("відкрити", "open"), run: () => go.node(n) }, ((x) => (x ? x + 1 : 0))(score(n.name, n.host, n.kind === "linux" ? "сервер server" : "пк pc комп'ютер computer")));
      for (const [id, words2, [label], icon] of rooms) {
        add({ key: `r${n.id}${id}`, icon, title: `${label} · ${n.name}`, sub: L("розділ пристрою", "a device's section"), run: () => go.node(n, [id]) }, score(words2, n.name) );
      }
      for (const d of (live?.status?.disks as { mount?: string }[] | undefined) ?? []) if (d.mount) add({ key: `d${n.id}${d.mount}`, icon: "nas", title: `${L("Диск", "Drive")} ${d.mount} · ${n.name}`, sub: L("що займає місце", "what takes space"), run: () => go.node(n, ["disk", d.mount!]) }, score(`диск drive ${d.mount}`));
      for (const letter of ["C", "D", "E"]) add({ key: `dl${n.id}${letter}`, icon: "nas", title: `${L("Диск", "Drive")} ${letter}: · ${n.name}`, sub: L("що займає місце", "what takes space"), run: () => go.node(n, ["disk", `${letter}:\\`]) }, words.some((w) => w.replace(":", "") === letter.toLowerCase()) ? score(`диск drive ${letter}`) : 0);
      const game = live?.status?.game?.name as string | undefined;
      if (game) add({ key: `g${n.id}`, icon: "game", title: `🎮 ${game}`, sub: `${L("грають на", "playing on")} ${n.name}`, run: () => go.node(n, ["games"]) }, score(game));
      for (const b of (live?.status?.busy as { name: string }[] | undefined) ?? []) add({ key: `p${n.id}${b.name}`, icon: "devices", title: b.name.replace(/\.exe$/i, ""), sub: `${L("працює на", "running on")} ${n.name}`, run: () => go.node(n, ["procs"]) }, score(b.name));
    }
    for (const d of (s.home?.devices ?? []) as Device[]) {
      const name = d.name || d.maker || d.ip;
      add({ key: `m${d.mac}`, icon: KIND_ICON[d.kind] ?? "unknown", title: name, sub: `${d.online ? L("у мережі", "online") : L("не в мережі", "offline")} · ${d.ip}`, run: () => go.tab("network") }, score(d.name, d.maker, d.ip, d.mac, d.kind));
    }
    for (const c of chats) add({ key: `c${c.id}`, icon: c.kind === "eye" ? "eye" : "chat", title: c.name, sub: L("розмова", "chat"), run: () => go.chat(c.id) }, score(c.name, "чат розмова chat"));
    const controls: [string, string, IconName, () => void][] = [
      [L("Пауза інтернету дитині", "Pause the child's internet"), L("дитина пауза інтернет розклад батьківський", "child pause internet schedule parental kid"), "lock", () => go.tab("network")],
      [L("Wi-Fi для гостей (QR)", "Wi-Fi for guests (QR)"), L("гості гостьовий qr пароль wifi вайфай", "guests guest qr password wifi"), "network", () => go.tab("network")],
      [L("Хто в мережі", "Who is on the network"), L("мережа пристрої хто чужі нові", "network devices who strangers new"), "network", () => go.tab("network")],
      [L("Усі пристрої", "All devices"), L("пристрої пк сервери", "devices pcs servers"), "devices", () => go.tab("devices")],
    ];
    for (const [title, w2, icon, run] of controls) add({ key: `k${title}`, icon, title, sub: L("дія", "action"), run }, score(w2, title));
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 14);
  }, [q, s.nodes, s.live, s.home, chats]);

  return createPortal(
    <div className="search">
      <div className="search-bar">
        <Icon name="eye" />
        <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("Шукати: steam, диск D, телефон…", "Search: steam, drive D, phone…")} enterKeyHint="search" data-testid="search-input"
          onKeyDown={(e) => e.key === "Enter" && (hits[0] ? (hits[0].run(), close()) : q.trim() && (go.eye(q.trim()), close()))} />
        <button className="ghost" onClick={close}>
          {L("Скасувати", "Cancel")}
        </button>
      </div>
      <ul className="search-hits">
        {hits.map((h, i) => (
          <li key={h.key} style={{ animationDelay: `${i * 25}ms` }}>
            <button
              onClick={() => {
                close();
                h.run();
              }}
            >
              <span className="rt-icon">
                <Icon name={h.icon} />
              </span>
              <span>
                <b>{h.title}</b>
                <small>{h.sub}</small>
              </span>
            </button>
          </li>
        ))}
        {q.trim() && (
          <li>
            <button
              className="ask"
              onClick={() => {
                close();
                go.eye(q.trim());
              }}
            >
              <span className="rt-icon">
                <Icon name="eye" />
              </span>
              <span>
                <b>{L(`Запитати Око: «${q.trim()}»`, `Ask the Eye: “${q.trim()}”`)}</b>
                <small>{L("Око знайде й пояснить", "The Eye finds and explains")}</small>
              </span>
            </button>
          </li>
        )}
      </ul>
    </div>,
    document.body,
  );
}
