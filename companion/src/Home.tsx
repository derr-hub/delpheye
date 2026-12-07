import { isNew, mainPc, syncWatch, useHub, verdict, type Alert } from "./hub";
import type { Node } from "./nodes";
import { ago, grouped, times } from "./words";

/**
 * The home at a glance: one word for how it is, every machine with its state, the network, what is coming,
 * and everything that happened — from all machines in one feed.
 */
export function Home({ open, go }: { open: (n: Node) => void; go: (tab: "devices" | "network" | "eye") => void }) {
  const s = useHub();
  const v = verdict(s);
  const pc = mainPc(s);
  // The main PC's home alerts reach further back than its latest 20; the ones in both show once.
  const pcIds = new Set((pc ? (s.live[pc.id]?.alerts ?? []) : []).map((a) => a.id));
  const feed: (Alert & { from: string })[] = [
    ...s.nodes.flatMap((n) => (s.live[n.id]?.alerts ?? []).map((a) => ({ ...a, from: n.name }))),
    ...s.homeAlerts.filter((a) => !pcIds.has(a.id)).map((a) => ({ ...a, from: pc?.name ?? "" })),
  ].sort((a, b) => b.at - a.at);
  const groups = grouped(feed).slice(0, 12);
  const online = s.home?.devices.filter((d) => d.online).length ?? 0;
  const fresh = s.home?.devices.filter((d) => isNew(d, s.home)).length ?? 0;
  const coming = (s.home?.forecast ?? []).filter((f) => f.level !== "info");

  return (
    <>
      <section className={`card verdict ${v.level}`} data-testid="home-verdict">
        <h2>{v.level === "alarm" ? "Тривога вдома" : v.level === "check" ? "Є що перевірити" : "Удома спокійно"}</h2>
        <p className="muted">
          {v.level === "alarm"
            ? v.risky[0]?.titleUk || v.risky[0]?.title
            : v.level === "check"
              ? s.nodes.some((n) => s.live[n.id]?.lost)
                ? "Не всі пристрої на зв'язку."
                : v.risky[0]?.titleUk || v.risky[0]?.title
              : "Жодних загроз і збоїв за останні години."}
        </p>
        <button className="ghost" onClick={() => go("eye")}>
          Запитати Око, що відбувається
        </button>
      </section>

      <section className="card">
        <h2>Пристрої</h2>
        <div className="chips">
          {s.nodes.map((n) => {
            const l = s.live[n.id];
            const st = l?.status;
            const state = !l ? "wait" : l.forgotten ? "bad" : l.lost ? "bad" : "ok";
            return (
              <button key={n.id} className={`chip ${state}`} onClick={() => open(n)}>
                <span>{n.kind === "linux" ? "🖥️" : "💻"} {n.name}</span>
                <small>{!l ? "…" : l.forgotten ? "забув телефон" : l.lost ? "не на зв'язку" : `${Math.round(st?.cpu ?? 0)}%${st?.cpuTemp ? ` · ${st.cpuTemp}°` : ""}`}</small>
              </button>
            );
          })}
          <button className="chip add" onClick={() => go("devices")}>
            + Додати
          </button>
        </div>
      </section>

      <section className="card" onClick={() => go("network")}>
        <h2>Мережа</h2>
        {s.home ? (
          <p>
            Зараз у мережі <b>{online}</b> пристр.{fresh > 0 ? <span className="warn"> · нових за добу: {fresh}</span> : null}
          </p>
        ) : (
          <p className="muted">{pc ? "Дивлюся, хто в мережі…" : "Мережу бачить ПК з DelphEye — під'єднай його."}</p>
        )}
      </section>

      {coming.length > 0 && (
        <section className="card">
          <h2>Що буде</h2>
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
        <h2>Що відбувалося</h2>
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

      <section className="card">
        <button className={`switch ${s.watch ? "on" : ""}`} onClick={() => void syncWatch(!s.watch)}>
          <span>Сповіщення у фоні</span>
          <small>{s.watch ? "увімкнено" : "вимкнено"}</small>
        </button>
        <p className="muted small">
          {s.watch
            ? "Телефон питає всі пристрої кожні пів хвилини навіть із закритим застосунком і показує нове сповіщенням. Удома, через Wi-Fi; поза домом сповіщень немає — сервера посередині немає."
            : "Сповіщення приходять, лише поки застосунок відкритий."}
        </p>
      </section>
    </>
  );
}
