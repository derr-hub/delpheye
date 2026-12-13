import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { startMetrics, useMetrics } from "../lib/metrics";

/**
 * What each desktop widget shows (1.2). The same faces draw the widgets on the desktop and their live
 * previews in the editor, so what you arrange is what you get.
 */
export type Kind = "state" | "resources" | "temp" | "home" | "disks" | "eye" | "game";
export type Size = "s" | "m" | "l";

export interface WidgetItem {
  id: string;
  kind: Kind;
  size: Size;
  x: number;
  y: number;
  monitor?: string | null;
  style: { theme: "glass" | "solid" | "clear"; opacity: number; accent?: string | null };
  opts?: Record<string, unknown> | null;
}
export interface Layout {
  enabled: boolean;
  items: WidgetItem[];
}

export const PX: Record<Size, [number, number]> = { s: [164, 164], m: [344, 164], l: [344, 344] };

const uk = () => (localStorage.getItem("i18nextLng") ?? navigator.language).startsWith("uk");
export const W = (a: string, b: string) => (uk() ? a : b);

export const KINDS: { kind: Kind; name: [string, string]; about: [string, string]; sizes: Size[] }[] = [
  { kind: "state", name: ["Стан", "State"], about: ["Чи все гаразд — одним поглядом", "Is all well — at a glance"], sizes: ["s", "m"] },
  { kind: "resources", name: ["Ресурси", "Resources"], about: ["Процесор, пам'ять, відеокарта наживо", "CPU, memory, GPU live"], sizes: ["s", "m", "l"] },
  { kind: "temp", name: ["Температура", "Temperature"], about: ["Процесор і відеокарта, з графіком", "CPU and GPU, with a chart"], sizes: ["s", "m"] },
  { kind: "game", name: ["Гра", "Game"], about: ["FPS і гра, що зараз попереду", "FPS and the game in front"], sizes: ["s", "m"] },
  { kind: "disks", name: ["Диски", "Drives"], about: ["Скільки вільно на кожному", "How much is free on each"], sizes: ["s", "m", "l"] },
  { kind: "home", name: ["Дім", "Home"], about: ["Хто в мережі, нові й чужі", "Who is online, new ones, strangers"], sizes: ["s", "m", "l"] },
  { kind: "eye", name: ["Око", "The Eye"], about: ["Запитати будь-що з робочого столу", "Ask anything from the desktop"], sizes: ["m", "l"] },
];

// ───────────── live data ─────────────

interface Tick {
  cpuTemp: number | null;
  gpuTemp: number | null;
  gpuLoad: number | null;
  fps: { fps: number; frameMs: number } | null;
  game: { name: string; since: number } | null;
}
let tick: Tick | null = null;
const tickers = new Set<(t: Tick) => void>();
let polling = 0;
const hist: { cpu: number[]; temp: number[]; fps: number[] } = { cpu: [], temp: [], fps: [] };
const push = (a: number[], v: number | null | undefined) => {
  if (typeof v === "number") a.push(v);
  if (a.length > 60) a.shift();
};

/** The fast numbers (temperatures, GPU, FPS), shared by every widget in this window, every two seconds. */
function useTick(): Tick | null {
  const [t, setT] = useState<Tick | null>(tick);
  useEffect(() => {
    tickers.add(setT);
    if (!polling) {
      const run = () =>
        invoke<Tick>("widgets_tick")
          .then((v) => {
            tick = v;
            push(hist.temp, v.cpuTemp);
            push(hist.fps, v.fps?.fps);
            tickers.forEach((f) => f(v));
          })
          .catch(() => {});
      run();
      polling = window.setInterval(run, 2000);
    }
    return () => {
      tickers.delete(setT);
      if (!tickers.size) {
        window.clearInterval(polling);
        polling = 0;
      }
    };
  }, []);
  return t;
}

function useCpu() {
  const now = useMetrics((s) => s.current);
  useEffect(() => startMetrics(), []);
  const last = useRef(0);
  if (now && now !== (last.current as unknown)) {
    push(hist.cpu, now.cpuUsage);
    last.current = now as unknown as number;
  }
  return now;
}

// ───────────── pieces ─────────────

export function accentOf(item: WidgetItem) {
  return item.style.accent || "var(--color-accent, #7aa7ff)";
}

function RingG({ v, label, color, size = 64, unit = "%" }: { v: number | null | undefined; label: string; color: string; size?: number; unit?: string }) {
  const r = size / 2 - 6;
  const c = 2 * Math.PI * r;
  const val = Math.max(0, Math.min(100, v ?? 0));
  return (
    <div style={{ display: "grid", justifyItems: "center", gap: 2 }}>
      <div style={{ position: "relative", width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,.1)" strokeWidth={6} />
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={6} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - val / 100)} style={{ transition: "stroke-dashoffset .8s cubic-bezier(.2,.8,.2,1)" }} />
        </svg>
        <b style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: size / 4.2, fontWeight: 650 }}>{v == null ? "—" : `${Math.round(v)}${unit}`}</b>
      </div>
      <span style={{ fontSize: 11, opacity: 0.6 }}>{label}</span>
    </div>
  );
}

function Line({ values, color, h = 40, max }: { values: number[]; color: string; h?: number; max?: number }) {
  const w = 300;
  if (values.length < 2) return <div style={{ height: h }} />;
  const top = max ?? Math.max(...values) * 1.2;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / Math.max(1, top)) * (h - 4)).toFixed(1)}`);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ width: "100%", height: h, display: "block" }}>
      <path d={`M${pts.join(" L")} L${w},${h} L0,${h} Z`} fill={color} opacity={0.15} />
      <path d={`M${pts.join(" L")}`} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

const Label = ({ children }: { children: ReactNode }) => <div style={{ fontSize: 11.5, opacity: 0.6, letterSpacing: 0.2 }}>{children}</div>;
const Big = ({ children, color, size = 40 }: { children: ReactNode; color?: string; size?: number }) => <div style={{ fontSize: size, fontWeight: 700, letterSpacing: -1, lineHeight: 1, color }}>{children}</div>;

// ───────────── the faces ─────────────

export function Face({ item }: { item: WidgetItem }) {
  switch (item.kind) {
    case "resources":
      return <Resources item={item} />;
    case "temp":
      return <Temp item={item} />;
    case "game":
      return <Game item={item} />;
    case "disks":
      return <Disks item={item} />;
    case "home":
      return <Home item={item} />;
    case "eye":
      return <Eye item={item} />;
    default:
      return <State item={item} />;
  }
}

function State({ item }: { item: WidgetItem }) {
  const now = useCpu();
  const t = useTick();
  const cpu = now?.cpuUsage ?? 0;
  const mem = now ? (now.memUsed / Math.max(1, now.memTotal)) * 100 : 0;
  const hot = (t?.cpuTemp ?? 0) >= 90;
  const busy = cpu >= 85 || mem >= 90;
  const tone = hot ? "#ff7c8a" : busy ? "#f1b45b" : "#6fd6bd";
  const words = hot ? W("Гаряче", "Hot") : busy ? W("Навантажений", "Busy") : W("Усе гаразд", "All is well");
  return (
    <div style={{ display: "grid", gap: 8, height: "100%", alignContent: "space-between" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ width: 10, height: 10, borderRadius: 5, background: tone, boxShadow: `0 0 12px ${tone}` }} />
        <Label>DelphEye</Label>
      </div>
      <Big size={item.size === "s" ? 26 : 32} color={tone}>
        {words}
      </Big>
      <div style={{ display: "flex", gap: 12, fontSize: 12.5, opacity: 0.8 }}>
        <span>CPU {Math.round(cpu)}%</span>
        <span>RAM {Math.round(mem)}%</span>
        {t?.cpuTemp != null && <span>{Math.round(t.cpuTemp)}°</span>}
      </div>
      {item.size !== "s" && <Line values={hist.cpu} color={accentOf(item)} h={36} max={100} />}
    </div>
  );
}

function Resources({ item }: { item: WidgetItem }) {
  const now = useCpu();
  const t = useTick();
  const a = accentOf(item);
  const cpu = now?.cpuUsage;
  const mem = now ? (now.memUsed / Math.max(1, now.memTotal)) * 100 : null;
  if (item.size === "s")
    return (
      <div style={{ display: "grid", placeItems: "center", height: "100%", gap: 6 }}>
        <RingG v={cpu} label={W("процесор", "CPU")} color={a} size={92} />
        <div style={{ width: "80%", height: 6, borderRadius: 3, background: "rgba(255,255,255,.1)" }}>
          <div style={{ width: `${mem ?? 0}%`, height: "100%", borderRadius: 3, background: "#b2a6ff", transition: "width .8s" }} />
        </div>
        <span style={{ fontSize: 11, opacity: 0.6 }}>
          {W("пам'ять", "memory")} {mem == null ? "—" : `${Math.round(mem)}%`}
        </span>
      </div>
    );
  return (
    <div style={{ display: "grid", gap: 10, height: "100%", alignContent: "center" }}>
      <div style={{ display: "flex", justifyContent: "space-around" }}>
        <RingG v={cpu} label={W("процесор", "CPU")} color={a} size={item.size === "l" ? 92 : 78} />
        <RingG v={mem} label={W("пам'ять", "memory")} color="#b2a6ff" size={item.size === "l" ? 92 : 78} />
        <RingG v={t?.gpuLoad} label={W("відео", "GPU")} color="#6fd6bd" size={item.size === "l" ? 92 : 78} />
      </div>
      {item.size === "l" && (
        <>
          <Label>{W("Процесор за хвилину", "CPU over a minute")}</Label>
          <Line values={hist.cpu} color={a} h={90} max={100} />
        </>
      )}
    </div>
  );
}

function Temp({ item }: { item: WidgetItem }) {
  const t = useTick();
  const v = t?.cpuTemp;
  const tone = v == null ? undefined : v >= 90 ? "#ff7c8a" : v >= 80 ? "#f1b45b" : accentOf(item);
  return (
    <div style={{ display: "grid", gap: 6, height: "100%", alignContent: "space-between" }}>
      <Label>{W("Процесор", "CPU")}</Label>
      <Big size={item.size === "s" ? 46 : 52} color={tone}>
        {v == null ? "—" : `${Math.round(v)}°`}
      </Big>
      {t?.gpuTemp != null && (
        <div style={{ fontSize: 12.5, opacity: 0.75 }}>
          {W("відеокарта", "GPU")} {Math.round(t.gpuTemp)}°
        </div>
      )}
      {item.size !== "s" && <Line values={hist.temp} color={tone ?? "#7aa7ff"} h={42} />}
    </div>
  );
}

function Game({ item }: { item: WidgetItem }) {
  const t = useTick();
  const fps = t?.fps?.fps;
  const tone = fps == null ? undefined : fps >= 55 ? "#6fd6bd" : fps >= 30 ? "#f1b45b" : "#ff7c8a";
  if (!t?.game)
    return (
      <div style={{ display: "grid", placeItems: "center", height: "100%", textAlign: "center", opacity: 0.55, fontSize: 13 }}>
        🎮
        <br />
        {W("Гри зараз немає", "No game now")}
      </div>
    );
  return (
    <div style={{ display: "grid", gap: 4, height: "100%", alignContent: "space-between" }}>
      <Label>🎮 {t.game.name}</Label>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <Big size={item.size === "s" ? 52 : 56} color={tone}>
          {fps == null ? "—" : Math.round(fps)}
        </Big>
        <span style={{ opacity: 0.6 }}>FPS</span>
      </div>
      {item.size !== "s" ? <Line values={hist.fps} color={tone ?? "#6fd6bd"} h={40} /> : <div style={{ fontSize: 12, opacity: 0.7 }}>{t.gpuTemp != null ? `${Math.round(t.gpuTemp)}°` : ""}</div>}
    </div>
  );
}

function Disks({ item }: { item: WidgetItem }) {
  const now = useCpu();
  const list = (now?.disks ?? []).slice(0, item.size === "l" ? 6 : item.size === "m" ? 3 : 2);
  return (
    <div style={{ display: "grid", gap: item.size === "s" ? 8 : 10, height: "100%", alignContent: "center" }}>
      {list.map((d) => {
        const used = 1 - d.available / Math.max(1, d.total);
        return (
          <div key={d.mount} style={{ display: "grid", gap: 4 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
              <b>{d.mount.replace(/\\$/, "")}</b>
              <span style={{ opacity: 0.65 }}>
                {(d.available / 1024 ** 3).toFixed(0)} {W("ГБ віл.", "GB free")}
              </span>
            </div>
            <div style={{ height: 7, borderRadius: 4, background: "rgba(255,255,255,.1)" }}>
              <div style={{ width: `${used * 100}%`, height: "100%", borderRadius: 4, background: used > 0.9 ? "#f1b45b" : accentOf(item) }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface HomeDev {
  mac: string;
  name: string;
  maker: string | null;
  ip: string;
  online: boolean;
  thisPc: boolean;
  trust?: string;
}

function Home({ item }: { item: WidgetItem }) {
  const [devs, setDevs] = useState<HomeDev[] | null>(null);
  useEffect(() => {
    const load = () =>
      invoke<{ devices: HomeDev[] }>("home_view")
        .then((v) => setDevs(v.devices))
        .catch(() => {});
    load();
    const t = window.setInterval(load, 30_000);
    return () => window.clearInterval(t);
  }, []);
  const online = (devs ?? []).filter((d) => d.online);
  const strangers = online.filter((d) => d.trust === "stranger");
  const unsorted = (devs ?? []).filter((d) => !d.trust && !d.thisPc);
  const tone = strangers.length ? "#ff7c8a" : unsorted.length ? "#f1b45b" : "#6fd6bd";
  return (
    <div style={{ display: "grid", gap: 6, height: "100%", alignContent: item.size === "l" ? "start" : "space-between" }}>
      <Label>{W("Удома", "At home")}</Label>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <Big size={item.size === "s" ? 44 : 48}>{devs ? online.length : "—"}</Big>
        <span style={{ opacity: 0.6, fontSize: 13 }}>{W("у мережі", "online")}</span>
      </div>
      <div style={{ fontSize: 12.5, color: tone }}>{strangers.length ? W(`чужих: ${strangers.length}`, `strangers: ${strangers.length}`) : unsorted.length ? W(`нерозібраних: ${unsorted.length}`, `unsorted: ${unsorted.length}`) : W("усі свої", "all known")}</div>
      {item.size === "l" && (
        <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
          {online.slice(0, 8).map((d) => (
            <div key={d.mac} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 3, background: d.trust === "stranger" ? "#ff7c8a" : "#6fd6bd" }} />
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.name || d.maker || d.ip}</span>
              <span style={{ opacity: 0.5 }}>{d.thisPc ? W("цей ПК", "this PC") : d.ip}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Eye({ item }: { item: WidgetItem }) {
  const [q, setQ] = useState("");
  const send = (text: string) => text.trim() && invoke("widgets_open", { ask: text.trim() }).then(() => setQ(""));
  const chips = [W("Чому гальмує?", "Why is it slow?"), W("Що було вночі?", "What happened at night?"), W("Чи все безпечно?", "Is all safe?")];
  return (
    <div style={{ display: "grid", gap: 10, height: "100%", alignContent: "center" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ width: 22, height: 22, borderRadius: 11, background: `radial-gradient(circle at 40% 40%, #fff 0 12%, ${accentOf(item)} 14% 55%, #0b1020 57%)`, boxShadow: `0 0 14px ${accentOf(item)}` }} />
        <b style={{ fontSize: 14 }}>{W("Запитай Око", "Ask the Eye")}</b>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(q);
        }}
        style={{ display: "flex", gap: 6 }}
      >
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={W("Що сталося з…", "What happened to…")} style={{ flex: 1, minWidth: 0, padding: "9px 12px", borderRadius: 12, border: "1px solid rgba(255,255,255,.12)", background: "rgba(255,255,255,.06)", color: "inherit", fontSize: 13, outline: "none" }} />
      </form>
      {item.size === "l" && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {chips.map((c) => (
            <button key={c} onClick={() => void send(c)} style={{ padding: "6px 10px", borderRadius: 99, border: 0, background: "rgba(255,255,255,.08)", color: "inherit", fontSize: 12, cursor: "pointer" }}>
              {c}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A widget's card: its surface (glass, solid or clear), its corners, its padding. */
export function Frame({ item, children, style }: { item: WidgetItem; children: ReactNode; style?: CSSProperties }) {
  const o = item.style.opacity;
  const bg = item.style.theme === "solid" ? `rgba(22,24,32,${o})` : item.style.theme === "clear" ? "transparent" : `linear-gradient(160deg, rgba(40,46,62,${o * 0.85}), rgba(14,16,24,${o * 0.8}))`;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        padding: 16,
        borderRadius: 26,
        background: bg,
        border: item.style.theme === "clear" ? "none" : "1px solid rgba(255,255,255,.09)",
        boxShadow: item.style.theme === "clear" ? "none" : "inset 0 1px 0 rgba(255,255,255,.06)",
        color: "#eef2fa",
        textShadow: item.style.theme === "clear" ? "0 1px 8px rgba(0,0,0,.6)" : undefined,
        fontFamily: "inherit",
        overflow: "hidden",
        ...style,
      }}
    >
      {children}
    </div>
  );
}
