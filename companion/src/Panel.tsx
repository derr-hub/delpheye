import { useEffect, useState } from "react";
import { Skeleton } from "./Skeleton";
import { bodyOf, can, refresh, titleOf, useHub } from "./hub";
import { call, why, type Node } from "./nodes";
import { Procs } from "./Procs";
import { ago, clock, gb, grouped, mb, rate, span, times, tone } from "./words";
import { L } from "./lang";
import { Icon, type IconName } from "./icons";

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
  protection?: { off: string[]; paused?: { name: string; until: number }[]; hit: { at: number; action: string; name: string | null; paused?: boolean | null } | null };
  lastAlert: Alert | null;
}

type Action = "lock" | "screen-off" | "sleep";
type Power = "restart" | "shutdown";

const offNames = (): Record<string, string> => ({
  guard: L("автоматичний захист", "automatic protection"),
  ransom: L("щит від шифрувальників", "the ransomware shield"),
  usb: L("нагляд за USB", "USB watch"),
  net: L("нагляд за мережею", "network watch"),
  persist: L("нагляд за закріпленням", "persistence watch"),
  lolbin: L("нагляд за скриптами", "script watch"),
});

const actions = (): Record<Action, { label: string; ask: string; yes: string; done: string }> => ({
  lock: { label: L("Заблокувати", "Lock"), ask: L("Заблокувати комп'ютер? Щоб продовжити на ньому, треба буде ввести пароль або PIN.", "Lock the computer? To go on using it, the password or PIN is needed."), yes: L("Так, заблокувати", "Yes, lock"), done: L("Комп'ютер заблоковано.", "The computer is locked.") },
  "screen-off": { label: L("Вимкнути екран", "Screen off"), ask: L("Вимкнути екран комп'ютера? Усе продовжить працювати; екран увімкнеться від миші чи клавіатури.", "Turn the computer's screen off? Everything keeps running; the mouse or keyboard wakes the screen."), yes: L("Так, вимкнути екран", "Yes, screen off"), done: L("Екран вимкнено.", "The screen is off.") },
  sleep: { label: L("Приспати", "Sleep"), ask: L("Приспати комп'ютер? Незбережене залишиться в пам'яті, але зв'язок із телефоном пропаде, доки його не розбудять.", "Put the computer to sleep? Unsaved work stays in memory, but the phone loses touch until it is woken."), yes: L("Так, приспати", "Yes, sleep"), done: L("Комп'ютер засинає.", "The computer is going to sleep.") },
});

const power = (): Record<Power, { label: string; ask: string; yes: string; done: string }> => ({
  restart: { label: L("Перезавантажити", "Restart"), ask: L("Перезавантажити комп'ютер через хвилину? Windows покаже попередження; незбережене в програмах може пропасти.", "Restart the computer in a minute? Windows shows a warning; unsaved work in programs may be lost."), yes: L("Так, перезавантажити", "Yes, restart"), done: L("Комп'ютер перезавантажиться за хвилину. Можна скасувати.", "The computer restarts in a minute. It can be cancelled.") },
  shutdown: { label: L("Вимкнути", "Shut down"), ask: L("Вимкнути комп'ютер через хвилину? Увімкнути його з телефона не вийде.", "Shut the computer down in a minute? The phone cannot turn it back on."), yes: L("Так, вимкнути", "Yes, shut down"), done: L("Комп'ютер вимкнеться за хвилину. Можна скасувати.", "The computer shuts down in a minute. It can be cancelled.") },
});

/**
 * The PC from the sofa: load, temperatures, FPS and the game in front, the disk, network, battery and
 * protection, refreshed every two seconds; a few actions behind a confirmation; DelphEye's alerts as phone
 * notifications. Only on the home network, only with the pairing.
 */
export type PanelPart = "state" | "protect" | "busy" | "procs" | "remote" | "alerts";

export function Panel({ node, only }: { node: Node; only?: PanelPart }) {
  const show = (k: PanelPart) => !only || only === k;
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
      setSaid({ text: action === "gamemode" ? (on ? L("Ігровий режим знову вмикатиметься сам у грі.", "Game mode will turn on by itself in games again.") : L("Ігровий режим вимкнено.", "Game mode is off.")) : action === "cancel-power" ? L("Перезавантаження чи вимкнення скасовано.", "The restart or shutdown is cancelled.") : action in power() ? power()[action as Power].done : actions()[action as Action].done });
      void refresh(node);
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  const [pausing, setPausing] = useState(false);
  const pause = async (name: string, how: "hour" | "resume") => {
    setBusy(true);
    try {
      await call(node, "/protect/pause", { name, for: how });
      setSaid({ text: how === "hour" ? L("Поставлено на паузу на годину — потім увімкнеться саме.", "Paused for an hour — it comes back by itself.") : L("Знову працює.", "Working again.") });
      void refresh(node);
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    } finally {
      setBusy(false);
    }
  };

  if (!s) return <section className="card">{lost ? <p className="muted">{L("Комп'ютер не відповідає. DelphEye має бути запущений, а телефон — у тій самій домашній мережі.", "The computer does not answer. DelphEye must be running, and the phone on the same home network.")}</p> : <Skeleton rows={5} />}</section>;

  const p = s.protection;
  const busyNow = (s.busy ?? []).filter((b) => b.cpu >= 1);
  const groups = grouped(alerts);
  const shown = allAlerts ? groups : groups.slice(0, 5);
  return (
    <>
      {show("state") && <section className="card">
        <h2>{s.name || L("Комп'ютер", "Computer")}</h2>
        <p className="muted small">
          {lost ? L("Зв'язок перервався, показую останнє відоме.", "Lost touch; showing the last known.") : s.on ? `${L("Увімкнений", "On since")} ${clock(s.on)} · ${span(s.uptime)}` : `${L("Працює", "Running")} ${span(s.uptime)}`}
        </p>
        {s.game && (
          <div className="game">
            <span>🎮 {s.game.name}</span>
            <span className="muted small">
              {s.game.minutes} {L("хв", "min")}{s.gameMode ? L(" · ігровий режим", " · game mode") : ""}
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
            <span>{L("процесор", "CPU")}</span>
          </div>
          <div className={`tile ${tone(s.cpuTemp, 82, 92)}`}>
            <b>{s.cpuTemp ?? "—"}°</b>
            <span>{L("процесор, °C", "CPU, °C")}</span>
          </div>
          <div className={`tile ${tone(s.gpu, 90, 99)}`}>
            <b>{s.gpu == null ? "—" : `${s.gpu}%`}</b>
            <span>{L("відеокарта", "GPU")}</span>
          </div>
          <div className={`tile ${tone(s.gpuTemp, 82, 90)}`}>
            <b>{s.gpuTemp == null ? "—" : `${s.gpuTemp}°`}</b>
            <span>{L("відеокарта, °C", "GPU, °C")}</span>
          </div>
          <div className={`tile ${tone(s.ram, 85, 95)}`}>
            <b>{Math.round(s.ram)}%</b>
            <span>{L("пам'ять", "memory")}</span>
          </div>
          {s.diskFree !== undefined && s.diskFree !== null && (
            <div className={`tile ${s.diskTotal ? tone(100 - (s.diskFree / s.diskTotal) * 100, 90, 96) : ""}`}>
              <b>{gb(s.diskFree)}</b>
              <span>{L("вільно на диску", "free on disk")}</span>
            </div>
          )}
          {s.netRx !== undefined && (
            <div className="tile">
              <b className="two">
                ↓ {rate(s.netRx)}
                <br />↑ {rate(s.netTx ?? 0)}
              </b>
              <span>{L("мережа", "network")}</span>
            </div>
          )}
          {s.battery && (
            <div className={`tile ${s.battery.plugged ? "ok" : tone(100 - s.battery.percent, 70, 85)}`}>
              <b>
                {s.battery.percent}%{s.battery.charging ? " ⚡" : ""}
              </b>
              <span>{s.battery.plugged ? L("від мережі", "plugged in") : L("від батареї", "on battery")}</span>
            </div>
          )}
        </div>
        {s.fps === null && s.game && <p className="muted small">{L("FPS видно, коли DelphEye на комп'ютері запущений з правами адміністратора і гра попереду.", "FPS shows when DelphEye runs with administrator rights on the computer and the game is in front.")}</p>}
      </section>}

      {p && show("protect") && (
        <section className="card">
          <h2>{L("Захист", "Protection")}</h2>
          {p.hit ? (
            <p className="state risk">
              {L("Тримає удар", "Holding off")}: {p.hit.name ?? L("підозріла програма", "a suspicious program")}
              {p.hit.action === "ransom" && !p.hit.paused ? L(" — не вдалося зупинити, відкрий «Захист» на комп'ютері", " — could not stop it, open \u201cProtection\u201d on the computer") : L(" — зупинено", " — stopped")} · {ago(p.hit.at)}
            </p>
          ) : p.off.length ? (
            <p className="state warn">{L("Вимкнено", "Off")}: {p.off.map((o) => offNames()[o] ?? o).join(", ")}. {L("Увімкнути можна в «Захисті» на комп'ютері.", "It can be turned on in \u201cProtection\u201d on the computer.")}</p>
          ) : p.paused?.length ? (
            <p className="state warn">{L("На паузі", "Paused")}: {p.paused.map((o) => `${offNames()[o.name] ?? o.name} (${o.until ? L("до ", "until ") + clock(o.until) : L("до перезапуску", "until restart")})`).join(", ")}.</p>
          ) : (
            <p className="state ok">{L("Усе працює: автоматичний захист, щит від шифрувальників, нагляд за USB, мережею, закріпленням і скриптами.", "All working: automatic protection, the ransomware shield, USB, network, persistence and script watch.")}</p>
          )}
          {/* A pause, not an off: it ends by itself (the admin's; the PC checks it too). */}
          {can.control(hubState.role) && (p.paused?.length || pausing) ? (
            <div className="chips">
              {Object.keys(offNames()).filter((n) => !p.off.includes(n) && (pausing || p.paused?.some((x) => x.name === n))).map((n) => {
                const on = p.paused?.some((x) => x.name === n);
                return (
                  <button key={n} className="chip" disabled={busy} onClick={() => pause(n, on ? "resume" : "hour")}>
                    {on ? L("Відновити: ", "Resume: ") : L("Пауза 1 год: ", "Pause 1 h: ")}{offNames()[n]}
                  </button>
                );
              })}
            </div>
          ) : can.control(hubState.role) ? (
            <button className="chip" onClick={() => setPausing(true)}>
              {L("Поставити захист на паузу…", "Pause protection…")}
            </button>
          ) : null}
        </section>
      )}

      {s.busy && show("busy") && (
        <section className="card">
          <h2>{L("Зараз навантажує", "Loading it now")}</h2>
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
            <p className="muted">{L("Нічого помітно не навантажує процесор.", "Nothing loads the CPU noticeably.")}</p>
          )}
        </section>
      )}

      {can.control(hubState.role) && show("procs") && <Procs node={node} />}

      {/* Controlling the PC (power, game mode) is the admin's (the PC checks it too). */}
      {s.gameModeAllowed !== undefined && can.control(hubState.role) && show("remote") && (
        <section className="card">
          <h2>{L("Керування", "Control")}</h2>
          <button className={`switch ${s.gameModeAllowed ? "on" : ""}`} disabled={busy} onClick={() => act("gamemode", !s.gameModeAllowed)}>
            <span>{L("Ігровий режим", "Game mode")}</span>
            <small>{s.gameModeAllowed ? (s.gameMode ? L("увімкнений зараз", "on now") : L("вмикається сам у грі", "turns on by itself in games")) : L("вимкнено", "off")}</small>
          </button>
          {/* One even grid of tiles: the everyday three, then the two that end the session, set apart. */}
          <div className="tiles">
            {([["lock", "lock"], ["screen-off", "screenOff"], ["sleep", "moon"]] as [Action, IconName][]).map(([a, icon]) => (
              <button key={a} disabled={busy} className={`tile ${asking === a ? "on" : ""}`} onClick={() => setAsking(asking === a ? null : a)}>
                <Icon name={icon} />
                <span>{actions()[a].label}</span>
              </button>
            ))}
          </div>
          <div className="tiles danger">
            {([["restart", "restart"], ["shutdown", "power"]] as [Power, IconName][]).map(([a, icon]) => (
              <button key={a} disabled={busy} className={`tile ${asking === a ? "on" : ""}`} onClick={() => setAsking(asking === a ? null : a)}>
                <Icon name={icon} />
                <span>{power()[a].label}</span>
              </button>
            ))}
          </div>
          <button className="ghost small-link" disabled={busy} onClick={() => act("cancel-power")}>
            {L("Скасувати заплановане вимкнення", "Cancel a planned shutdown")}
          </button>
          {asking && (
            <div className="confirm">
              <p>{(asking in power() ? power()[asking as Power] : actions()[asking as Action]).ask}</p>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => act(asking)}>
                  {(asking in power() ? power()[asking as Power] : actions()[asking as Action]).yes}
                </button>
                <button onClick={() => setAsking(null)}>{L("Скасувати", "Cancel")}</button>
              </div>
            </div>
          )}
          {said && <p className={said.bad ? "error" : "muted small"}>{said.text}</p>}
        </section>
      )}

      {show("alerts") && <section className="card">
        <h2>{L("Тривоги", "Alarms")}</h2>
        {!groups.length ? (
          <p className="muted">{L("Тихо: жодних тривог.", "Quiet: no alarms.")}</p>
        ) : (
          <ul className="alerts">
            {shown.map(({ a, times: count }) => (
              <li key={a.id} className={a.level}>
                <b>{titleOf(a)}</b>
                <span>{bodyOf(a)}</span>
                <small className="muted">{count > 1 ? `${times(count)} · ${L("востаннє", "last")} ${ago(a.at)}` : ago(a.at)}</small>
              </li>
            ))}
          </ul>
        )}
        {groups.length > 5 && (
          <button className="ghost" onClick={() => setAllAlerts(!allAlerts)}>
            {allAlerts ? L("Згорнути", "Fold") : L(`Показати всі (${groups.length})`, `Show all (${groups.length})`)}
          </button>
        )}
        <p className="muted small">{L("Нові тривоги приходять сповіщенням, поки застосунок відкритий або згорнутий нещодавно — без сервера, лише вдома.", "New alarms arrive as notifications while the app is open or recently minimised — no server, only at home.")}</p>
      </section>}
    </>
  );
}
