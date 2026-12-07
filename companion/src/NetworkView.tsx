import { useMemo, useState } from "react";
import { isNew, mainPc, refreshHome, useHub, type Device } from "./hub";
import { Icon, KIND_ICON } from "./icons";
import { Measure } from "./Measure";
import { call, why } from "./nodes";
import { ago, KIND } from "./words";

/** What a device is to this home, and what DelphEye then does about it. */
export const TRUST: { id: string; label: string; does: string }[] = [
  { id: "mine", label: "Моє", does: "Нічого не тривожить. Можна стежити й писати." },
  { id: "family", label: "Сім'я", does: "Як твоє, але чиєсь інше." },
  { id: "guest", label: "Гість", does: "Дозволено на кілька днів; потім скажу, якщо досі тут." },
  { id: "stranger", label: "Чуже", does: "Щоразу, як з'явиться в мережі, — серйозна тривога." },
];

const label = (d: Device) => d.name || d.maker || (KIND[d.kind] ?? KIND.unknown)[1];
/** Devices that wait for the person to say whose they are (this PC and the router never ask). */
export const unsorted = (list: Device[]) => list.filter((d) => !d.trust && !d.thisPc && !d.gateway);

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
        <h2>Усі пристрої розібрано</h2>
        <p className="muted small">Нові з'являтимуться тут самі — DelphEye спитає про кожен.</p>
        {done && <button onClick={done}>Готово</button>}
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
      <p className="muted small">Розбери свою мережу · лишилось {left.length}</p>
      <div className="dev-icon">
        <Icon name={KIND_ICON[d.kind] ?? "unknown"} />
      </div>
      <h2>{label(d)}</h2>
      <p className="muted small">
        {(KIND[d.kind] ?? KIND.unknown)[1]} · {d.ip}
        {d.maker ? ` · ймовірно ${d.maker}` : ""}
        {d.randomMac ? " · приватна адреса (телефон чи ноутбук)" : ""} · уперше {ago(d.firstSeen)}
      </p>
      <p>Це твоє?</p>
      <div className="choices">
        {TRUST.map((t) => (
          <button key={t.id} disabled={busy} onClick={() => mark(t.id)} className={t.id === "stranger" ? "danger" : ""}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="seg" aria-label="Скільки днів гостю">
        {[1, 3, 7, 30].map((n) => (
          <button key={n} className={days === n ? "on guest" : ""} onClick={() => setDays(n)}>
            гість на {n} дн.
          </button>
        ))}
      </div>
      <button className="ghost" onClick={() => setSkipped([...skipped, d.mac])}>
        Не знаю — пізніше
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
  const h = s.home;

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
      setSaid(`Надіслано на ${r.to} — прийде сповіщенням.`);
    } catch (e) {
      setSaid(String(e).includes("no-app") ? "На цьому пристрої немає застосунку DelphEye — повідомлення не дійде." : why(e));
    }
  };

  if (compass)
    return (
      <div className="screen">
        <button className="back ghost" onClick={() => setCompass(false)}>
          <Icon name="back" /> До мережі
        </button>
        <Measure />
      </div>
    );
  if (sorting)
    return (
      <div className="screen">
        <button className="back ghost" onClick={() => setSorting(false)}>
          <Icon name="back" /> До мережі
        </button>
        <Sorter done={() => setSorting(false)} />
      </div>
    );

  const all = h?.devices ?? [];
  const todo = unsorted(all);
  const groups: [string, Device[]][] = [
    ["Цей ПК і роутер", all.filter((d) => d.thisPc || d.gateway)],
    ["Не розібрані", todo],
    ["Моє", all.filter((d) => d.trust === "mine" && !d.thisPc && !d.gateway)],
    ["Сім'я", all.filter((d) => d.trust === "family")],
    ["Гості", all.filter((d) => d.trust === "guest")],
    ["Чужі", all.filter((d) => d.trust === "stranger")],
  ];

  const row = (d: Device) => {
    const open = picked === d.mac;
    const fresh = isNew(d, h);
    const guestLeft = d.trust === "guest" && d.guestUntil ? Math.ceil((d.guestUntil - Date.now() / 1000) / 86400) : null;
    return (
      <li key={d.mac} className={`${d.online ? "" : "off"} ${open ? "picked" : ""}`}>
        <button
          className="dev"
          onClick={() => {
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
              {d.thisPc ? "цей ПК" : (KIND[d.kind] ?? KIND.unknown)[1]} · {[d.ip, ...(d.also ?? [])].join(" · ")}
              {d.app ? " · з DelphEye" : ""}
              {d.watched ? " · під наглядом" : ""}
              {guestLeft !== null ? (guestLeft > 0 ? ` · ще ${guestLeft} дн.` : " · час скінчився") : ""}
            </small>
          </span>
          {d.trust === "stranger" ? <span className="badge risk">чуже</span> : fresh ? <span className="badge">новий</span> : <span />}
          <i className={d.online ? "dot on" : "dot"} />
        </button>
        {open && (
          <div className="sheet">
            <p className="muted small">
              {d.mac}
              {d.randomMac ? " · приватна адреса — так роблять телефони й ноутбуки" : ""}
              {d.maker ? ` · ймовірно ${d.maker}` : ""} · уперше {ago(d.firstSeen)}
              {d.ports.length ? ` · відкриті порти: ${d.ports.join(", ")}` : ""}
              {d.by ? ` · бачить ${d.by}` : ""}
            </p>
            {pc && !d.thisPc && (
              <>
                {!d.gateway && (
                  <>
                    <div className="seg">
                      {TRUST.map((t) => (
                        <button key={t.id} className={d.trust === t.id ? `on ${t.id}` : ""} onClick={() => mark(d, { trust: d.trust === t.id ? "" : t.id, days: t.id === "guest" ? 3 : undefined })}>
                          {t.label}
                        </button>
                      ))}
                    </div>
                    <p className="muted small">{TRUST.find((t) => t.id === d.trust)?.does ?? "Ще не сказано, чиє це. Обери вище — від цього залежить, що DelphEye робитиме."}</p>
                  </>
                )}
                <button className={`switch ${d.watched ? "on" : ""}`} onClick={() => mark(d, { watched: !d.watched })}>
                  <span>
                    Стежити
                    <br />
                    <small>{d.watched ? "скажу, якщо зникне на 3 хв" : "якщо має бути завжди увімкнене"}</small>
                  </span>
                </button>
                <div className="actions">
                  <input value={name} placeholder="Своя назва" onChange={(e) => setName(e.target.value)} />
                  <button onClick={() => mark(d, { name })}>Назвати</button>
                </div>
                {!d.gateway && (
                  <div className="confirm">
                    <p>
                      <b>Написати</b>
                    </p>
                    {d.app ? (
                      <div className="actions">
                        <input value={text} placeholder="Напр.: «Це твій телефон?»" onChange={(e) => setText(e.target.value)} />
                        <button className="primary" disabled={!text.trim()} onClick={() => send(d)}>
                          Надіслати
                        </button>
                      </div>
                    ) : (
                      <p className="muted small">
                        Тут немає застосунку DelphEye, а Android і iPhone не приймають повідомлень із мережі (це захист). Щоб дізнатися, чий пристрій, хай власник відкриє на ньому адресу й сам напише назву: <b>{`http://${pc.host}:${pc.port}/me`}</b>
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
      {pc && todo.length > 0 && (
        <section className="card hero check">
          <p className="greet">Розбери свою мережу</p>
          <h2>{todo.length === 1 ? "1 пристрій чекає" : `${todo.length} пристроїв чекають`}</h2>
          <p className="muted small">Скажи, що твоє, що сім'ї, хто гість, а що чуже, — і DelphEye поводитиметься з кожним по-своєму.</p>
          <button className="primary" onClick={() => setSorting(true)}>
            Почати
          </button>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Хто в мережі</h2>
          <span className="muted small">{h ? `${all.filter((d) => d.online).length} на зв'язку` : ""}</span>
        </div>
        {!h ? (
          <p className="muted">{pc ? "Дивлюся…" : "Мережу бачить ПК з DelphEye або сервер з агентом — під'єднай хоча б один."}</p>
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

      {h && pc && (
        <section className="card">
          <div className="card-head">
            <h2>Вартовий мережі</h2>
            <Icon name="shield" />
          </div>
          <ul className="guard">
            <li>Підміна роутера (так підслуховують мережу) — стежу.</li>
            <li>Роутер, інтернет і DNS — щохвилини, кожна мережа окремо.</li>
            <li className={h.canary && h.canaryPorts.length ? "" : "warn"}>Пастка для сканерів — {h.canary && h.canaryPorts.length ? `працює (порти ${h.canaryPorts.join(", ")})` : "вимкнена"}.</li>
            <li className={h.upnp?.length ? "warn" : ""}>Двері в інтернет через UPnP — {h.upnp === null ? "у роутері вимкнено (добре)" : h.upnp.length ? `відчинено: ${h.upnp.length}` : "жодних"}.</li>
            <li className={h.signins ? "" : "warn"}>Підбір пароля до ПК — {h.signins ? "стежу" : "видно лише з правами адміністратора на ПК"}.</li>
            <li>Чужі — тривога щоразу, як з'являться; гості — коли скінчиться їхній час.</li>
          </ul>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Компас до роутера</h2>
          <Icon name="compass" />
        </div>
        <p className="muted small">Знайти, з якого боку роутер і де Wi-Fi слабшає.</p>
        <button onClick={() => setCompass(true)}>Відкрити компас</button>
      </section>
    </div>
  );
}
