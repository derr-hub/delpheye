import { useState } from "react";
import { refresh, useHub } from "./hub";
import { call, why, type Node } from "./nodes";
import { Procs } from "./Procs";
import { ago, clock, gb, grouped, rate, span, times, tone } from "./words";

/** A Linux server with the DelphEye agent: its state, what went wrong on it, and a few actions. */
export function ServerPanel({ node }: { node: Node }) {
  const s = useHub();
  const l = s.live[node.id];
  const st = l?.status;
  const [asking, setAsking] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (action: string, extra: Record<string, unknown> = {}, done = "Готово.") => {
    setBusy(true);
    setSaid(null);
    try {
      await call(node, "/act", { action, ...extra });
      setSaid({ text: done });
      void refresh(node);
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  if (!st) return <section className="card"><p className="muted">{l?.lost ? "Сервер не відповідає. Агент має працювати, а телефон — бути в тій самій мережі." : "Під'єднуюсь до сервера…"}</p></section>;
  const disks: { mount: string; used: number; total: number }[] = st.disks ?? [];
  const failed: string[] = st.failed ?? [];
  const groups = grouped(l.alerts ?? []).slice(0, 8);

  return (
    <>
      <section className="card">
        <h2>{st.name}</h2>
        <p className="muted small">
          {st.os ?? "Linux"}
          {st.on ? ` · увімкнений ${clock(st.on)} · ${span(st.uptime)}` : ""}
        </p>
        <div className="grid">
          <div className={`tile ${tone(st.cpu, 75, 92)}`}>
            <b>{Math.round(st.cpu)}%</b>
            <span>процесор</span>
          </div>
          <div className={`tile ${tone(st.ram, 85, 95)}`}>
            <b>{Math.round(st.ram)}%</b>
            <span>пам'ять</span>
          </div>
          <div className={`tile ${tone(st.cpuTemp, 75, 85)}`}>
            <b>{st.cpuTemp ?? "—"}°</b>
            <span>температура</span>
          </div>
          <div className={`tile ${st.load?.[1] !== undefined ? tone(st.load[1] / Math.max(1, st.cores), 1, 2) : ""}`}>
            <b>{st.load?.[1]?.toFixed?.(1) ?? "—"}</b>
            <span>навантаження</span>
          </div>
          <div className="tile">
            <b className="two">
              ↓ {rate(st.netRx ?? 0)}
              <br />↑ {rate(st.netTx ?? 0)}
            </b>
            <span>мережа</span>
          </div>
          <div className={`tile ${failed.length ? "bad" : "ok"}`}>
            <b>{failed.length}</b>
            <span>впалих служб</span>
          </div>
        </div>
        {disks.map((d) => {
          const pct = (d.used / Math.max(1, d.total)) * 100;
          return (
            <div key={d.mount} className="bar">
              <span>
                {d.mount} · вільно {gb(d.total - d.used)}
              </span>
              <i className={tone(pct, 85, 95)} style={{ width: `${Math.round(pct)}%` }} />
            </div>
          );
        })}
      </section>

      {failed.length > 0 && (
        <section className="card">
          <h2>Впалі служби</h2>
          {failed.map((u) => (
            <div key={u} className="row-act">
              <span>{u}</span>
              <button disabled={busy} onClick={() => act("restart-service", { name: u }, `Службу ${u} перезапущено.`)}>
                Перезапустити
              </button>
            </div>
          ))}
        </section>
      )}

      <Procs node={node} />

      <section className="card">
        <h2>Керування</h2>
        <div className="actions">
          {[
            ["reboot", "Перезавантажити"],
            ["shutdown", "Вимкнути"],
          ].map(([a, label]) => (
            <button key={a} disabled={busy} className={asking === a ? "on" : ""} onClick={() => setAsking(asking === a ? null : a)}>
              {label}
            </button>
          ))}
          <button disabled={busy} onClick={() => act("cancel-power", {}, "Перезавантаження чи вимкнення скасовано.")}>
            Скасувати
          </button>
        </div>
        {asking && (
          <div className="confirm">
            <p>{asking === "reboot" ? "Перезавантажити сервер через хвилину? Його служби будуть недоступні, доки він не запуститься." : "Вимкнути сервер через хвилину? Увімкнути його знову з телефона не вийде."}</p>
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => act(asking, {}, asking === "reboot" ? "Сервер перезавантажиться за хвилину. Можна скасувати." : "Сервер вимкнеться за хвилину. Можна скасувати.")}>
                Так
              </button>
              <button onClick={() => setAsking(null)}>Ні</button>
            </div>
          </div>
        )}
        {said && <p className={said.bad ? "error" : "muted small"}>{said.text}</p>}
        {(st.ports?.length ?? 0) > 0 && <p className="muted small">Відкриті для мережі порти: {st.ports.join(", ")}</p>}
      </section>

      <section className="card">
        <h2>Тривоги сервера</h2>
        {!groups.length ? (
          <p className="muted">Тихо.</p>
        ) : (
          <ul className="alerts">
            {groups.map(({ a, times: n }) => (
              <li key={a.id} className={a.level}>
                <b>{a.titleUk || a.title}</b>
                <span>{a.bodyUk || a.body}</span>
                <small className="muted">{n > 1 ? `${times(n)} · востаннє ${ago(a.at)}` : ago(a.at)}</small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
