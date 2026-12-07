import { useState } from "react";
import { isNew, mainPc, refreshHome, useHub, type Device } from "./hub";
import { Measure } from "./Measure";
import { call, why } from "./nodes";
import { ago, KIND } from "./words";

/**
 * Everyone on the home network: named, with what each is, who is new and who is under watch; and what the
 * guard watches for (someone posing as the router, scans, doors opened to the internet).
 */
export function NetworkView() {
  const s = useHub();
  const pc = mainPc(s);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [compass, setCompass] = useState(false);
  const h = s.home;

  const mark = async (d: Device, p: { watched?: boolean; trusted?: boolean; name?: string }) => {
    if (!pc) return;
    setSaid(null);
    try {
      await call(pc, "/home/set", { mac: d.mac, ...p });
      await refreshHome();
    } catch (e) {
      setSaid(why(e));
    }
  };

  const [text, setText] = useState("");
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
      <>
        <button className="ghost" onClick={() => setCompass(false)}>
          ← До мережі
        </button>
        <Measure />
      </>
    );

  return (
    <>
      <section className="card">
        <h2>Хто в мережі</h2>
        {!h ? (
          <p className="muted">{pc ? "Дивлюся…" : "Мережу бачить ПК з DelphEye або сервер з агентом — під'єднай хоча б один."}</p>
        ) : (
          <ul className="devices">
            {h.devices.map((d) => {
              const [icon, word] = KIND[d.kind] ?? KIND.unknown;
              const fresh = isNew(d, h);
              const open = picked === d.mac;
              return (
                <li key={d.mac} className={`${d.online ? "" : "off"} ${open ? "picked" : ""}`}>
                  <button
                    className="dev"
                    onClick={() => {
                      setPicked(open ? null : d.mac);
                      setName(d.name);
                    }}
                  >
                    <span className="icon">{icon}</span>
                    <span className="what">
                      <b>{d.name || d.maker || word}</b>
                      <small className="muted">
                        {d.thisPc ? "цей ПК" : word} · {[d.ip, ...(d.also ?? [])].join(" · ")}
                        {d.app ? " · з DelphEye" : ""}
                        {d.watched ? " · під наглядом" : ""}
                      </small>
                    </span>
                    {fresh && <span className="badge">новий</span>}
                    <i className={d.online ? "dot on" : "dot"} />
                  </button>
                  {open && (
                    <div className="sheet">
                      <p className="muted small">
                        {d.mac}
                        {d.randomMac ? " (приватна адреса — так роблять телефони й ноутбуки)" : ""}
                        {d.maker ? ` · ймовірно ${d.maker}` : ""} · уперше {ago(d.firstSeen)}
                        {d.ports.length ? ` · відкриті порти: ${d.ports.join(", ")}` : ""}
                        {d.by ? ` · бачить ${d.by}` : ""}
                      </p>
                      {pc && !d.thisPc && (
                        <>
                          <button className={`switch ${d.watched ? "on" : ""}`} onClick={() => mark(d, { watched: !d.watched })}>
                            <span>Стежити</span>
                            <small>{d.watched ? "скажу, якщо зникне" : "вимкнено"}</small>
                          </button>
                          <div className="actions">
                            <input value={name} placeholder="Своя назва" onChange={(e) => setName(e.target.value)} />
                            <button onClick={() => mark(d, { name })}>Назвати</button>
                          </div>
                          {!d.gateway && (
                            <div className="confirm">
                              <p>
                                <b>Надіслати повідомлення</b>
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
                                  Тут немає застосунку DelphEye, а Android і iPhone не приймають повідомлень із мережі (це захист). Щоб дізнатися, чий пристрій, хай власник відкриє на ньому адресу — і сам напише назву:{" "}
                                  <b>{`http://${pc.host}:${pc.port}/me`}</b>
                                </p>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {said && <p className="error">{said}</p>}
      </section>

      {h && pc && (
        <section className="card">
          <h2>Вартовий мережі</h2>
          <ul className="guard">
            <li className="ok">Підміна роутера (підслуховування) — стежу.</li>
            <li className="ok">Роутер, інтернет і DNS — стежу щохвилини.</li>
            <li className={h.canary && h.canaryPorts.length ? "ok" : "warn"}>
              Пастка для сканерів — {h.canary && h.canaryPorts.length ? `працює (порти ${h.canaryPorts.join(", ")})` : "вимкнена"}.
            </li>
            <li className={h.upnp === null ? "ok" : h.upnp.length ? "warn" : "ok"}>
              Двері в інтернет через UPnP — {h.upnp === null ? "у роутері вимкнено (добре)" : h.upnp.length ? `відчинено: ${h.upnp.length}` : "жодних"}.
            </li>
            <li className={h.signins ? "ok" : "warn"}>Підбір пароля до ПК — {h.signins ? "стежу" : "видно лише з правами адміністратора на ПК"}.</li>
          </ul>
          {h.upnp?.map((m) => (
            <p key={`${m.protocol}:${m.external}`} className="muted small">
              {m.external}/{m.protocol} → {m.client}:{m.internal} {m.description ? `«${m.description}»` : ""}
            </p>
          ))}
        </section>
      )}

      <section className="card">
        <h2>Компас до роутера</h2>
        <p className="muted small">Знайти, з якого боку роутер і де Wi-Fi слабшає.</p>
        <button onClick={() => setCompass(true)}>Відкрити компас</button>
      </section>
    </>
  );
}
