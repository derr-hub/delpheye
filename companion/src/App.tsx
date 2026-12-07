import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AddNode } from "./AddNode";
import { Chats, useChatList } from "./Chats";
import { unreadIn, useChats } from "./talk";
import { Devices } from "./Devices";
import { Home, type Tab } from "./Home";
import { start, syncWatch, useHub, verdict } from "./hub";
import { Icon, type IconName } from "./icons";
import { Measure } from "./Measure";
import { NetworkView, unsorted } from "./NetworkView";
import type { Node } from "./nodes";
import { setTheme, theme, type Theme } from "./theme";

const TABS: [Tab, IconName, string][] = [
  ["home", "home", "Дім"],
  ["devices", "devices", "Пристрої"],
  ["network", "network", "Мережа"],
  ["chats", "chat", "Розмови"],
];

/** The settings: look, background alerts, what this app is. */
function Settings({ close }: { close: () => void }) {
  const s = useHub();
  const [t, setT] = useState<Theme>(theme());
  const pick = (x: Theme) => {
    setT(x);
    setTheme(x);
  };
  return (
    <>
      <div className="overlay" onClick={close} />
      <div className="drawer" role="dialog" aria-label="Налаштування">
        <div className="grab" />
        <h2>Налаштування</h2>
        <p className="group-title">Вигляд</p>
        <div className="seg">
          {(
            [
              ["system", "auto", "Як у телефоні"],
              ["dark", "moon", "Темна"],
              ["light", "sun", "Світла"],
            ] as [Theme, IconName, string][]
          ).map(([id, icon, label]) => (
            <button key={id} className={t === id ? "on" : ""} onClick={() => pick(id)}>
              <Icon name={icon} size={16} /> {label}
            </button>
          ))}
        </div>
        <p className="group-title">Сповіщення</p>
        <button className={`switch ${s.watch ? "on" : ""}`} onClick={() => void syncWatch(!s.watch)}>
          <span>
            Сповіщення у фоні
            <br />
            <small>{s.watch ? "Телефон питає всі пристрої кожні пів хвилини навіть із закритим застосунком." : "Сповіщення приходять, лише поки застосунок відкритий."}</small>
          </span>
        </button>
        <p className="muted small">Усе — через домашній Wi-Fi, без сервера посередині. Поза домом сповіщень немає.</p>
        <p className="group-title">Про застосунок</p>
        <p className="muted small">DelphEye Companion · пристроїв: {s.nodes.length} · сімейних телефонів: {s.phones.length}</p>
        <button onClick={close}>Готово</button>
      </div>
    </>
  );
}

/**
 * DelphEye on the phone: the home's PCs, servers and network in one place — how each is now, what happened,
 * what is coming, the messenger with the Eye and the family. Everything over the home network.
 */
export function App() {
  const s = useHub();
  useChats();
  const chats = useChatList();
  const [tab, setTab] = useState<Tab>("home");
  const [open, setOpen] = useState<Node | null>(null);
  const [chat, setChat] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [ready, setReady] = useState(false);

  // Newer Android asks before an app may reach devices on the home network: asked once, at launch.
  useEffect(() => {
    invoke("wifi_permission", { what: "nearby" })
      .catch(() => {})
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    if (ready) start();
  }, [ready]);

  const v = verdict(s);
  const go = (t: Tab) => {
    setTab(t);
    if (t !== "devices") setOpen(null);
    if (t !== "chats") setChat(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const unread = chats.reduce((n, c) => n + unreadIn(c.id), 0);
  const todo = unsorted(s.home?.devices ?? []).length;

  if (!s.nodes.length)
    return (
      <main>
        <header className="top">
          <div className="logo">
            <Icon name="eye" />
          </div>
          <div className="who">
            <h1>DelphEye</h1>
            <p className="status">Ще нічого не під'єднано</p>
          </div>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label="Налаштування">
            <Icon name="settings" />
          </button>
        </header>
        <div className="screen">
          <section className="card hero">
            <p className="greet">Ласкаво просимо</p>
            <h2>Твій дім в одному місці</h2>
            <p className="muted small">
              Під'єднай комп'ютери з DelphEye й домашні сервери — і телефон покаже, як вони зараз, хто в мережі, сповістить про спроби злому, збої й чужі пристрої, а Око відповість, що було й що буде. Усе через домашній Wi-Fi.
            </p>
          </section>
          {ready && <AddNode />}
          <details className="card">
            <summary>Компас до роутера (без під'єднання)</summary>
            <Measure />
          </details>
        </div>
        {settings && <Settings close={() => setSettings(false)} />}
      </main>
    );

  const inChat = tab === "chats" && chat;
  return (
    <main className="with-nav">
      {!inChat && (
        <header className="top">
          <div className={`logo ${v.level}`}>
            <Icon name="eye" />
          </div>
          <div className="who">
            <h1>{TABS.find((x) => x[0] === tab)?.[2] ?? "DelphEye"}</h1>
            <p className={`status ${v.level === "calm" ? "live" : v.level === "alarm" ? "lost" : "pairing"}`}>
              {v.level === "alarm" ? "Тривога" : v.level === "check" ? "Є що перевірити" : "Удома спокійно"} · пристроїв: {s.nodes.length}
            </p>
          </div>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label="Налаштування">
            <Icon name="settings" />
          </button>
        </header>
      )}

      <div key={`${tab}:${chat ?? ""}:${open?.id ?? ""}`} className="stage">
        {tab === "home" && (
          <Home
            open={(n) => {
              setOpen(n);
              setTab("devices");
            }}
            go={go}
            chat={(id) => {
              setChat(id);
              setTab("chats");
            }}
          />
        )}
        {tab === "devices" && <Devices open={open} setOpen={setOpen} />}
        {tab === "network" && <NetworkView />}
        {tab === "chats" && <Chats open={chat} setOpen={setChat} />}
      </div>

      <nav className="bottom">
        <span className="glider" style={{ transform: `translateX(${TABS.findIndex((x) => x[0] === tab) * 100}%)` }} />
        {TABS.map(([t, icon, label]) => (
          <button key={t} className={tab === t ? "on" : ""} onClick={() => go(t)} aria-label={label}>
            <Icon name={icon} />
            {label}
            {t === "chats" && unread > 0 && <span className="badge-dot">{unread > 9 ? "9+" : unread}</span>}
            {t === "network" && todo > 0 && <span className="badge-dot">{todo > 9 ? "9+" : todo}</span>}
          </button>
        ))}
      </nav>
      {settings && <Settings close={() => setSettings(false)} />}
    </main>
  );
}
