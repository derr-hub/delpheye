import { flushSync } from "react-dom";
import { useEffect, useRef, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AddNode } from "./AddNode";
import { Chats, Conversation, speakToEye, useChatList } from "./Chats";
import { Sheet, usePull } from "./ui";
import { LivingEye } from "./LivingEye";
import { setVoice, voice, type Voice } from "./voice";
import { unreadIn, useChats } from "./talk";
import { Devices } from "./Devices";
import { Home, type Tab } from "./Home";
import { Search } from "./Search";
import { checkNow, hub, quietHours, setPresence, setQuietHours, sharesPresence, start, syncWatch, useHub, verdict } from "./hub";
import { Icon, type IconName } from "./icons";
import { Measure } from "./Measure";
import { NetworkView, unsorted } from "./NetworkView";
import type { Node } from "./nodes";
import { setTheme, setWallpaper, theme, wallpaperColours, type Theme } from "./theme";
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
/** The home-screen widgets (2.0): their look, and adding any of them from here. */
function WidgetSettings() {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem("companion.widgets") ?? "{}");
    } catch {
      return {};
    }
  })();
  const [look, setLook] = useState<string>(saved.theme ?? "dark");
  const [op, setOp] = useState<number>(saved.opacity ?? 0.94);
  const [said, setSaid] = useState<string | null>(null);
  const save = (theme: string, opacity: number) => {
    const v = { theme, opacity };
    localStorage.setItem("companion.widgets", JSON.stringify(v));
    void invoke("widget_style", { style: JSON.stringify(v) }).catch(() => {});
  };
  const kinds: [string, string, string][] = [
    ["pulse", L("Пульс дому", "The home's pulse"), L("стан кожного пристрою", "every device's state")],
    ["device", L("Пристрій", "Device"), L("один ПК наживо, з графіком", "one PC live, with a chart")],
    ["eye", L("Око", "The Eye"), L("торкнись — і говори", "tap and talk")],
    ["net", L("Мережа", "Network"), L("новий пристрій — «Моє / Чуже» одразу", "a new device — “Mine / Stranger” at once")],
    ["child", L("Дитина", "Child"), L("пауза інтернету одним дотиком", "pause the internet in one tap")],
    ["remote", L("Пульт", "Remote"), L("розбудити, блок, сон", "wake, lock, sleep")],
    ["story", L("Звіт", "Report"), L("картки, що гортаються", "cards to flick through")],
  ];
  return (
    <>
      <p className="group-title">{L("Віджети на головному екрані", "Home-screen widgets")}</p>
      <div className="seg">
        {(
          [
            ["dark", L("Темні", "Dark")],
            ["light", L("Світлі", "Light")],
            ["wall", L("Як шпалери", "Wallpaper")],
          ] as [string, string][]
        ).map(([id, label]) => (
          <button key={id} className={look === id ? "on" : ""} onClick={() => (setLook(id), save(id, op))}>
            {label}
          </button>
        ))}
      </div>
      <label className="muted small">
        {L("Непрозорість", "Opacity")} · {Math.round(op * 100)}%
        <input type="range" min={40} max={100} value={Math.round(op * 100)} onChange={(e) => setOp(Number(e.target.value) / 100)} onPointerUp={() => save(look, op)} />
      </label>
      <div className="widget-kinds">
        {kinds.map(([k, name, about]) => (
          <button
            key={k}
            onClick={() =>
              void invoke("pin_widget", { kind: k })
                .then(() => setSaid(L("Підтверди на екрані — і віджет з'явиться на головному екрані.", "Confirm on screen — and the widget appears on the home screen.")))
                .catch(() => setSaid(L("Цей лаунчер не дає додавати звідси: утримуй порожнє місце на головному екрані → Віджети → DelphEye.", "This launcher does not allow adding from here: hold an empty spot on the home screen → Widgets → DelphEye.")))
            }
          >
            <b>{name}</b>
            <small>{about}</small>
            <span>+</span>
          </button>
        ))}
      </div>
      {said && <p className="muted small">{said}</p>}
      <p className="muted small">{L("Ще є плитка «Стан дому» у швидких налаштуваннях: потягни шторку → олівець → перетягни DelphEye.", "There is also a “Home” tile in Quick Settings: pull down the shade → pencil → drag DelphEye in.")}</p>
    </>
  );
}

function Settings({ open, close }: { open: boolean; close: () => void }) {
  const s = useHub();
  // Shown a frame after it is placed, so the slide always runs (also the first time).
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!open) return setShown(false);
    let b = 0;
    const a = requestAnimationFrame(() => (b = requestAnimationFrame(() => setShown(true))));
    return () => (cancelAnimationFrame(a), cancelAnimationFrame(b));
  }, [open]);
  const [t, setT] = useState<Theme>(theme());
  const [wall, setWall] = useState(wallpaperColours());
  const [vc, setVc] = useState<Voice>(voice());
  const [lg, setLg] = useState<LangChoice>(langChoice());
  const [quiet, setQuiet] = useState(quietHours());
  const [present, setPresent] = useState(sharesPresence());
  const pick = (x: Theme) => {
    setT(x);
    setTheme(x);
  };
  return (
    <>
      <div className={`overlay drawer-overlay ${shown ? "open" : ""}`} onClick={close} />
      <div className={`drawer ${shown ? "open" : ""}`} role="dialog" aria-label={L("Налаштування", "Settings")} aria-hidden={!shown} inert={!shown}>
        <div className="drawer-body">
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
              ["oled", "moon", L("Чорна", "Black")],
            ] as [Theme, IconName, string][]
          ).map(([id, icon, label]) => (
            <button key={id} className={t === id ? "on" : ""} onClick={() => pick(id)}>
              <Icon name={icon} size={16} /> {label}
            </button>
          ))}
        </div>
        <button className={`switch ${wall ? "on" : ""}`} onClick={() => (setWall(!wall), setWallpaper(!wall))}>
          <span>
            {L("Кольори зі шпалер", "Colours from the wallpaper")}
            <br />
            <small>{L("Застосунок бере кольори твоїх шпалер (Android 12 і новіші).", "The app takes your wallpaper's colours (Android 12 and later).")}</small>
          </span>
        </button>
        <WidgetSettings />
        <p className="group-title">{L("Голос Ока", "The Eye's voice")}</p>
        <div className="seg" data-testid="voice">
          {(
            [
              ["android", L("Телефону", "The phone's")],
              ["natural", L("Природний", "Natural")],
            ] as [Voice, string][]
          ).map(([id, label]) => (
            <button key={id} className={vc === id ? "on" : ""} onClick={() => (setVc(id), setVoice(id))}>
              {label}
            </button>
          ))}
        </div>
        <p className="muted small">{vc === "natural" ? L("Майже як жива людина. Голос робить ПК дому ключем GPT, вказаним в Оці на ПК, — кожна відповідь коштує копійки з цього ключа. Без ключа говорить голос телефону.", "Almost like a live person. The home's PC makes it with the GPT key given to its Eye — each answer costs a little of that key's money. Without a key, the phone's voice speaks.") : L("Безкоштовно й без інтернету: нейронний голос Google на телефоні (якщо встановлено).", "Free and offline: Google's neural voice on the phone (if installed).")}</p>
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
      </div>
    </>
  );
}

/**
 * DelphEye on the phone: the home's PCs, servers and network in one place — how each is now, what happened,
 * what is coming, the messenger with the Eye and the family. Everything over the home network.
 */
/** Runs `f` once the launch animation is over (at once if there is none). */
function afterLaunch(f: () => void) {
  const w = window as unknown as { __launchDone?: boolean };
  if (w.__launchDone || !document.getElementById("launch")) return void f();
  let done = false;
  const once = () => !done && ((done = true), f());
  window.addEventListener("launch:done", once, { once: true });
  window.setTimeout(once, 7000);
}

export function App() {
  const s = useHub();
  useChats();
  const chats = useChatList();
  const [tab, setTab] = useState<Tab>("home");
  const [open, setOpen] = useState<Node | null>(null);
  // How deep in the device's "matryoshka": [] = its room, ["disk", "C:\\", "17"] = a folder on its drive.
  const [path, setPath] = useState<string[]>([]);
  // Which way the screens slid (a swipe between tabs): the new one comes in from that side.
  const [slide, setSlide] = useState<"" | "left" | "right">("");
  const [chat, setChat] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  // The settings drawer is built once, in a quiet moment after the launch, and then only slides: building it
  // at the tap made the opening stutter.
  const [keepSettings, setKeepSettings] = useState(false);
  useEffect(() => {
    afterLaunch(() => window.setTimeout(() => setKeepSettings(true), 1500));
  }, []);
  const [finding, setFinding] = useState(false);
  const [eye, setEye] = useState(false);
  const [listening, setListening] = useState(false);
  const [spoken, setSpoken] = useState<string | undefined>();
  const eyeChat = chats.find((c) => c.kind === "eye");
  const openSearch = useCallback(() => setFinding(true), []);
  const pull = usePull(checkNow, tab === "home" ? openSearch : undefined);
  const [ready, setReady] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);

  // Android's Back walks back through the screens (a sheet, a device, a chat, a tab) before leaving the app:
  // every screen goes into the history, and Back brings the one before.
  const fromBack = useRef(false);
  useEffect(() => {
    const now = { tab, open: open?.id ?? null, path, chat, settings };
    if (fromBack.current) {
      fromBack.current = false;
      return;
    }
    const was = window.history.state;
    if (!was || was.tab === undefined) window.history.replaceState(now, "");
    else if (JSON.stringify(was) !== JSON.stringify(now)) window.history.pushState(now, "");
  }, [tab, open?.id, path.join("/"), chat, settings]);
  useEffect(() => {
    const back = (e: PopStateEvent) => {
      const st = e.state?.tab ? e.state : { tab: "home", open: null, chat: null, settings: false };
      fromBack.current = true;
      setTab(st.tab);
      const n = hub().nodes.find((x) => x.id === st.open) ?? null;
      const p: string[] = st.path ?? [];
      const go = () => {
        setOpen(n);
        setPath(p);
      };
      // Back through the matryoshka is the same shared-element move as going in.
      const d = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      if (d.startViewTransition && st.tab === "devices") d.startViewTransition(() => flushSync(go));
      else go();
      setChat(st.chat);
      setSettings(!!st.settings);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  // Opened from a widget: what for — talk to the Eye, the report, the network or the devices (2.0).
  useEffect(() => {
    const check = () =>
      void invoke<{ action?: string }>("launch_action")
        .then((r) => {
          const a = r?.action;
          if (a === "eye-voice") {
            setEye(true);
            void speakToEye().then((q) => q && setSpoken(q)).catch(() => {});
          } else if (a === "eye") setEye(true);
          else if (a === "network") go("network");
          else if (a === "devices") go("devices");
          else if (a === "stories") go("home");
        })
        .catch(() => {});
    check();
    const vis = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", vis);
    return () => document.removeEventListener("visibilitychange", vis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Newer Android asks before an app may reach devices on the home network: asked once, at launch — after
  // the launch animation, like the first look at the home: work started under it made it stutter.
  useEffect(() => {
    afterLaunch(() =>
      invoke("wifi_permission", { what: "nearby" })
        .catch(() => {})
        .finally(() => setReady(true)),
    );
  }, []);
  useEffect(() => {
    if (ready) start();
  }, [ready]);

  const v = verdict(s);
  const go = (t: Tab) => {
    const order = tabs().map((x) => x[0]);
    setSlide(order.indexOf(t) > order.indexOf(tab) ? "left" : order.indexOf(t) < order.indexOf(tab) ? "right" : "");
    setTab(t);
    if (t !== "devices") {
      setOpen(null);
      setPath([]);
    }
    if (t !== "chats") setChat(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const unread = chats.reduce((n, c) => n + unreadIn(c.id), 0);
  const todo = unsorted(s.home?.devices ?? []).length;

  if (!s.nodes.length)
    return (
      <main>
        <header className="top">
          <div className="logo eye-mark">
            <LivingEye size={44} />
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
        {(settings || keepSettings) && <Settings open={settings} close={() => setSettings(false)} />}
      </main>
    );

  const inChat = tab === "chats" && chat;
  return (
    <main className="with-nav">
      {!inChat && (
        <header className="top">
          <div className={`logo eye-mark ${v.level}`}>
            <LivingEye size={44} mood={v.level} />
          </div>
          <div className="who">
            <h1>{tabs().find((x) => x[0] === tab)?.[2] ?? "DelphEye"}</h1>
            <p className={`status ${v.level === "calm" ? "live" : v.level === "alarm" ? "lost" : "pairing"}`}>
              {v.level === "alarm" ? L("Тривога", "Alarm") : v.level === "check" ? L("Є що перевірити", "Something to check") : L("Удома спокійно", "All calm at home")} · {L("пристроїв", "devices")}: {s.nodes.length}
            </p>
          </div>
          <button className="icon-btn" onClick={() => setFinding(true)} aria-label={L("Пошук", "Search")} data-testid="search-open">
            <Icon name="search" />
          </button>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label={L("Налаштування", "Settings")}>
            <Icon name="settings" />
          </button>
        </header>
      )}
      {finding && (
        <Search
          close={() => setFinding(false)}
          go={{
            node: (n, p) => {
              setTab("devices");
              setOpen(n);
              setPath(p ?? []);
            },
            tab: (t) => go(t),
            chat: (id) => {
              setChat(id);
              setTab("chats");
            },
            eye: (q) => {
              setSpoken(q);
              setEye(true);
            },
          }}
        />
      )}

      {pull}
      <div
        key={`${tab}:${chat ?? ""}`}
        className={`stage ${slide ? `from-${slide}` : ""}`}
        // A sideways swipe moves to the next or previous tab (not inside something that scrolls sideways itself).
        onPointerDown={(e) => {
          const t = e.target as HTMLElement;
          swipe.current = t.closest("[data-hscroll], input, textarea, .sheet, .nest .folder, .stories") || inChat ? null : { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const f = swipe.current;
          swipe.current = null;
          if (!f) return;
          const dx = e.clientX - f.x;
          const dy = e.clientY - f.y;
          if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
          const order = tabs().map((x) => x[0]);
          const next = order[order.indexOf(tab) + (dx < 0 ? 1 : -1)];
          if (next) go(next);
        }}
      >
        {tab === "home" && (
          <Home
            open={(n) => {
              setOpen(n);
              setPath([]);
              setTab("devices");
            }}
            go={go}
            chat={(id) => {
              setChat(id);
              setTab("chats");
            }}
            askEye={(q) => {
              setSpoken(q);
              setEye(true);
            }}
          />
        )}
        {tab === "devices" && (
          <Devices
            open={open}
            setOpen={(n) => {
              setOpen(n);
              setPath([]);
            }}
            path={path}
            setPath={setPath}
          />
        )}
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
      {/* The Eye: one tap away on every screen (not over its own conversation). */}
      {/* Not inside a conversation: its own input is there, and the button would sit on it. */}
      {!(tab === "chats" && chat) && (
        <button
          className={`eye-fab ${listening ? "listening" : ""}`}
          onClick={() => setEye(true)}
          // Hold to ask out loud.
          onContextMenu={(e) => {
            e.preventDefault();
            setListening(true);
            void speakToEye()
              .then((q) => {
                if (q) {
                  setSpoken(q);
                  setEye(true);
                }
              })
              .catch(() => {})
              .finally(() => setListening(false));
          }}
          aria-label={L("Запитати Око (утримуй — голосом)", "Ask the Eye (hold to speak)")}
          data-testid="eye-fab"
        >
          <span className="ring" />
          <LivingEye size={46} mood={listening ? "think" : v.level} />
        </button>
      )}
      <Sheet open={eye} close={() => setEye(false)} tall>
        {eyeChat && <Conversation chat={eyeChat} back={() => window.history.back()} ask={spoken} />}
      </Sheet>
      {(settings || keepSettings) && <Settings open={settings} close={() => setSettings(false)} />}
    </main>
  );
}
