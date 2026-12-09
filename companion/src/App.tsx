import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AddNode } from "./AddNode";
import { Chats, useChatList } from "./Chats";
import { unreadIn, useChats } from "./talk";
import { Devices } from "./Devices";
import { Home, type Tab } from "./Home";
import { hub, quietHours, setPresence, setQuietHours, sharesPresence, start, syncWatch, useHub, verdict } from "./hub";
import { Icon, type IconName } from "./icons";
import { Measure } from "./Measure";
import { NetworkView, unsorted } from "./NetworkView";
import type { Node } from "./nodes";
import { setTheme, theme, type Theme } from "./theme";
import { L, langChoice, setLang, type LangChoice } from "./lang";

/** The tabs this phone's role sees: a child has the home and the conversations, a guest only the home. */
const tabs = (): [Tab, IconName, string][] => {
  const role = hub().role;
  const all: [Tab, IconName, string][] = [
    ["home", "home", L("Дім", "Home")],
    ["devices", "devices", L("Пристрої", "Devices")],
    ["network", "network", L("Мережа", "Network")],
    ["chats", "chat", L("Розмови", "Chats")],
  ];
  if (role === "child") return all.filter(([t]) => t === "home" || t === "chats");
  if (role === "guest") return all.filter(([t]) => t === "home");
  return all;
};

/** The settings: language, look, background alerts, what this app is. */
function Settings({ close }: { close: () => void }) {
  const s = useHub();
  const [t, setT] = useState<Theme>(theme());
  const [lg, setLg] = useState<LangChoice>(langChoice());
  const [quiet, setQuiet] = useState(quietHours());
  const [present, setPresent] = useState(sharesPresence());
  const pick = (x: Theme) => {
    setT(x);
    setTheme(x);
  };
  return (
    <>
      <div className="overlay" onClick={close} />
      <div className="drawer" role="dialog" aria-label={L("Налаштування", "Settings")}>
        <div className="grab" />
        <h2>{L("Налаштування", "Settings")}</h2>
        <p className="group-title">{L("Мова", "Language")}</p>
        <div className="seg" data-testid="lang">
          {(
            [
              ["system", L("Як у телефоні", "As the phone")],
              ["uk", "Українська"],
              ["en", "English"],
            ] as [LangChoice, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              className={lg === id ? "on" : ""}
              onClick={() => {
                setLg(id);
                setLang(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="group-title">{L("Вигляд", "Look")}</p>
        <div className="seg">
          {(
            [
              ["system", "auto", L("Як у телефоні", "As the phone")],
              ["dark", "moon", L("Темна", "Dark")],
              ["light", "sun", L("Світла", "Light")],
            ] as [Theme, IconName, string][]
          ).map(([id, icon, label]) => (
            <button key={id} className={t === id ? "on" : ""} onClick={() => pick(id)}>
              <Icon name={icon} size={16} /> {label}
            </button>
          ))}
        </div>
        <p className="group-title">{L("Сповіщення", "Notifications")}</p>
        <button className={`switch ${s.watch ? "on" : ""}`} onClick={() => void syncWatch(!s.watch)}>
          <span>
            {L("Сповіщення у фоні", "Notifications in the background")}
            <br />
            <small>{s.watch ? L("Телефон питає всі пристрої кожні пів хвилини навіть із закритим застосунком.", "The phone asks every device each half minute, even with the app closed.") : L("Сповіщення приходять, лише поки застосунок відкритий.", "Notifications come only while the app is open.")}</small>
          </span>
        </button>
        <p className="muted small">{L("Усе — через домашній Wi-Fi, без сервера посередині. Поза домом сповіщень немає.", "All over the home Wi-Fi, with no server in between. Away from home there are no notifications.")}</p>
        <p className="group-title">{L("Тихі години", "Quiet hours")}</p>
        <div className="seg" data-testid="quiet">
          {(
            [
              ["", L("Немає", "None")],
              ["22:00-07:00", "22–07"],
              ["23:00-08:00", "23–08"],
              ["00:00-07:00", "00–07"],
            ] as [string, string][]
          ).map(([v, label]) => (
            <button
              key={v}
              className={quiet === v ? "on" : ""}
              onClick={() => {
                setQuiet(v);
                setQuietHours(v);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="muted small">{L("У ці години сповіщення приходять без звуку. Загрози — завжди зі звуком.", "In these hours notifications come without a sound. Threats always ring.")}</p>
        <p className="group-title">{L("Хто вдома", "Who is home")}</p>
        <button
          className={`switch ${present ? "on" : ""}`}
          onClick={() => {
            setPresent(!present);
            void setPresence(!present).catch(() => {});
          }}
        >
          <span>
            {L("Показувати, що я вдома", "Show that I am home")}
            <br />
            <small>{L("Сім'я в застосунку бачитиме, чи цей телефон удома (у домашній мережі). Лише так — ні місця, ні маршрутів. Можна вимкнути будь-коли.", "The family in the app will see whether this phone is home (on the home network). Only that — no places, no routes. Turn it off any time.")}</small>
          </span>
        </button>
        <p className="group-title">{L("Про застосунок", "About the app")}</p>
        <p className="muted small">DelphEye Companion · {L("пристроїв", "devices")}: {s.nodes.length} · {L("сімейних телефонів", "family phones")}: {s.phones.length}</p>
        <button onClick={close}>{L("Готово", "Done")}</button>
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

  // Android's Back walks back through the screens (a sheet, a device, a chat, a tab) before leaving the app:
  // every screen goes into the history, and Back brings the one before.
  const fromBack = useRef(false);
  useEffect(() => {
    const now = { tab, open: open?.id ?? null, chat, settings };
    if (fromBack.current) {
      fromBack.current = false;
      return;
    }
    const was = window.history.state;
    if (!was || was.tab === undefined) window.history.replaceState(now, "");
    else if (JSON.stringify(was) !== JSON.stringify(now)) window.history.pushState(now, "");
  }, [tab, open?.id, chat, settings]);
  useEffect(() => {
    const back = (e: PopStateEvent) => {
      const st = e.state?.tab ? e.state : { tab: "home", open: null, chat: null, settings: false };
      fromBack.current = true;
      setTab(st.tab);
      setOpen(hub().nodes.find((n) => n.id === st.open) ?? null);
      setChat(st.chat);
      setSettings(!!st.settings);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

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
            <p className="status">{L("Ще нічого не під'єднано", "Nothing connected yet")}</p>
          </div>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label={L("Налаштування", "Settings")}>
            <Icon name="settings" />
          </button>
        </header>
        <div className="screen">
          <section className="card hero">
            <p className="greet">{L("Ласкаво просимо", "Welcome")}</p>
            <h2>{L("Твій дім в одному місці", "Your home in one place")}</h2>
            <p className="muted small">
              {L("Під'єднай комп'ютери з DelphEye й домашні сервери — і телефон покаже, як вони зараз, хто в мережі, сповістить про спроби злому, збої й чужі пристрої, а Око відповість, що було й що буде. Усе через домашній Wi-Fi.", "Connect computers with DelphEye and home servers — the phone shows how they are now and who is on the network, tells you about break-in attempts, failures and strange devices, and the Eye answers what was and what is coming. All over the home Wi-Fi.")}
            </p>
          </section>
          {ready && <AddNode />}
          <details className="card">
            <summary>{L("Компас до роутера (без під'єднання)", "Compass to the router (no connection needed)")}</summary>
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
            <h1>{tabs().find((x) => x[0] === tab)?.[2] ?? "DelphEye"}</h1>
            <p className={`status ${v.level === "calm" ? "live" : v.level === "alarm" ? "lost" : "pairing"}`}>
              {v.level === "alarm" ? L("Тривога", "Alarm") : v.level === "check" ? L("Є що перевірити", "Something to check") : L("Удома спокійно", "All calm at home")} · {L("пристроїв", "devices")}: {s.nodes.length}
            </p>
          </div>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label={L("Налаштування", "Settings")}>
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
        <span className="glider" style={{ "--i": tabs().findIndex((x) => x[0] === tab), "--n": tabs().length } as React.CSSProperties} />
        {tabs().map(([t, icon, label]) => (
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
