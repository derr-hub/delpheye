import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { can, useHub, wakeOf, wakeUp } from "./hub";
import { call, why, type Node } from "./nodes";
import { Panel, type PanelPart } from "./Panel";
import { ServerPanel } from "./ServerPanel";
import { Icon, type IconName } from "./icons";
import { L, lang } from "./lang";
import { Markdown } from "./md";
import { gb, span } from "./words";
import { confirmed, haptic } from "./ui";

/**
 * The "matryoshka" (2.0): a device opens into its room of live tiles, a tile grows into its page, and some pages
 * open further (a drive → its folders → theirs). The way back is the trail at the top, Android's Back, or a pinch.
 * Each step is one shared-element move (the View Transitions API): the tile itself becomes the page.
 */

// ───────────── Live numbers with a short memory (for the sparklines) ─────────────

type Status = Record<string, any>;
const memory = new Map<string, { cpu: number[]; ram: number[]; temp: number[]; fps: number[] }>();
const remember = (id: string, s: Status) => {
  const m = memory.get(id) ?? { cpu: [], ram: [], temp: [], fps: [] };
  const push = (a: number[], v: unknown) => {
    if (typeof v === "number") a.push(v);
    if (a.length > 60) a.shift();
  };
  push(m.cpu, s.cpu);
  push(m.ram, s.ram);
  push(m.temp, s.cpuTemp);
  push(m.fps, s.fps);
  memory.set(id, m);
};
export const history = (id: string) => memory.get(id) ?? { cpu: [], ram: [], temp: [], fps: [] };

/** A device's status every two seconds while it is on screen; the hub's slower copy until then. */
export function useLive(node: Node, every = 2000): Status | null {
  const hubState = useHub();
  const [fast, setFast] = useState<Status | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await call<Status>(node, "/status");
        if (!alive) return;
        remember(node.id, r);
        setFast(r);
      } catch {
        /* the hub's copy stays */
      }
    };
    void tick();
    const id = window.setInterval(tick, every);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [node.id, every]);
  return fast ?? (hubState.live[node.id]?.status as Status | null) ?? null;
}

/** A small line of the last minute, filled underneath. */
export function Spark({ values, max = 100, tone = "accent", h = 44 }: { values: number[]; max?: number; tone?: string; h?: number }) {
  const w = 160;
  if (values.length < 2) return <svg className={`spark ${tone}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" />;
  const top = Math.max(max, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 3 - (v / top) * (h - 6)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg className={`spark ${tone}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path className="fill" d={`${line} L${w},${h} L0,${h} Z`} />
      <path className="line" d={line} />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.6" />
    </svg>
  );
}

/** A ring gauge with its value in the middle. */
export function Ring({ value, label, unit = "%", max = 100, warn = 75, bad = 92 }: { value: number | null | undefined; label: string; unit?: string; max?: number; warn?: number; bad?: number }) {
  const v = value ?? 0;
  const r = 26;
  const c = 2 * Math.PI * r;
  const tone = value == null ? "" : v >= bad ? "bad" : v >= warn ? "warn" : "ok";
  return (
    <div className={`gauge ${tone}`}>
      <svg viewBox="0 0 64 64">
        <circle className="track" cx="32" cy="32" r={r} />
        <circle className="arc" cx="32" cy="32" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, v / max))} />
      </svg>
      <b>{value == null ? "—" : `${Math.round(v)}${unit}`}</b>
      <span>{label}</span>
    </div>
  );
}

/** One step deeper or back, as a shared-element move where the WebView can (Chrome 111+). */
export function move(change: () => void) {
  haptic(6);
  const d = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (d.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) d.startViewTransition(() => flushSync(change));
  else change();
}

// ───────────── The device's room ─────────────

type Section = "state" | "games" | "procs" | "disk" | "remote" | "protect" | "alerts" | "all";

const sections = (): Record<Section, { label: string; icon: IconName }> => ({
  state: { label: L("Стан", "State"), icon: "spark" },
  games: { label: L("Ігри", "Games"), icon: "game" },
  procs: { label: L("Програми", "Programs"), icon: "devices" },
  disk: { label: L("Диски", "Drives"), icon: "nas" },
  remote: { label: L("Пульт", "Remote"), icon: "power" },
  protect: { label: L("Захист", "Protection"), icon: "shield" },
  alerts: { label: L("Події", "Events"), icon: "bell" },
  all: { label: L("Усе списком", "Everything"), icon: "chevron" },
});

const vt = (name: string): CSSProperties => ({ viewTransitionName: name }) as CSSProperties;

export function Nest({ node, path, go, leave }: { node: Node; path: string[]; go: (p: string[]) => void; leave: () => void }) {
  const s = useLive(node);
  const hubState = useHub();
  const live = hubState.live[node.id];
  const admin = can.control(hubState.role);
  const sec = path[0] as Section | undefined;

  // A pinch (two fingers coming together) goes one level up.
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const spread = useRef(0);
  const dist = () => {
    const [a, b] = [...fingers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const up = () => (path.length ? move(() => go(path.slice(0, -1))) : move(leave));

  const crumbs: { label: string; to: () => void }[] = [
    { label: L("Пристрої", "Devices"), to: () => move(leave) },
    { label: node.name, to: () => move(() => go([])) },
  ];
  if (sec) crumbs.push({ label: sections()[sec]?.label ?? sec, to: () => move(() => go([sec])) });

  return (
    <div
      className="nest"
      onPointerDown={(e) => {
        fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (fingers.current.size === 2) spread.current = dist();
      }}
      onPointerMove={(e) => {
        if (!fingers.current.has(e.pointerId)) return;
        fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (fingers.current.size === 2 && spread.current && dist() < spread.current * 0.62) {
          spread.current = 0;
          up();
        }
      }}
      onPointerUp={(e) => fingers.current.delete(e.pointerId)}
      onPointerCancel={(e) => fingers.current.delete(e.pointerId)}
    >
      <nav className="crumbs" aria-label={L("Де ти", "Where you are")}>
        {crumbs.map((c, i) => (
          <span key={i}>
            {i > 0 && <Icon name="chevron" size={12} />}
            <button className={i === crumbs.length - 1 && path.length < 2 ? "here" : ""} onClick={c.to}>
              {c.label}
            </button>
          </span>
        ))}
        {sec === "disk" && path.length > 1 && <DiskCrumbs path={path} go={go} />}
      </nav>

      {!sec ? (
        <>
          <section className="room-hero" style={vt(`dev-${node.id}`)}>
            <div className="room-title">
              <span className={`dot ${live && !live.lost ? "on" : ""}`} />
              <h2>{node.name}</h2>
              <small>{!s ? L("чекаю відповіді…", "waiting for it…") : live?.lost ? L("не на зв'язку", "out of touch") : s.on ? `${L("працює", "on for")} ${span(s.uptime ?? 0)}` : node.kind === "linux" ? L("сервер", "server") : L("ПК", "PC")}</small>
            </div>
            <div className="gauges">
              <Ring value={s?.cpu} label={L("процесор", "CPU")} />
              <Ring value={s?.ram} label={L("пам'ять", "memory")} warn={85} bad={95} />
              <Ring value={s?.cpuTemp} label="°C" unit="°" warn={82} bad={92} />
            </div>
            <Spark values={history(node.id).cpu} />
            {live?.lost && admin && <Wake node={node} big />}
          </section>
          {node.kind === "linux" ? (
            <ServerPanel node={node} />
          ) : (
            <div className="room-tiles">
              {(Object.keys(sections()) as Section[])
                .filter((k) => admin || !["procs", "remote", "disk"].includes(k))
                .map((k, i) => (
                  <button key={k} className={`rtile r-${k}`} style={{ ...vt(`sec-${k}`), animationDelay: `${i * 45}ms` }} onClick={() => move(() => go([k]))} data-testid={`nest-${k}`}>
                    <span className="rt-icon">
                      <Icon name={sections()[k].icon} />
                    </span>
                    <b>{sections()[k].label}</b>
                    <small>{tileLine(k, s)}</small>
                    {k === "state" && <Spark values={history(node.id).cpu} h={30} />}
                    {k === "games" && s?.fps != null && <Spark values={history(node.id).fps} max={144} tone="safe" h={30} />}
                  </button>
                ))}
            </div>
          )}
        </>
      ) : (
        <section className="sec-page">
          <header className="sec-head" style={vt(`sec-${sec}`)}>
            <span className="rt-icon">
              <Icon name={sections()[sec]?.icon ?? "spark"} />
            </span>
            <div>
              <h2>{sections()[sec]?.label}</h2>
              <small>{tileLine(sec, s)}</small>
            </div>
          </header>
          <div className="sec-body">
            {sec === "games" ? (
              <Games node={node} s={s} path={path} go={go} />
            ) : sec === "disk" ? (
              <Disk node={node} path={path} go={go} />
            ) : sec === "remote" ? (
              <>
                <Panel node={node} only="remote" />
                <Clean node={node} />
                {(live?.lost || !live) && <Wake node={node} />}
              </>
            ) : sec === "all" ? (
              <Panel node={node} />
            ) : (
              <Panel node={node} only={(sec === "state" ? "state" : sec) as PanelPart} />
            )}
            {sec === "state" && <Panel node={node} only="busy" />}
          </div>
        </section>
      )}
    </div>
  );
}

/** What a closed tile says: its one live line. */
function tileLine(k: Section, s: Status | null): string {
  if (!s) return "…";
  switch (k) {
    case "state":
      return `${L("процесор", "CPU")} ${Math.round(s.cpu ?? 0)}% · ${L("пам'ять", "mem")} ${Math.round(s.ram ?? 0)}%`;
    case "games":
      return s.game ? `${s.game.name}${s.fps != null ? ` · ${s.fps} FPS` : ""}` : L("зараз не грають", "no game now");
    case "procs":
      return s.busy?.[0] ? L(`найбільше: ${String(s.busy[0].name).replace(/\.exe$/i, "")}`, `busiest: ${String(s.busy[0].name).replace(/\.exe$/i, "")}`) : L("що відкрито", "what is open");
    case "disk":
      return s.diskFree != null ? L(`вільно ${gb(s.diskFree)}`, `${gb(s.diskFree)} free`) : L("що займає місце", "what takes space");
    case "remote":
      return L("сон, блокування, вимкнення", "sleep, lock, shut down");
    case "protect":
      return s.protection?.hit ? L("тримає удар!", "holding off!") : s.protection?.off?.length ? L("щось вимкнено", "something is off") : s.protection?.paused?.length ? L("на паузі", "paused") : L("усе працює", "all working");
    case "alerts":
      return s.lastAlert ? String(s.lastAlert.titleUk ?? s.lastAlert.title ?? "") : L("тихо", "quiet");
    default:
      return L("класичний вигляд", "the classic view");
  }
}

// ───────────── Games ─────────────

interface Session {
  name: string;
  start: number;
  end: number;
  minutes: number;
  fpsAvg: number | null;
  fpsLow: number | null;
  cpuTempMax: number | null;
  gpuTempMax: number | null;
  hotSeconds: number;
  stutters: number;
  drops: { t: number; from: number; to: number; seconds: number; cause: string; who: string | null }[];
  text: string;
}

const causeWords = (c: string) =>
  ({ heat: L("перегрів", "heat"), background: L("інша програма", "another program"), cpu: L("процесор", "the processor"), vram: L("відеопам'ять", "video memory"), ram: L("пам'ять", "memory"), core: L("одне ядро на межі", "one core at its limit"), gpu: L("відеокарта на межі", "the card at its limit") })[c] ?? L("невідомо", "unknown");

function Games({ node, s, path, go }: { node: Node; s: Status | null; path: string[]; go: (p: string[]) => void }) {
  const h = history(node.id);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  useEffect(() => {
    call<{ sessions: Session[] }>(node, "/games", { en: lang() !== "uk" }, 15_000)
      .then((r) => setSessions(r.sessions))
      .catch(() => setSessions([]));
  }, [node.id]);
  const open = path[1] ? sessions?.find((x) => String(x.start) === path[1]) : undefined;
  if (open) return <SessionView x={open} />;
  return (
    <>
      {s?.game ? (
        <div className="card game-live">
          <p className="muted small">🎮 {L("зараз", "now")}</p>
          <h2>{s.game.name}</h2>
          <p className="muted small">
            {s.game.minutes} {L("хв", "min")}
            {s.gameMode ? L(" · ігровий режим", " · game mode") : ""}
          </p>
          <div className="fps-big">
            <b>{s.fps ?? "—"}</b>
            <span>FPS</span>
          </div>
          <Spark values={h.fps} max={Math.max(60, ...h.fps) * 1.3} tone="safe" h={64} />
          <div className="gauges">
            <Ring value={s.cpu} label={L("процесор", "CPU")} />
            <Ring value={s.gpu} label={L("відеокарта", "GPU")} warn={90} bad={99} />
            <Ring value={s.gpuTemp ?? s.cpuTemp} label="°C" unit="°" warn={82} bad={90} />
          </div>
          {s.fps == null && <p className="muted small">{L("FPS видно, коли DelphEye на комп'ютері запущений з правами адміністратора.", "FPS shows when DelphEye runs with administrator rights on the computer.")}</p>}
        </div>
      ) : (
        <div className="card">
          <p className="muted">{L("Зараз ніхто не грає. Щойно гра почнеться — тут буде FPS і температура наживо.", "Nobody is playing now. Once a game starts, FPS and temperatures show here live.")}</p>
        </div>
      )}
      <h3 className="row-title">{L("Останні сесії", "Recent sessions")}</h3>
      {!sessions ? (
        <div className="skeleton-row" />
      ) : !sessions.length ? (
        <p className="muted small">{L("Ще не було жодної записаної гри.", "No game has been recorded yet.")}</p>
      ) : (
        <div className="hrow" data-hscroll>
          {sessions.map((x, i) => (
            <button key={x.start} className="session" style={{ animationDelay: `${i * 50}ms` }} onClick={() => move(() => go(["games", String(x.start)]))}>
              <b>{x.name}</b>
              <small className="muted">
                {new Date(x.start * 1000).toLocaleDateString([], { day: "numeric", month: "short" })} · {x.minutes} {L("хв", "min")}
              </small>
              <span className="s-fps">
                <b>{x.fpsAvg != null ? Math.round(x.fpsAvg) : "—"}</b> FPS
              </span>
              <small className={x.drops.length ? "warn" : "ok"}>{x.drops.length ? L(`просідань: ${x.drops.length}`, `drops: ${x.drops.length}`) : L("рівно", "smooth")}</small>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** One game session, deeper: the numbers, the drops and why, in words. */
function SessionView({ x }: { x: Session }) {
  return (
    <div className="card">
      <h2>{x.name}</h2>
      <p className="muted small">
        {new Date(x.start * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {x.minutes} {L("хв", "min")}
      </p>
      <div className="session-nums">
        <span>
          <b>{x.fpsAvg != null ? Math.round(x.fpsAvg) : "—"}</b>
          <small>{L("FPS у середньому", "average FPS")}</small>
        </span>
        <span>
          <b>{x.fpsLow != null ? Math.round(x.fpsLow) : "—"}</b>
          <small>{L("у найгірші миті", "at its worst")}</small>
        </span>
        <span>
          <b>{x.gpuTempMax ?? x.cpuTempMax ?? "—"}°</b>
          <small>{L("найгарячіше", "hottest")}</small>
        </span>
      </div>
      <Markdown text={x.text} />
      {x.drops.length > 0 && (
        <ul className="drops">
          {x.drops.slice(0, 8).map((d) => (
            <li key={d.t}>
              <b>
                {Math.round(d.from)} → {Math.round(d.to)} FPS
              </b>
              <small>
                {new Date(d.t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {d.seconds} {L("с", "s")} · {causeWords(d.cause)}
                {d.who ? ` (${d.who})` : ""}
              </small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ───────────── Drives, as deep as the folders go ─────────────

interface Item {
  id: number;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  files: number;
}
interface Folder {
  trail: { id: number; name: string }[];
  item: Item;
  children: Item[];
  moreCount: number;
  moreBytes: number;
}
interface DiskAnswer {
  drives: { mount: string; name: string; total: number; available: number; removable: boolean }[];
  busy: boolean;
  folder: Folder | null;
  error: string | null;
}

// path: ["disk"] → drives; ["disk", "C:\\"] → the drive's root; ["disk", "C:\\", "123", "456"] → deeper.
function Disk({ node, path, go }: { node: Node; path: string[]; go: (p: string[]) => void }) {
  const drive = path[1];
  const id = path.length > 2 ? Number(path[path.length - 1].split(":")[0]) : undefined;
  const [a, setA] = useState<DiskAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = async () => {
    try {
      setA(await call<DiskAnswer>(node, "/disk", drive ? { drive, id } : {}, 20_000));
      setErr(null);
    } catch (e) {
      setErr(why(e));
    }
  };
  useEffect(() => {
    setA(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drive, id]);
  // While the PC counts, ask again now and then.
  useEffect(() => {
    if (!a?.busy) return;
    const t = window.setInterval(load, 3000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a?.busy]);

  if (err) return <p className="error">{err}</p>;
  if (!a) return <div className="skeleton-row" />;
  if (!drive)
    return (
      <div className="drives">
        {a.drives.map((d, i) => {
          const used = 1 - d.available / Math.max(1, d.total);
          return (
            <button key={d.mount} className="drive" style={{ animationDelay: `${i * 50}ms` }} onClick={() => move(() => go(["disk", d.mount]))}>
              <span className="rt-icon">
                <Icon name="nas" />
              </span>
              <div>
                <b>
                  {d.mount.replace(/\\$/, "")} {d.name && <small className="muted">{d.name}</small>}
                </b>
                <div className="bar">
                  <i className={used > 0.9 ? "warn" : ""} style={{ width: `${Math.round(used * 100)}%` }} />
                </div>
                <small className="muted">
                  {L("вільно", "free")} {gb(d.available)} {L("з", "of")} {gb(d.total)}
                </small>
              </div>
              <Icon name="chevron" />
            </button>
          );
        })}
      </div>
    );
  if (!a.folder)
    return (
      <div className="card">
        {a.busy ? (
          <p className="muted">{L("Комп'ютер рахує, що займає місце… Це хвилина-дві; сторінка оновиться сама.", "The computer is counting what takes the space… A minute or two; the page updates by itself.")}</p>
        ) : (
          <>
            <p className="muted">{L(`Щоб побачити, що займає місце на ${drive.replace(/\\$/, "")}, комп'ютер має порахувати всі папки. Це хвилина-дві й нічого не змінює.`, `To see what takes the space on ${drive.replace(/\\$/, "")}, the computer counts every folder. A minute or two; it changes nothing.`)}</p>
            <button
              className="primary"
              onClick={async () => {
                await call(node, "/disk/index", { drive }).catch(() => {});
                void load();
              }}
            >
              {L("Порахувати", "Count")}
            </button>
          </>
        )}
      </div>
    );
  const f = a.folder;
  const top = Math.max(1, f.children[0]?.size ?? 1);
  return (
    <div className="folder">
      <p className="muted small">
        {f.item.path} · {gb(f.item.size)}
      </p>
      <ul>
        {f.children.map((c, i) => (
          <li key={c.id} style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}>
            <button disabled={!c.isDir} onClick={() => move(() => go([...path.slice(0, 2), ...f.trail.slice(1).map((t) => `${t.id}:${t.name}`), `${c.id}:${c.name}`]))}>
              <span className="fname">
                {c.isDir ? "📁" : "📄"} {c.name}
              </span>
              <span className="fsize">{gb(c.size)}</span>
              <span className="fbar">
                <i style={{ width: `${(c.size / top) * 100}%` }} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {f.moreCount > 0 && <p className="muted small">{L(`і ще ${f.moreCount} дрібніших (${gb(f.moreBytes)})`, `and ${f.moreCount} smaller ones (${gb(f.moreBytes)})`)}</p>}
    </div>
  );
}

function DiskCrumbs({ path, go }: { path: string[]; go: (p: string[]) => void }): ReactNode {
  const steps = path.slice(1);
  return steps.map((p, i) => (
    <span key={i}>
      <Icon name="chevron" size={12} />
      <button className={i === steps.length - 1 ? "here" : ""} onClick={() => move(() => go(["disk", ...steps.slice(0, i + 1)]))}>
        {i === 0 ? p.replace(/\\$/, "") : p.slice(p.indexOf(":") + 1)}
      </button>
    </span>
  ));
}

// ───────────── The remote: waking it, cleaning it ─────────────

/** "Wake up": the magic packet to the PC's cards (it told them while awake). */
function Wake({ node, big }: { node: Node; big?: boolean }) {
  const [said, setSaid] = useState<string | null>(null);
  const cards = wakeOf(node.id);
  if (node.kind === "linux") return null;
  return (
    <div className={big ? "wake big" : "card wake"}>
      {!big && <h2>{L("Розбудити", "Wake up")}</h2>}
      {!cards.length ? (
        <p className="muted small">{L("Телефон ще не знає мережевої карти цього ПК: відкрий його, поки він працює, — і кнопка запрацює.", "The phone does not know this PC's network card yet: open it while it runs, and the button will work.")}</p>
      ) : (
        <>
          <button
            className="primary"
            onClick={async () => {
              try {
                await wakeUp(node.id);
                haptic(24);
                setSaid(L("Сигнал «прокинься» надіслано. Комп'ютер з'явиться на зв'язку за хвилину, якщо в ньому дозволено пробудження з мережі.", "The wake-up signal is sent. The computer comes back within a minute if waking from the network is allowed in it."));
              } catch (e) {
                setSaid(String(e).includes("android-only") ? L("Працює в застосунку на телефоні.", "Works in the phone app.") : why(e));
              }
            }}
          >
            <Icon name="power" /> {L("Розбудити комп'ютер", "Wake the computer")}
          </button>
          {!big && <p className="muted small">{L("Спрацює, якщо ПК спить або вимкнений, але в BIOS і в налаштуваннях мережевої карти дозволено «Wake on LAN». Через Wi-Fi будять мало які ноутбуки.", "Works if the PC sleeps or is off, with Wake on LAN allowed in the BIOS and the network card's settings. Few laptops wake over Wi-Fi.")}</p>}
        </>
      )}
      {said && <p className="muted small">{said}</p>}
    </div>
  );
}

const catName = (id: string, title?: string) =>
  title ??
  ({
    user_temp: L("Тимчасові файли", "Temporary files"),
    windows_temp: L("Тимчасові файли Windows", "Windows temporary files"),
    inet_cache: L("Кеш веб-компонента", "Web component cache"),
    thumbnails: L("Мініатюри", "Thumbnails"),
    shader_cache: L("Кеш шейдерів", "Shader cache"),
    error_reports: L("Звіти про збої", "Crash reports"),
    memory_dumps: L("Дампи пам'яті", "Memory dumps"),
    windows_update: L("Кеш оновлень Windows", "Windows Update cache"),
    delivery_optimization: L("Оптимізація доставки", "Delivery Optimization"),
    windows_logs: L("Журнали Windows", "Windows logs"),
    recycle_bin: L("Кошик", "Recycle Bin"),
  }[id] ?? id.replace(/_/g, " "));

/** "Clean up": how much a safe clean-up frees, then doing it after the fingerprint. */
function Clean({ node }: { node: Node }) {
  const [plan, setPlan] = useState<{ bytes: number; files: number; parts: { id: string; title?: string; bytes: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const look = async () => {
    setBusy(true);
    setSaid(null);
    try {
      setPlan(await call(node, "/clean", { run: false }, 120_000));
    } catch (e) {
      setSaid(why(e));
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    if (!(await confirmed(L("Очистити комп'ютер?", "Clean up the computer?"), L(`Буде видалено ${gb(plan?.bytes ?? 0)} тимчасових файлів`, `${gb(plan?.bytes ?? 0)} of temporary files go`)))) return;
    setBusy(true);
    try {
      const r = await call<{ freed: number; files: number; skipped: number }>(node, "/clean", { run: true }, 300_000);
      haptic(24);
      setSaid(L(`Звільнено ${gb(r.freed)}. ${r.skipped ? `Пропущено зайнятих файлів: ${r.skipped}.` : ""}`, `Freed ${gb(r.freed)}. ${r.skipped ? `Files in use skipped: ${r.skipped}.` : ""}`));
      setPlan(null);
    } catch (e) {
      setSaid(why(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h2>{L("Очищення", "Clean-up")}</h2>
      <p className="muted small">{L("Лише безпечне: тимчасові файли, кеші, звіти про помилки. Нічого з програм, що зараз працюють.", "Only the safe kind: temporary files, caches, error reports. Nothing of programs running now.")}</p>
      {!plan ? (
        <button disabled={busy} onClick={look}>
          {busy ? L("Рахую…", "Counting…") : L("Скільки можна звільнити?", "How much can go?")}
        </button>
      ) : (
        <>
          <p className="clean-big">
            <b>{gb(plan.bytes)}</b> {L("можна звільнити", "can go")}
          </p>
          <ul className="clean-parts">
            {plan.parts.slice(0, 6).map((p) => (
              <li key={p.id}>
                <span>{catName(p.id, p.title)}</span>
                <small>{gb(p.bytes)}</small>
              </li>
            ))}
          </ul>
          <button className="primary" disabled={busy || !plan.bytes} onClick={run}>
            {busy ? L("Очищую…", "Cleaning…") : L("Очистити (відбиток)", "Clean up (fingerprint)")}
          </button>
        </>
      )}
      {said && <p className="muted small">{said}</p>}
    </div>
  );
}
