import { useState } from "react";
import { Skeleton } from "./Skeleton";
import { bodyOf, refresh, titleOf, useHub } from "./hub";
import { call, why, type Node } from "./nodes";
import { Procs } from "./Procs";
import { ago, clock, gb, grouped, rate, span, times, tone } from "./words";
import { L } from "./lang";

/** A Linux server with the DelphEye agent: its state, what went wrong on it, and a few actions. */
export function ServerPanel({ node }: { node: Node }) {
  const s = useHub();
  const l = s.live[node.id];
  const st = l?.status;
  const [asking, setAsking] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (action: string, extra: Record<string, unknown> = {}, done = L("Готово.", "Done.")) => {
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

  if (!st) return <section className="card">{l?.lost ? <p className="muted">{L("Сервер не відповідає. Агент має працювати, а телефон — бути в тій самій мережі.", "The server does not answer. The agent must be running, and the phone on the same network.")}</p> : <Skeleton rows={5} />}</section>;
  const disks: { mount: string; used: number; total: number }[] = st.disks ?? [];
  const failed: string[] = st.failed ?? [];
  const groups = grouped(l.alerts ?? []).slice(0, 8);

  return (
    <>
      <section className="card">
        <h2>{st.name}</h2>
        <p className="muted small">
          {st.os ?? "Linux"}
          {st.on ? ` · ${L("увімкнений", "on since")} ${clock(st.on)} · ${span(st.uptime)}` : ""}
        </p>
        <div className="grid">
          <div className={`tile ${tone(st.cpu, 75, 92)}`}>
            <b>{Math.round(st.cpu)}%</b>
            <span>{L("процесор", "CPU")}</span>
          </div>
          <div className={`tile ${tone(st.ram, 85, 95)}`}>
            <b>{Math.round(st.ram)}%</b>
            <span>{L("пам'ять", "memory")}</span>
          </div>
          <div className={`tile ${tone(st.cpuTemp, 75, 85)}`}>
            <b>{st.cpuTemp ?? "—"}°</b>
            <span>{L("температура", "temperature")}</span>
          </div>
          <div className={`tile ${st.load?.[1] !== undefined ? tone(st.load[1] / Math.max(1, st.cores), 1, 2) : ""}`}>
            <b>{st.load?.[1]?.toFixed?.(1) ?? "—"}</b>
            <span>{L("навантаження", "load")}</span>
          </div>
          <div className="tile">
            <b className="two">
              ↓ {rate(st.netRx ?? 0)}
              <br />↑ {rate(st.netTx ?? 0)}
            </b>
            <span>{L("мережа", "network")}</span>
          </div>
          <div className={`tile ${failed.length ? "bad" : "ok"}`}>
            <b>{failed.length}</b>
            <span>{L("впалих служб", "failed services")}</span>
          </div>
        </div>
        {disks.map((d) => {
          const pct = (d.used / Math.max(1, d.total)) * 100;
          return (
            <div key={d.mount} className="bar">
              <span>
                {d.mount} · {L("вільно", "free")} {gb(d.total - d.used)}
              </span>
              <i className={tone(pct, 85, 95)} style={{ width: `${Math.round(pct)}%` }} />
            </div>
          );
        })}
      </section>

      {failed.length > 0 && (
        <section className="card">
          <h2>{L("Впалі служби", "Failed services")}</h2>
          {failed.map((u) => (
            <div key={u} className="row-act">
              <span>{u}</span>
              <button disabled={busy} onClick={() => act("restart-service", { name: u }, L(`Службу ${u} перезапущено.`, `Service ${u} restarted.`))}>
                {L("Перезапустити", "Restart")}
              </button>
            </div>
          ))}
        </section>
      )}

      <Procs node={node} />

      <section className="card">
        <h2>{L("Керування", "Control")}</h2>
        <div className="actions">
          {[
            ["reboot", L("Перезавантажити", "Restart")],
            ["shutdown", L("Вимкнути", "Shut down")],
          ].map(([a, label]) => (
            <button key={a} disabled={busy} className={asking === a ? "on" : ""} onClick={() => setAsking(asking === a ? null : a)}>
              {label}
            </button>
          ))}
          <button disabled={busy} onClick={() => act("cancel-power", {}, L("Перезавантаження чи вимкнення скасовано.", "The restart or shutdown is cancelled."))}>
            {L("Скасувати", "Cancel")}
          </button>
        </div>
        {asking && (
          <div className="confirm">
            <p>{asking === "reboot" ? L("Перезавантажити сервер через хвилину? Його служби будуть недоступні, доки він не запуститься.", "Restart the server in a minute? Its services are down until it is back up.") : L("Вимкнути сервер через хвилину? Увімкнути його знову з телефона не вийде.", "Shut the server down in a minute? The phone cannot turn it back on.")}</p>
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => act(asking, {}, asking === "reboot" ? L("Сервер перезавантажиться за хвилину. Можна скасувати.", "The server restarts in a minute. It can be cancelled.") : L("Сервер вимкнеться за хвилину. Можна скасувати.", "The server shuts down in a minute. It can be cancelled."))}>
                {L("Так", "Yes")}
              </button>
              <button onClick={() => setAsking(null)}>{L("Ні", "No")}</button>
            </div>
          </div>
        )}
        {said && <p className={said.bad ? "error" : "muted small"}>{said.text}</p>}
        {(st.ports?.length ?? 0) > 0 && <p className="muted small">{L("Відкриті для мережі порти", "Ports open to the network")}: {st.ports.join(", ")}</p>}
      </section>

      <section className="card">
        <h2>{L("Тривоги сервера", "Server alarms")}</h2>
        {!groups.length ? (
          <p className="muted">{L("Тихо.", "Quiet.")}</p>
        ) : (
          <ul className="alerts">
            {groups.map(({ a, times: n }) => (
              <li key={a.id} className={a.level}>
                <b>{titleOf(a)}</b>
                <span>{bodyOf(a)}</span>
                <small className="muted">{n > 1 ? `${times(n)} · ${L("востаннє", "last")} ${ago(a.at)}` : ago(a.at)}</small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
