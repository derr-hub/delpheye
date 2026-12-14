import { HomeControl } from "./HomeControl";
import { useMemo, useRef, useState } from "react";
import { can, isNew, mainPc, refreshHome, saveGroups, useHub, type Device } from "./hub";
import { Groups } from "./Groups";
import { Skeleton } from "./Skeleton";
import { Icon, KIND_ICON } from "./icons";
import { Measure } from "./Measure";
import { call, why } from "./nodes";
import { ago, kinds } from "./words";
import { L } from "./lang";

/** What a device is to this home, and what DelphEye then does about it. */
export const trustKinds = (): { id: string; label: string; does: string }[] => [
  { id: "mine", label: L("Моє", "Mine"), does: L("Нічого не тривожить. Можна стежити й писати.", "Nothing alarms. You can watch it and write to it.") },
  { id: "family", label: L("Сім'я", "Family"), does: L("Як твоє, але чиєсь інше.", "Like yours, but someone else's.") },
  { id: "guest", label: L("Гість", "Guest"), does: L("Дозволено на кілька днів; потім скажу, якщо досі тут.", "Allowed for a few days; I will say if it is still here after.") },
  { id: "stranger", label: L("Чуже", "Stranger"), does: L("Щоразу, як з'явиться в мережі, — серйозна тривога.", "A serious alarm every time it shows up on the network.") },
];

const label = (d: Device) => d.name || d.maker || (kinds()[d.kind] ?? kinds().unknown)[1];
/** Devices that wait for the person to say whose they are (this PC and the router never ask). */
/** The network's own router. A phone sharing its internet (a hotspot) is that network's gateway, but still a phone. */
export const isRouter = (d: Device) => d.gateway && d.kind === "router";
export const unsorted = (list: Device[]) => list.filter((d) => !d.trust && !d.thisPc && !isRouter(d));

/** The first setup (and later, new devices): one device at a time — whose is it? */
export function Sorter({ done }: { done?: () => void }) {
  const s = useHub();
  const pc = mainPc(s);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(3);
  const list = useMemo(() => unsorted(s.home?.devices ?? []), [s.home]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const left = list.filter((d) => !skipped.includes(d.mac));
  const d = left[0];
  if (!pc || !d) {
    return (
      <section className="card sorter">
        <div className="dev-icon mine">
          <Icon name="check" />
        </div>
        <h2>{L("Усі пристрої розібрано", "Every device is sorted")}</h2>
        <p className="muted small">{L("Нові з'являтимуться тут самі — DelphEye спитає про кожен.", "New ones will show up here — DelphEye will ask about each.")}</p>
        {done && <button onClick={done}>{L("Готово", "Done")}</button>}
      </section>
    );
  }
  const mark = async (trust: string) => {
    setBusy(true);
    try {
      await call(pc, "/home/set", { mac: d.mac, trust, days: trust === "guest" ? days : undefined });
      await refreshHome();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card sorter" key={d.mac} data-testid="sorter">
      <p className="muted small">{L("Розбери свою мережу · лишилось", "Sort your network · left:")} {left.length}</p>
      <div className="dev-icon">
        <Icon name={KIND_ICON[d.kind] ?? "unknown"} />
      </div>
      <h2>{label(d)}</h2>
      <p className="muted small">
        {(kinds()[d.kind] ?? kinds().unknown)[1]} · {d.ip}
        {d.maker ? ` · ${L("ймовірно", "probably")} ${d.maker}` : ""}
        {d.randomMac ? L(" · приватна адреса (телефон чи ноутбук)", " · private address (a phone or laptop)") : ""} · {L("уперше", "first seen")} {ago(d.firstSeen)}
      </p>
      <p>{L("Це твоє?", "Is this yours?")}</p>
      <div className="choices">
        {trustKinds().map((t) => (
          <button key={t.id} disabled={busy} onClick={() => mark(t.id)} className={t.id === "stranger" ? "danger" : ""}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="seg" aria-label={L("Скільки днів гостю", "How many days for the guest")}>
        {[1, 3, 7, 30].map((n) => (
          <button key={n} className={days === n ? "on guest" : ""} onClick={() => setDays(n)}>
            {L(`гість на ${n} дн.`, `guest for ${n} d`)}
          </button>
        ))}
      </div>
      <button className="ghost" onClick={() => setSkipped([...skipped, d.mac])}>
        {L("Не знаю — пізніше", "Not sure — later")}
      </button>
      <div className="progress-dots">
        {list.slice(0, 24).map((x) => (
          <i key={x.mac} className={x.mac === d.mac ? "on" : ""} />
        ))}
      </div>
    </section>
  );
}

/**
 * Everyone on the home network, sorted by what they are to this home: still to sort, mine, family, guests,
 * strangers; each with its card (whose it is, watch, a name, a message); and what the guard watches for.
 */
export function NetworkView() {
  const s = useHub();
  const pc = mainPc(s);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [compass, setCompass] = useState(false);
  const [sorting, setSorting] = useState(false);
  // Gestures on a row: swipe left for whose it is, hold for "into a group".
  const [swiped, setSwiped] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<string | null>(null);
  const [slide, setSlide] = useState<{ mac: string; dx: number } | null>(null);
  const held = useRef(false);
  const h = s.home;

  const gestures = (d: Device) => {
    if (d.thisPc || !pc || !can.control(s.role)) return {};
    return {
      onPointerDown: (e: React.PointerEvent) => {
        const start = { x: e.clientX, y: e.clientY };
        held.current = false;
        let moved = false;
        const timer = window.setTimeout(() => {
          if (moved) return;
          held.current = true;
          setGrouping(d.mac);
          navigator.vibrate?.(15);
        }, 550);
        const move = (ev: PointerEvent) => {
          const dx = ev.clientX - start.x;
          const dy = ev.clientY - start.y;
          if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
            moved = true;
            window.clearTimeout(timer);
          }
          // A sideways move only: scrolling up and down stays scrolling.
          if (Math.abs(dx) > Math.abs(dy) && dx < 0) setSlide({ mac: d.mac, dx: Math.max(-110, dx) });
        };
        const up = (ev: PointerEvent) => {
          window.clearTimeout(timer);
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", up);
          setSlide(null);
          if (ev.clientX - start.x < -56 && Math.abs(ev.clientY - start.y) < 40) {
            held.current = true;
            setSwiped((m) => (m === d.mac ? null : d.mac));
          }
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
      },
    };
  };
  const intoGroup = async (d: Device, id: string | null) => {
    const list = (h?.groups ?? []).map((g) => ({ ...g, macs: g.macs.filter((m) => m !== d.mac.toUpperCase()).concat(g.id === id ? [d.mac.toUpperCase()] : []) }));
    try {
      await saveGroups(list);
      setGrouping(null);
    } catch (e) {
      setSaid(why(e));
    }
  };

  const mark = async (d: Device, p: Record<string, unknown>) => {
    if (!pc) return;
    setSaid(null);
    try {
      await call(pc, "/home/set", { mac: d.mac, ...p });
      await refreshHome();
    } catch (e) {
      setSaid(why(e));
    }
  };
  const send = async (d: Device) => {
    if (!pc) return;
    setSaid(null);
    try {
      const r = await call<{ to: string }>(pc, "/home/message", { mac: d.mac, text });
      setText("");
      setSaid(L(`Надіслано на ${r.to} — прийде сповіщенням.`, `Sent to ${r.to} — it arrives as a notification.`));
    } catch (e) {
      setSaid(String(e).includes("no-app") ? L("На цьому пристрої немає застосунку DelphEye — повідомлення не дійде.", "This device has no DelphEye app — the message will not arrive.") : why(e));
    }
  };

  if (compass)
    return (
      <div className="screen">
        <button className="back ghost" onClick={() => setCompass(false)}>
          <Icon name="back" /> {L("До мережі", "To the network")}
        </button>
        <Measure />
      </div>
    );
  if (sorting)
    return (
      <div className="screen">
        <button className="back ghost" onClick={() => setSorting(false)}>
          <Icon name="back" /> {L("До мережі", "To the network")}
        </button>
        <Sorter done={() => setSorting(false)} />
      </div>
    );

  const all = h?.devices ?? [];
  const todo = unsorted(all);
  const groups: [string, Device[]][] = [
    [L("Цей ПК і роутер", "This PC and the router"), all.filter((d) => d.thisPc || isRouter(d))],
    [L("Не розібрані", "Not sorted"), todo],
    [L("Моє", "Mine"), all.filter((d) => d.trust === "mine" && !d.thisPc && !isRouter(d))],
    [L("Сім'я", "Family"), all.filter((d) => d.trust === "family")],
    [L("Гості", "Guests"), all.filter((d) => d.trust === "guest")],
    [L("Чужі", "Strangers"), all.filter((d) => d.trust === "stranger")],
  ];

  const row = (d: Device) => {
    const open = picked === d.mac;
    const fresh = isNew(d, h);
    const guestLeft = d.trust === "guest" && d.guestUntil ? Math.ceil((d.guestUntil - Date.now() / 1000) / 86400) : null;
    return (
      <li key={d.mac} className={`${d.online ? "" : "off"} ${open ? "picked" : ""}`} {...gestures(d)}>
        <button
          className="dev"
          style={slide?.mac === d.mac ? { transform: `translateX(${slide.dx}px)`, transition: "none" } : undefined}
          onClick={() => {
            // The end of a swipe or a hold is not a tap.
            if (held.current) {
              held.current = false;
              return;
            }
            setPicked(open ? null : d.mac);
            setName(d.name);
            setSaid(null);
          }}
        >
          <span className={`dev-icon ${d.trust ?? ""}`}>
            <Icon name={KIND_ICON[d.kind] ?? "unknown"} />
          </span>
          <span className="what">
            <b>{label(d)}</b>
            <small className="muted">
              {d.thisPc ? L("цей ПК", "this PC") : (kinds()[d.kind] ?? kinds().unknown)[1]} · {[d.ip, ...(d.also ?? [])].join(" · ")}
              {d.app ? L(" · з DelphEye", " · with DelphEye") : ""}
              {d.watched ? L(" · під наглядом", " · watched") : ""}
              {guestLeft !== null ? (guestLeft > 0 ? L(` · ще ${guestLeft} дн.`, ` · ${guestLeft} d left`) : L(" · час скінчився", " · time is up")) : ""}
            </small>
          </span>
          {d.trust === "stranger" ? <span className="badge risk">{L("чуже", "stranger")}</span> : fresh ? <span className="badge">{L("новий", "new")}</span> : <span />}
          <i className={d.online ? "dot on" : "dot"} />
        </button>
        {swiped === d.mac && !open && (
          <div className="swipe-acts" data-testid={`swipe-${d.mac}`}>
            {trustKinds().map((t) => (
              <button
                key={t.id}
                className={`${t.id} ${d.trust === t.id ? "on" : ""}`}
                onClick={() => {
                  setSwiped(null);
                  void mark(d, { trust: d.trust === t.id ? "" : t.id, days: t.id === "guest" ? 3 : undefined });
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
        {grouping === d.mac && (
          <div className="swipe-acts groups" data-testid={`group-pick-${d.mac}`}>
            {(h?.groups ?? []).length === 0 ? (
              <small className="muted">{L("Груп ще немає — створи нижче, у «Групах пристроїв».", "No groups yet — make one below, in Device groups.")}</small>
            ) : (
              (h?.groups ?? []).map((g) => {
                const inside = g.macs.includes(d.mac.toUpperCase());
                return (
                  <button key={g.id} className={inside ? "on" : ""} onClick={() => void intoGroup(d, inside ? null : g.id)}>
                    {inside ? "✓ " : ""}
                    {g.name}
                  </button>
                );
              })
            )}
            <button onClick={() => setGrouping(null)}>{L("Закрити", "Close")}</button>
          </div>
        )}
        {open && (
          <div className="dev-sheet">
            <p className="muted small">
              {d.mac}
              {d.randomMac ? L(" · приватна адреса — так роблять телефони й ноутбуки", " · private address — phones and laptops do this") : ""}
              {d.maker ? ` · ${L("ймовірно", "probably")} ${d.maker}` : ""} · {L("уперше", "first seen")} {ago(d.firstSeen)}
              {d.ports.length ? ` · ${L("відкриті порти", "open ports")}: ${d.ports.join(", ")}` : ""}
              {d.by ? ` · ${L("бачить", "seen by")} ${d.by}` : ""}
            </p>
            {pc && !d.thisPc && can.control(s.role) && (
              <>
                {!isRouter(d) && (
                  <>
                    <div className="seg">
                      {trustKinds().map((t) => (
                        <button key={t.id} className={d.trust === t.id ? `on ${t.id}` : ""} onClick={() => mark(d, { trust: d.trust === t.id ? "" : t.id, days: t.id === "guest" ? 3 : undefined })}>
                          {t.label}
                        </button>
                      ))}
                    </div>
                    <p className="muted small">{trustKinds().find((t) => t.id === d.trust)?.does ?? L("Ще не сказано, чиє це. Обери вище — від цього залежить, що DelphEye робитиме.", "Not said yet whose it is. Choose above — what DelphEye does depends on it.")}</p>
                  </>
                )}
                <button className={`switch ${d.watched ? "on" : ""}`} onClick={() => mark(d, { watched: !d.watched })}>
                  <span>
                    {L("Стежити", "Watch")}
                    <br />
                    <small>{d.watched ? L("Стежу: якщо зникне з мережі на 3 хв — тривога; повернеться — скажу.", "Watching: gone from the network for 3 min — an alert; back — I will say.") : L("Для того, що має працювати завжди: камера, NAS, розетка. Телефонам і ноутбукам не треба — вони зникають постійно.", "For what should always be on: a camera, a NAS, a plug. Not for phones and laptops — they come and go all the time.")}</small>
                  </span>
                </button>
                <div className="actions">
                  <input value={name} placeholder={L("Своя назва", "Your own name")} onChange={(e) => setName(e.target.value)} />
                  <button onClick={() => mark(d, { name })}>{L("Назвати", "Name it")}</button>
                </div>
                {!isRouter(d) && (
                  <div className="confirm">
                    <p>
                      <b>{L("Написати", "Write")}</b>
                    </p>
                    {d.app ? (
                      <div className="actions">
                        <input value={text} placeholder={L("Напр.: «Це твій телефон?»", "E.g.: \u201cIs this your phone?\u201d")} onChange={(e) => setText(e.target.value)} />
                        <button className="primary" disabled={!text.trim()} onClick={() => send(d)}>
                          {L("Надіслати", "Send")}
                        </button>
                      </div>
                    ) : (
                      <p className="muted small">
                        {L("Тут немає застосунку DelphEye, а Android і iPhone не приймають повідомлень із мережі (це захист). Щоб дізнатися, чий пристрій, хай власник відкриє на ньому адресу й сам напише назву:", "There is no DelphEye app here, and Android and iPhone do not take messages from the network (that is a safeguard). To learn whose device it is, let its owner open this address on it and type a name:")} <b>{`http://${pc.host}:${pc.port}/me`}</b>
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            {said && <p className="small">{said}</p>}
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="screen">
      <HomeControl />
      {pc && todo.length > 0 && (
        <section className="card hero check">
          <p className="greet">{L("Розбери свою мережу", "Sort your network")}</p>
          <h2>{todo.length === 1 ? L("1 пристрій чекає", "1 device is waiting") : L(`${todo.length} пристроїв чекають`, `${todo.length} devices are waiting`)}</h2>
          <p className="muted small">{L("Скажи, що твоє, що сім'ї, хто гість, а що чуже, — і DelphEye поводитиметься з кожним по-своєму.", "Say what is yours, what is family's, who is a guest and what is a stranger — and DelphEye treats each its own way.")}</p>
          <button className="primary" onClick={() => setSorting(true)}>
            {L("Почати", "Start")}
          </button>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>{L("Хто в мережі", "Who is on the network")}</h2>
          <span className="muted small">{h ? `${all.filter((d) => d.online).length} ${L("на зв'язку", "online")}` : ""}</span>
        </div>
        {!h ? (
          pc ? (
            <Skeleton rows={4} avatar />
          ) : (
            <p className="muted">{L("Мережу бачить ПК з DelphEye або сервер з агентом — під'єднай хоча б один.", "A PC with DelphEye or a server with the agent sees the network — connect at least one.")}</p>
          )
        ) : (
          groups
            .filter(([, l]) => l.length)
            .map(([title, l]) => (
              <div key={title}>
                <p className="group-title">{title}</p>
                <ul className="devices">{l.map(row)}</ul>
              </div>
            ))
        )}
      </section>

      {can.control(s.role) && <Groups />}

      {h && pc && (
        <section className="card">
          <div className="card-head">
            <h2>{L("Вартовий мережі", "Network guard")}</h2>
            <Icon name="shield" />
          </div>
          <ul className="guard">
            <li>{L("Підміна роутера (так підслуховують мережу) — стежу.", "A swapped router (how networks are eavesdropped) — watching.")}</li>
            <li>{L("Роутер, інтернет і DNS — щохвилини, кожна мережа окремо.", "Router, internet and DNS — every minute, each network on its own.")}</li>
            <li className={h.canary && h.canaryPorts.length ? "" : "warn"}>{L("Пастка для сканерів", "Scanner trap")} — {h.canary && h.canaryPorts.length ? L(`працює (порти ${h.canaryPorts.join(", ")})`, `on (ports ${h.canaryPorts.join(", ")})`) : L("вимкнена", "off")}.</li>
            <li className={h.upnp?.length ? "warn" : ""}>{L("Двері в інтернет через UPnP", "Doors to the internet via UPnP")} — {h.upnp === null ? L("роутер не відповів — відчинених не видно", "the router did not answer — none visible") : h.upnp.length ? L(`відчинено: ${h.upnp.length}`, `open: ${h.upnp.length}`) : L("жодних", "none")}.</li>
            <li className={h.signins ? "" : "warn"}>{L("Підбір пароля до ПК", "Password guessing on the PC")} — {h.signins ? L("стежу", "watching") : L("видно лише з правами адміністратора на ПК", "seen only with administrator rights on the PC")}.</li>
            <li>{L("Чужі — тривога щоразу, як з'являться; гості — коли скінчиться їхній час.", "Strangers — an alarm every time they show up; guests — when their time runs out.")}</li>
          </ul>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>{L("Компас до роутера", "Compass to the router")}</h2>
          <Icon name="compass" />
        </div>
        <p className="muted small">{L("Знайти, з якого боку роутер і де Wi-Fi слабшає.", "Find which way the router is and where Wi-Fi gets weaker.")}</p>
        <button onClick={() => setCompass(true)}>{L("Відкрити компас", "Open the compass")}</button>
      </section>
    </div>
  );
}
