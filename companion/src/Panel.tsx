import { useEffect, useState } from "react";
import { refresh, useHub } from "./hub";
import { call, why, type Node } from "./nodes";
import { Procs } from "./Procs";
import { ago, clock, gb, grouped, mb, rate, span, times, tone } from "./words";

interface Alert {
  id: number;
  at: number;
  kind: string;
  level: "info" | "warn" | "risk";
  title: string;
  body: string;
}

interface Status {
  name: string;
  cpu: number;
  ram: number;
  gpu: number | null;
  cpuTemp: number | null;
  gpuTemp: number | null;
  fps: number | null;
  game: { name: string; minutes: number } | null;
  gameMode: boolean;
  /** Seconds since the PC was switched on or woken (older DelphEye: since the last restart). */
  uptime: number;
  /** When it was switched on or woken, Unix seconds (DelphEye 0.8+). */
  on?: number;
  gameModeAllowed?: boolean;
  battery?: { percent: number; plugged: boolean; charging: boolean } | null;
  diskFree?: number | null;
  diskTotal?: number | null;
  netRx?: number;
  netTx?: number;
  busy?: { name: string; cpu: number; memory: number }[];
  protection?: { off: string[]; hit: { at: number; action: string; name: string | null; paused?: boolean | null } | null };
  lastAlert: Alert | null;
}

type Action = "lock" | "screen-off" | "sleep";
type Power = "restart" | "shutdown";

const OFF_NAMES: Record<string, string> = {
  guard: "автоматичний захист",
  ransom: "щит від шифрувальників",
  usb: "нагляд за USB",
  net: "нагляд за мережею",
};

const ACTIONS: Record<Action, { label: string; ask: string; yes: string; done: string }> = {
  lock: { label: "Заблокувати", ask: "Заблокувати комп'ютер? Щоб продовжити на ньому, треба буде ввести пароль або PIN.", yes: "Так, заблокувати", done: "Комп'ютер заблоковано." },
  "screen-off": { label: "Вимкнути екран", ask: "Вимкнути екран комп'ютера? Усе продовжить працювати; екран увімкнеться від миші чи клавіатури.", yes: "Так, вимкнути екран", done: "Екран вимкнено." },
  sleep: { label: "Приспати", ask: "Приспати комп'ютер? Незбережене залишиться в пам'яті, але зв'язок із телефоном пропаде, доки його не розбудять.", yes: "Так, приспати", done: "Комп'ютер засинає." },
};

const POWER: Record<Power, { label: string; ask: string; yes: string; done: string }> = {
  restart: { label: "Перезавантажити", ask: "Перезавантажити комп'ютер через хвилину? Windows покаже попередження; незбережене в програмах може пропасти.", yes: "Так, перезавантажити", done: "Комп'ютер перезавантажиться за хвилину. Можна скасувати." },
  shutdown: { label: "Вимкнути", ask: "Вимкнути комп'ютер через хвилину? Увімкнути його з телефона не вийде.", yes: "Так, вимкнути", done: "Комп'ютер вимкнеться за хвилину. Можна скасувати." },
};

/**
 * The PC from the sofa: load, temperatures, FPS and the game in front, the disk, network, battery and
 * protection, refreshed every two seconds; a few actions behind a confirmation; DelphEye's alerts as phone
 * notifications. Only on the home network, only with the pairing.
 */
export function Panel({ node }: { node: Node }) {
  const hubState = useHub();
  const live = hubState.live[node.id];
  const [fast, setFast] = useState<Status | null>(null);
  const [allAlerts, setAllAlerts] = useState(false);
  const [asking, setAsking] = useState<Action | Power | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);

  // While this PC is open: its numbers every two seconds (the hub asks every node less often).
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await call<Status>(node, "/status");
        if (alive) setFast(r);
      } catch {
        if (alive) setFast(null);
      }
    };
    tick();
    const id = window.setInterval(tick, 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [node]);

  const s = fast ?? (live?.status as Status | null) ?? null;
  const lost = !fast && !!live?.lost;
  const alerts = (live?.alerts ?? []) as Alert[];

  const act = async (action: Action | Power | "gamemode" | "cancel-power", on?: boolean) => {
    setBusy(true);
    setSaid(null);
    try {
      const r = await call<{ status?: Status }>(node, "/act", { action, on });
      if (r.status) setFast(r.status);
      setSaid({ text: action === "gamemode" ? (on ? "Ігровий режим знову вмикатиметься сам у грі." : "Ігровий режим вимкнено.") : action === "cancel-power" ? "Перезавантаження чи вимкнення скасовано." : action in POWER ? POWER[action as Power].done : ACTIONS[action as Action].done });
      void refresh(node);
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  if (!s) return <section className="card"><p className="muted">{lost ? "Комп'ютер не відповідає. DelphEye має бути запущений, а телефон — у тій самій домашній мережі." : "Під'єднуюсь до комп'ютера…"}</p></section>;

  const p = s.protection;
  const busyNow = (s.busy ?? []).filter((b) => b.cpu >= 1);
  const groups = grouped(alerts);
  const shown = allAlerts ? groups : groups.slice(0, 5);
  return (
    <>
      <section className="card">
        <h2>{s.name || "Комп'ютер"}</h2>
        <p className="muted small">
          {lost ? "Зв'язок перервався, показую останнє відоме." : s.on ? `Увімкнений ${clock(s.on)} · ${span(s.uptime)}` : `Працює ${span(s.uptime)}`}
        </p>
        {s.game && (
          <div className="game">
            <span>🎮 {s.game.name}</span>
            <span className="muted small">
              {s.game.minutes} хв{s.gameMode ? " · ігровий режим" : ""}
            </span>
          </div>
        )}
        <div className="grid">
          <div className={`tile ${s.fps === null ? "" : tone(-s.fps, -60, -30)}`}>
            <b>{s.fps ?? "—"}</b>
            <span>FPS</span>
          </div>
          <div className={`tile ${tone(s.cpu, 75, 92)}`}>
            <b>{Math.round(s.cpu)}%</b>
            <span>процесор</span>
          </div>
          <div className={`tile ${tone(s.cpuTemp, 82, 92)}`}>
            <b>{s.cpuTemp ?? "—"}°</b>
            <span>процесор, °C</span>
          </div>
          <div className={`tile ${tone(s.gpu, 90, 99)}`}>
            <b>{s.gpu === null ? "—" : `${s.gpu}%`}</b>
            <span>відеокарта</span>
          </div>
          <div className={`tile ${tone(s.gpuTemp, 82, 90)}`}>
            <b>{s.gpuTemp ?? "—"}°</b>
            <span>відеокарта, °C</span>
          </div>
          <div className={`tile ${tone(s.ram, 85, 95)}`}>
            <b>{Math.round(s.ram)}%</b>
            <span>пам'ять</span>
          </div>
          {s.diskFree !== undefined && s.diskFree !== null && (
            <div className={`tile ${s.diskTotal ? tone(100 - (s.diskFree / s.diskTotal) * 100, 90, 96) : ""}`}>
              <b>{gb(s.diskFree)}</b>
              <span>вільно на диску</span>
            </div>
          )}
          {s.netRx !== undefined && (
            <div className="tile">
              <b className="two">
                ↓ {rate(s.netRx)}
                <br />↑ {rate(s.netTx ?? 0)}
              </b>
              <span>мережа</span>
            </div>
          )}
          {s.battery && (
            <div className={`tile ${s.battery.plugged ? "ok" : tone(100 - s.battery.percent, 70, 85)}`}>
              <b>
                {s.battery.percent}%{s.battery.charging ? " ⚡" : ""}
              </b>
              <span>{s.battery.plugged ? "від мережі" : "від батареї"}</span>
            </div>
          )}
        </div>
        {s.fps === null && s.game && <p className="muted small">FPS видно, коли DelphEye на комп'ютері запущений з правами адміністратора і гра попереду.</p>}
      </section>

      {p && (
        <section className="card">
          <h2>Захист</h2>
          {p.hit ? (
            <p className="state risk">
              Тримає удар: {p.hit.name ?? "підозріла програма"}
              {p.hit.action === "ransom" && !p.hit.paused ? " — не вдалося зупинити, відкрий «Захист» на комп'ютері" : " — зупинено"} · {ago(p.hit.at)}
            </p>
          ) : p.off.length ? (
            <p className="state warn">Вимкнено: {p.off.map((o) => OFF_NAMES[o] ?? o).join(", ")}. Увімкнути можна в «Захисті» на комп'ютері.</p>
          ) : (
            <p className="state ok">Усе працює: автоматичний захист, щит від шифрувальників, нагляд за USB і мережею.</p>
          )}
        </section>
      )}

      {s.busy && (
        <section className="card">
          <h2>Зараз навантажує</h2>
          {busyNow.length ? (
            <ul className="busy">
              {busyNow.map((b) => (
                <li key={b.name}>
                  <span>{b.name.replace(/\.exe$/i, "")}</span>
                  <b>{Math.round(b.cpu)}%</b>
                  <small className="muted">{mb(b.memory)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Нічого помітно не навантажує процесор.</p>
          )}
        </section>
      )}

      <Procs node={node} />

      {s.gameModeAllowed !== undefined && (
        <section className="card">
          <h2>Керування</h2>
          <button className={`switch ${s.gameModeAllowed ? "on" : ""}`} disabled={busy} onClick={() => act("gamemode", !s.gameModeAllowed)}>
            <span>Ігровий режим</span>
            <small>{s.gameModeAllowed ? (s.gameMode ? "увімкнений зараз" : "вмикається сам у грі") : "вимкнено"}</small>
          </button>
          <div className="actions">
            {(Object.keys(ACTIONS) as Action[]).map((a) => (
              <button key={a} disabled={busy} className={asking === a ? "on" : ""} onClick={() => setAsking(asking === a ? null : a)}>
                {ACTIONS[a].label}
              </button>
            ))}
          </div>
          <div className="actions">
            {(Object.keys(POWER) as Power[]).map((a) => (
              <button key={a} disabled={busy} className={asking === a ? "on" : ""} onClick={() => setAsking(asking === a ? null : a)}>
                {POWER[a].label}
              </button>
            ))}
            <button disabled={busy} onClick={() => act("cancel-power")}>
              Скасувати вимкнення
            </button>
          </div>
          {asking && (
            <div className="confirm">
              <p>{(asking in POWER ? POWER[asking as Power] : ACTIONS[asking as Action]).ask}</p>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => act(asking)}>
                  {(asking in POWER ? POWER[asking as Power] : ACTIONS[asking as Action]).yes}
                </button>
                <button onClick={() => setAsking(null)}>Скасувати</button>
              </div>
            </div>
          )}
          {said && <p className={said.bad ? "error" : "muted small"}>{said.text}</p>}
        </section>
      )}

      <section className="card">
        <h2>Тривоги</h2>
        {!groups.length ? (
          <p className="muted">Тихо: жодних тривог.</p>
        ) : (
          <ul className="alerts">
            {shown.map(({ a, times: count }) => (
              <li key={a.id} className={a.level}>
                <b>{a.title}</b>
                <span>{a.body}</span>
                <small className="muted">{count > 1 ? `${times(count)} · востаннє ${ago(a.at)}` : ago(a.at)}</small>
              </li>
            ))}
          </ul>
        )}
        {groups.length > 5 && (
          <button className="ghost" onClick={() => setAllAlerts(!allAlerts)}>
            {allAlerts ? "Згорнути" : `Показати всі (${groups.length})`}
          </button>
        )}
        <p className="muted small">Нові тривоги приходять сповіщенням, поки застосунок відкритий або згорнутий нещодавно — без сервера, лише вдома.</p>
      </section>
    </>
  );
}
