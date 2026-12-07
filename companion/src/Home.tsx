import { isNew, mainPc, useHub, verdict, type Alert } from "./hub";
import { Icon } from "./icons";
import type { Node } from "./nodes";
import { unsorted } from "./NetworkView";
import { ago, grouped, times } from "./words";

export type Tab = "home" | "devices" | "network" | "chats";

const greet = () => {
  const h = new Date().getHours();
  return h < 5 ? "Доброї ночі" : h < 12 ? "Доброго ранку" : h < 18 ? "Доброго дня" : "Доброго вечора";
};

/**
 * The home at a glance: one sentence for how it is, quick ways in (ask the Eye, sort the network, the
 * compass), every machine with its state, the network, what is coming, and what happened.
 */
export function Home({ open, go, chat }: { open: (n: Node) => void; go: (tab: Tab) => void; chat: (id: string) => void }) {
  const s = useHub();
  const v = verdict(s);
  const pc = mainPc(s);
  const pcIds = new Set((pc ? (s.live[pc.id]?.alerts ?? []) : []).map((a) => a.id));
  const feed: (Alert & { from: string })[] = [
    ...s.nodes.flatMap((n) => (s.live[n.id]?.alerts ?? []).map((a) => ({ ...a, from: n.name }))),
    ...s.homeAlerts.filter((a) => !pcIds.has(a.id)).map((a) => ({ ...a, from: pc?.name ?? "" })),
  ].sort((a, b) => b.at - a.at);
  const groups = grouped(feed).slice(0, 6);
  const devices = s.home?.devices ?? [];
  const online = devices.filter((d) => d.online).length;
  const fresh = devices.filter((d) => isNew(d, s.home)).length;
  const todo = unsorted(devices).length;
  const strangers = devices.filter((d) => d.trust === "stranger" && d.online).length;
  const coming = (s.home?.forecast ?? []).filter((f) => f.level !== "info");

  return (
    <div className="screen">
      <section className={`card hero ${v.level}`} data-testid="home-verdict">
        <p className="greet">{greet()}</p>
        <h2>{v.level === "alarm" ? "Тривога вдома" : v.level === "check" ? "Є що перевірити" : "Удома спокійно"}</h2>
        <p className="muted small">
          {v.level === "alarm"
            ? v.risky[0]?.titleUk || v.risky[0]?.title
            : v.level === "check"
              ? s.nodes.some((n) => s.live[n.id]?.lost)
                ? "Не всі пристрої на зв'язку."
                : v.risky[0]?.titleUk || v.risky[0]?.title
              : "Жодних загроз і збоїв за останні години."}
        </p>
        <div className="quick">
          <button onClick={() => chat("eye")}>
            <Icon name="eye" />
            Запитати Око
          </button>
          <button onClick={() => go("network")}>
            <Icon name="shield" />
            {todo ? `Розібрати (${todo})` : "Мережа"}
          </button>
          <button onClick={() => go("chats")}>
            <Icon name="chat" />
            Розмови
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Пристрої</h2>
          <button className="icon-btn" onClick={() => go("devices")} aria-label="Додати">
            <Icon name="plus" />
          </button>
        </div>
        <ul className="devices">
          {s.nodes.map((n) => {
            const l = s.live[n.id];
            const st = l?.status;
            const ok = l && !l.lost && !l.forgotten;
            return (
              <li key={n.id}>
                <button className="dev" onClick={() => open(n)}>
                  <span className="dev-icon">
                    <Icon name={n.kind === "linux" ? "server" : "pc"} />
                  </span>
                  <span className="what">
                    <b>{n.name}</b>
                    <small className="muted">{!l ? "під'єднуюсь…" : l.forgotten ? "забув цей телефон" : l.lost ? "не на зв'язку" : `процесор ${Math.round(st?.cpu ?? 0)}%${st?.cpuTemp ? ` · ${st.cpuTemp}°` : ""} · пам'ять ${Math.round(st?.ram ?? 0)}%`}</small>
                  </span>
                  <span />
                  <i className={ok ? "dot on" : "dot"} />
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card" onClick={() => go("network")}>
        <div className="card-head">
          <h2>Мережа</h2>
          <Icon name="network" />
        </div>
        {s.home ? (
          <p>
            Зараз на зв'язку <b>{online}</b> пристр.
            {strangers > 0 ? <span className="error"> · чужих: {strangers}</span> : null}
            {fresh > 0 ? <span className="warn"> · нових за добу: {fresh}</span> : null}
            {todo > 0 ? <span className="muted"> · не розібрано: {todo}</span> : null}
          </p>
        ) : (
          <p className="muted">{pc ? "Дивлюся, хто в мережі…" : "Мережу бачить ПК з DelphEye — під'єднай його."}</p>
        )}
      </section>

      {coming.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>Що буде</h2>
            <Icon name="spark" />
          </div>
          {coming.map((f) => (
            <p key={f.id} className={`state ${f.level}`}>
              <b>{f.titleUk}</b>
              <br />
              <span className="small">{f.textUk}</span>
            </p>
          ))}
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Що відбувалося</h2>
          <Icon name="bell" />
        </div>
        {!groups.length ? (
          <p className="muted">Тихо: жодних подій.</p>
        ) : (
          <ul className="alerts">
            {groups.map(({ a, times: n }) => (
              <li key={`${a.from}:${a.id}`} className={a.level}>
                <b>{a.titleUk || a.title}</b>
                <span>{a.bodyUk || a.body}</span>
                <small className="muted">
                  {a.from} · {n > 1 ? `${times(n)} · востаннє ${ago(a.at)}` : ago(a.at)}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
