import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertTriangle, BellRing, Columns2, Cpu, EyeOff, Gamepad2, Gauge, GripHorizontal, LocateFixed, MapPin, Rows2, Headphones as HeadphonesIcon, Info, LoaderCircle, MemoryStick, MonitorPlay, ShieldAlert, Thermometer, Wifi, WifiOff, X, Zap } from "lucide-react";
import type { Headphones, OverlaySettings, PhonesNow, Tick } from "../lib/overlay";
import { OPEN_KEY, PHONES_KEY, TOGGLE_KEY, spotOf, type Spot } from "../lib/overlay";
import { SpotPicker } from "../components/SpotPicker";
import { loadGameMode, useGameMode } from "../lib/gamemode";
import { LiveEye, type EyeData } from "../components/LiveEye";

const SPRING = { type: "spring", stiffness: 380, damping: 30, mass: 0.9 } as const;
// The app's own palette (docs/design-code.md): calm teal for "fine", amber, a soft red, the accent blue.
const GREEN = "#4bc7b0";
const AMBER = "#f1b45b";
const RED = "#e0707a";
const BLUE = "#64b9f5";
const HISTORY = 60;

interface Alert {
  kind: string;
  level: "info" | "warn" | "risk";
  title: string;
  body: string;
  at: number;
}

const push = (a: number[], v: number) => [...a, v].slice(-HISTORY);
const tone = (v: number | null, warn: number, risk: number) => (v === null ? "rgba(255,255,255,0.5)" : v >= risk ? RED : v >= warn ? AMBER : "#fff");
const fpsTone = (fps: number) => (fps >= 55 ? GREEN : fps >= 30 ? AMBER : RED);
const pingTone = (ms: number | null) => (ms === null ? RED : ms >= 120 ? RED : ms >= 60 ? AMBER : GREEN);

/** Four little bars, filled by signal strength. */
function Bars({ rssi }: { rssi: number | null }) {
  const level = rssi === null ? 0 : rssi >= -55 ? 4 : rssi >= -65 ? 3 : rssi >= -75 ? 2 : 1;
  return (
    <span className="flex h-[11px] items-end gap-[2px]">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="w-[3px] rounded-[1px]" style={{ height: 4 + i * 2.4, background: i < level ? "#fff" : "rgba(255,255,255,0.22)" }} />
      ))}
    </span>
  );
}

/** A small line chart for the panel. */
function Line({ data, color, max }: { data: number[]; color: string; max?: number }) {
  const h = 26;
  const top = Math.max(max ?? Math.max(...data, 1), 1);
  const step = 100 / (HISTORY - 1);
  const off = HISTORY - data.length;
  const pts = data.map((v, i) => `${((off + i) * step).toFixed(2)},${(h - 2 - (Math.min(v, top) / top) * (h - 4)).toFixed(2)}`);
  if (pts.length < 2) return <div style={{ height: h }} />;
  const line = `M${pts.join(" L")}`;
  return (
    <svg viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" className="block w-full" style={{ height: h }}>
      <defs>
        <linearGradient id={`g${color.slice(1)}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.35" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L100,${h} L${(off * step).toFixed(2)},${h} Z`} fill={`url(#g${color.slice(1)})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Seg({ icon, children, title }: { icon: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap" title={title}>
      <span className="text-white/45">{icon}</span>
      {children}
    </span>
  );
}

function Tile({ label, value, color, data, max, sub }: { label: string; value: string; color: string; data: number[]; max?: number; sub?: string }) {
  return (
    <div className="rounded-[16px] bg-white/[0.055] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] px-3 pb-1.5 pt-2.5">
      <div className="flex items-baseline justify-between">
        <span className="text-[0.6875rem] text-white/50">{label}</span>
        <span className="tabular-nums text-[0.9375rem] font-semibold" style={{ color: color === BLUE ? "#fff" : color }}>
          {value}
        </span>
      </div>
      {sub && <div className="tabular-nums -mt-0.5 text-right text-[0.625rem] text-white/40">{sub}</div>}
      <Line data={data} color={color} max={max} />
    </div>
  );
}

/** The paired headphones: take them to this computer or let them go. */
function Phones({ now }: { now: PhonesNow | null }) {
  const { t } = useTranslation();
  const [list, setList] = useState<Headphones[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => invoke<Headphones[]>("headphones_list").then((l) => alive && setList(l)).catch(() => {});
    load();
    const id = window.setInterval(load, 3000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [now]);
  if (!list.length) return null;
  return (
    <div className="mt-2 rounded-[14px] bg-white/[0.045] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] px-3 py-1" data-testid="overlay-phones">
      {list.slice(0, 3).map((h) => {
        const mine = now?.id === h.id;
        return (
          <div key={h.id} className="flex items-center gap-2 py-1.5 text-[0.6875rem]">
            <HeadphonesIcon size={13} className="shrink-0" style={{ color: h.ready ? GREEN : "rgba(255,255,255,0.5)" }} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-white/85">{h.name}</div>
              <div className="text-[0.625rem] text-white/40">{t(mine ? `overlay.phones.${now.phase}` : h.ready ? "overlay.phones.here" : h.linked ? "overlay.phones.silent" : "overlay.phones.away")}</div>
            </div>
            <button
              disabled={!!now}
              onClick={() => invoke("headphones_switch", { id: h.id })}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 font-semibold text-white/85 hover:bg-white/20 disabled:opacity-50"
              data-testid={`phones-${h.id}`}
            >
              {mine && <LoaderCircle size={12} className="animate-spin" />}
              {t(h.ready ? "overlay.phones.release" : "overlay.phones.take")}
            </button>
          </div>
        );
      })}
      <div className="pb-1 text-[0.625rem] text-white/30">{t("overlay.phones.key", { key: PHONES_KEY })}</div>
    </div>
  );
}

/** The Eye of the island sees what the island sees: its own readings, not the main window's. */
function islandEye(cpu: number | null, ram: number | null, tick: Tick | null): EyeData {
  const temp = tick?.cpuTemp ?? null;
  const ping = tick?.internetMs ?? null;
  return {
    cpu: (cpu ?? 0) / 100,
    ram: (ram ?? 0) / 100,
    full: 0.4,
    net: ping === null ? 0.1 : Math.min(1, ping / 150),
    temp: temp === null ? 0.3 : Math.max(0, Math.min(1, (temp - 40) / 56)),
    threat: 0,
    parts: {
      cpu: [{ name: "cpu", w: 1 + (cpu ?? 0) / 20, bad: temp !== null && temp >= 92 ? 1 : 0 }, { name: "Windows", w: 1.2 }],
      ram: [{ name: "used", w: 0.5 + (ram ?? 0) / 25, bad: (ram ?? 0) >= 92 ? 1 : 0 }, { name: "free", w: Math.max(0.3, (100 - (ram ?? 0)) / 25) }],
      disk: [{ name: "disk", w: 1.4 }],
      net: [{ name: "ping", w: 1, bad: ping !== null && ping >= 150 ? 0.6 : 0 }, { name: "wifi", w: 0.8 }],
      guard: [{ name: "guard", w: 1.2 }],
    },
    labels: { cpu: "", ram: "", disk: "", net: "", guard: "" },
  };
}

export function Overlay() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<OverlaySettings | null>(null);
  const [cpu, setCpu] = useState<number | null>(null);
  const [ram, setRam] = useState<number | null>(null);
  const [tick, setTick] = useState<Tick | null>(null);
  const [hist, setHist] = useState({ cpu: [] as number[], gpu: [] as number[], ram: [] as number[], ping: [] as number[], frame: [] as number[] });
  const [alert, setAlert] = useState<Alert | null>(null);
  const [open, setOpen] = useState(false);
  const [phones, setPhones] = useState<PhonesNow | null>(null);
  const [placing, setPlacing] = useState(false);
  /** Shown for a moment over DelphEye after its place or look changed. */
  const [preview, setPreview] = useState(false);
  /** Being dragged: only the small island moves, so where it lands is what you see. */
  const [dragging, setDragging] = useState(false);
  // DelphEye's own window is in front: the island steps aside so the app's title bar stays free.
  const [host, setHost] = useState(false);
  const island = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The window is transparent: only the island is drawn.
    for (const el of [document.documentElement, document.body, document.getElementById("root")]) {
      if (el) el.style.background = "transparent";
    }
    invoke<OverlaySettings>("overlay_settings").then(setSettings);
    invoke<PhonesNow | null>("headphones_now").then(setPhones).catch(() => {});
    const offs = [
      listen<OverlaySettings>("overlay:settings", ({ payload }) => setSettings(payload)),
      listen<{ cpuUsage: number; memUsed: number; memTotal: number }>("metrics", ({ payload }) => {
        const c = Math.round(payload.cpuUsage);
        const r = Math.round((payload.memUsed / Math.max(1, payload.memTotal)) * 100);
        setCpu(c);
        setRam(r);
        setHist((h) => ({ ...h, cpu: push(h.cpu, c), ram: push(h.ram, r) }));
      }),
      listen<Tick>("overlay:tick", ({ payload }) => {
        setTick(payload);
        setHist((h) => ({
          ...h,
          gpu: payload.gpuLoad !== null ? push(h.gpu, payload.gpuLoad) : h.gpu,
          ping: push(h.ping, payload.internetMs ?? 0),
          frame: payload.fps ? push(h.frame, payload.fps.frameMs) : h.frame,
        }));
      }),
      // The same alert again while it is on screen does not start it over.
      listen<Omit<Alert, "at">>("overlay:alert", ({ payload }) => setAlert((prev) => (prev && prev.title === payload.title && prev.body === payload.body ? prev : { ...payload, at: Date.now() }))),
      listen<PhonesNow | null>("headphones:state", ({ payload }) => setPhones(payload)),
      listen<boolean>("overlay:interactive", ({ payload }) => setOpen(payload)),
      listen<boolean>("overlay:host", ({ payload }) => setHost(payload)),
      listen("overlay:preview", () => setPreview(true)),
    ];
    return () => offs.forEach((p) => p.then((off) => off()));
  }, []);

  useEffect(() => {
    if (!preview) return;
    const id = window.setTimeout(() => setPreview(false), 3000);
    return () => window.clearTimeout(id);
  }, [preview]);

  // An alert stays for eight seconds.
  useEffect(() => {
    if (!alert) return;
    const id = window.setTimeout(() => setAlert(null), 8000);
    return () => window.clearTimeout(id);
  }, [alert]);

  // The panel closes on Escape or a click beside it; clicks then pass through again.
  useEffect(() => {
    if (!open) return;
    const close = () => invoke("overlay_interactive", { on: false });
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    const down = (e: PointerEvent) => island.current && !island.current.contains(e.target as Node) && close();
    window.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down);
    };
  }, [open]);

  const eye = islandEye(cpu, ram, tick);
  // A small pad on the pill while game mode is on, so it is clear DelphEye has stepped back.
  const game = useGameMode((s) => s.status?.active ?? false);
  useEffect(() => loadGameMode(), []);
  if (!settings) return null;
  const fps = settings.fps ? tick?.fps ?? null : null;
  const temp = [tick?.cpuTemp, tick?.gpuTemp].filter((x): x is number => typeof x === "number");
  const hot = temp.length ? Math.max(...temp) : null;
  const ping = tick?.internetMs ?? null;
  const offline = !!tick && settings.net && ping === null && !tick.online && tick.loss !== null;
  // Online, yet not one ping comes back: this network drops pings, so "loss" would be made up.
  const loss = offline || (ping === null && tick?.loss === 100) ? 0 : (tick?.loss ?? 0);
  const mode = dragging ? "pill" : open ? "panel" : alert ? "alert" : "pill";
  const LevelIcon = alert?.level === "risk" ? ShieldAlert : alert?.level === "warn" ? AlertTriangle : alert?.kind === "test" ? BellRing : alert?.kind === "headphones" ? HeadphonesIcon : Info;
  const levelColor = alert?.level === "risk" ? RED : alert?.level === "warn" ? AMBER : BLUE;
  const vertical = settings.vertical && mode === "pill";
  const justify = settings.side === "left" ? "justify-start pl-1.5" : settings.side === "right" ? "justify-end pr-1.5" : "justify-center";
  const valign = settings.valign === "bottom" ? "items-end pb-1.5" : settings.valign === "middle" ? "items-center" : "items-start pt-1.5";
  const place = (spot: Spot) =>
    invoke<OverlaySettings>("overlay_preset", { spot })
      .then(setSettings)
      .catch(() => {});
  // Dragging moves the whole (transparent) window; when it lets go, the spot is kept and the island
  // turns to the screen edge it was brought to.
  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDragging(true);
    // One frame for the island to become small, then the window follows the mouse.
    window.requestAnimationFrame(() =>
      getCurrentWindow()
        .startDragging()
        .then(() => invoke<OverlaySettings | null>("overlay_moved"))
        .then((s) => {
          if (s) setSettings(s);
          // Put down: it stays small where it landed.
          return invoke("overlay_interactive", { on: false });
        })
        .catch(() => {})
        .finally(() => setDragging(false)),
    );
  };

  return (
    <div className={`flex h-screen w-screen select-none ${justify} ${valign} font-sans text-white transition-opacity duration-300 ${host && !open && !alert && !preview && !dragging ? "opacity-0" : "opacity-100"}`} data-testid="overlay">
      <LayoutGroup>
        <motion.div
          ref={island}
          layout
          transition={SPRING}
          style={{ borderRadius: mode === "pill" ? (vertical ? 22 : 999) : mode === "alert" ? 30 : 32 }}
          className="relative h-fit overflow-hidden bg-[rgb(14_18_24/0.92)] shadow-[0_14px_44px_-8px_rgba(0,0,0,0.75),inset_0_0_0_1px_rgba(255,255,255,0.08),inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl"
          data-testid="overlay-island"
          data-mode={mode}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {mode === "pill" && (
              <motion.div
                key="pill"
                layout="position"
                initial={{ opacity: 0, filter: "blur(6px)" }}
                animate={{ opacity: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, filter: "blur(6px)" }}
                className={`tabular-nums flex items-center text-[0.75rem] font-medium ${vertical ? "flex-col gap-2.5 px-2.5 py-3" : "h-[38px] gap-3.5 px-4"}`}
                data-vertical={vertical || undefined}
              >
                {fps ? (
                  <span className="flex items-baseline gap-1" data-testid="overlay-fps">
                    <span className="mr-0.5 inline-block h-[7px] w-[7px] self-center rounded-full" style={{ background: fpsTone(fps.fps), boxShadow: `0 0 8px ${fpsTone(fps.fps)}` }} />
                    <span className="text-[0.9375rem] font-semibold" style={{ color: fpsTone(fps.fps) }}>
                      {Math.round(fps.fps)}
                    </span>
                    <span className="text-[0.625rem] text-white/45">FPS</span>
                  </span>
                ) : (
                  <LiveEye data={eye} mini className="pointer-events-none -ml-1 h-[22px] w-[22px]" />
                )}
                {game && (
                  <span className="flex items-center" title={t("gamemode.title")} data-testid="pill-gamemode">
                    <Gamepad2 size={13} style={{ color: "#4ade80" }} />
                  </span>
                )}
                {phones && (
                  <Seg icon={<LoaderCircle size={12} className="animate-spin" />} title={phones.name}>
                    <span style={{ color: BLUE }} data-testid="pill-phones">
                      {t(`overlay.phones.${phones.phase}`)}
                    </span>
                  </Seg>
                )}
                {settings.pc && (
                  <>
                    <Seg icon={<Cpu size={12} />} title={t("overlay.cpu")}>
                      <span style={{ color: tone(cpu, 75, 92) }}>{cpu ?? "—"}%</span>
                    </Seg>
                    {tick?.gpuLoad !== null && tick?.gpuLoad !== undefined && (
                      <Seg icon={<MonitorPlay size={12} />} title={t("overlay.gpu")}>
                        <span style={{ color: tone(tick.gpuLoad, 85, 98) }}>{tick.gpuLoad}%</span>
                      </Seg>
                    )}
                    <Seg icon={<MemoryStick size={12} />} title={t("overlay.ram")}>
                      <span style={{ color: tone(ram, 85, 93) }}>{ram ?? "—"}%</span>
                    </Seg>
                    {hot !== null && (
                      <Seg icon={<Thermometer size={12} />} title={t("overlay.temp")}>
                        <span style={{ color: tone(hot, 82, 92) }}>{hot}°</span>
                      </Seg>
                    )}
                  </>
                )}
                {settings.net && tick && (
                  <Seg icon={offline ? <WifiOff size={12} /> : tick.wifi ? <Bars rssi={tick.wifi.rssi} /> : <Zap size={12} />} title={t("overlay.ping")}>
                    <span style={{ color: pingTone(ping) }}>{ping !== null ? `${ping} ${t("overlay.ms")}` : offline ? t("overlay.offline") : "—"}</span>
                    {loss > 0 && <span className="text-[0.625rem]" style={{ color: RED }}>−{loss}%</span>}
                  </Seg>
                )}
              </motion.div>
            )}

            {mode === "alert" && alert && (
              <motion.div
                key={`alert${alert.at}`}
                layout="position"
                initial={{ opacity: 0, filter: "blur(8px)", scale: 0.96 }}
                animate={{ opacity: 1, filter: "blur(0px)", scale: 1 }}
                exit={{ opacity: 0, filter: "blur(8px)" }}
                className="relative flex w-[25rem] items-start gap-3 py-3.5 pl-3.5 pr-4"
                data-testid="overlay-alert"
              >
                <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={{ background: `${levelColor}22`, color: levelColor }}>
                  <motion.span className="absolute inset-0 rounded-full" style={{ boxShadow: `0 0 0 1px ${levelColor}` }} animate={{ scale: [1, 1.45], opacity: [0.8, 0] }} transition={{ duration: 1.2, repeat: 2 }} />
                  <LevelIcon size={19} />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="text-[0.8125rem] font-semibold leading-snug">{alert.title}</div>
                  <div className="mt-0.5 line-clamp-2 text-[0.75rem] leading-snug text-white/60">{alert.body}</div>
                </div>
                <motion.span className="absolute bottom-0 left-6 right-6 h-[2px] origin-left rounded-full" style={{ background: levelColor }} initial={{ scaleX: 1, opacity: 0.6 }} animate={{ scaleX: 0 }} transition={{ duration: 8, ease: "linear" }} />
              </motion.div>
            )}

            {mode === "panel" && (
              <motion.div
                key="panel"
                layout="position"
                initial={{ opacity: 0, filter: "blur(8px)" }}
                animate={{ opacity: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, filter: "blur(8px)" }}
                className="w-[27.5rem] p-3.5"
                data-testid="overlay-panel"
              >
                <div className="mb-3 flex items-center gap-2 px-1">
                  <LiveEye data={eye} mini className="pointer-events-none h-6 w-6" />
                  <span className="text-[0.8125rem] font-semibold">DelphEye</span>
                  {/* Grab here to move the island anywhere on the screen. */}
                  <span onPointerDown={drag} className="ml-1 flex cursor-grab items-center gap-1 rounded-full bg-white/[0.07] px-2.5 py-1 text-[0.6875rem] text-white/75 ring-1 ring-white/10 hover:bg-white/15 hover:text-white active:cursor-grabbing" title={t("overlay.drag")} data-testid="overlay-drag">
                    <GripHorizontal size={13} />
                    {t("overlay.dragShort")}
                  </span>
                  <span className="ml-auto" />
                  <button onClick={() => setPlacing((p) => !p)} className={`rounded-full p-1 hover:bg-white/10 hover:text-white ${placing ? "bg-white/10 text-white" : "text-white/50"}`} title={t("overlay.place.title")} data-testid="overlay-place">
                    <MapPin size={14} />
                  </button>
                  <button onClick={() => invoke("overlay_save", { settings: { ...settings, vertical: !settings.vertical } })} className="rounded-full p-1 text-white/50 hover:bg-white/10 hover:text-white" title={t(settings.vertical ? "overlay.horizontal" : "overlay.vertical")} data-testid="overlay-vertical">
                    {settings.vertical ? <Rows2 size={14} /> : <Columns2 size={14} />}
                  </button>
                  {settings.pos && (
                    <button onClick={() => place("top-center")} className="rounded-full p-1 text-white/50 hover:bg-white/10 hover:text-white" title={t("overlay.resetPlace")} data-testid="overlay-reset-place">
                      <LocateFixed size={14} />
                    </button>
                  )}
                  <button onClick={() => invoke("overlay_interactive", { on: false })} className="ml-1 rounded-full p-1 text-white/50 hover:bg-white/10 hover:text-white" aria-label={t("overlay.close")}>
                    <X size={14} />
                  </button>
                </div>

                {placing && (
                  <div className="mb-3 flex items-center gap-3 rounded-2xl bg-white/[0.04] p-2.5" data-testid="overlay-place-row">
                    <div className="w-32 shrink-0">
                      <SpotPicker dark current={spotOf(settings)} onPick={place} />
                    </div>
                    <p className="text-[0.6875rem] leading-relaxed text-white/55">{t("overlay.place.hint")}</p>
                  </div>
                )}

                {settings.fps && (
                  <div className="mb-2 rounded-[16px] bg-white/[0.055] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] px-3 pb-1.5 pt-2.5" data-testid="overlay-fps-tile">
                    {fps ? (
                      <>
                        <div className="flex items-baseline gap-2">
                          <span className="tabular-nums text-[1.625rem] font-semibold leading-none" style={{ color: fpsTone(fps.fps) }}>
                            {Math.round(fps.fps)}
                          </span>
                          <span className="text-[0.6875rem] text-white/50">FPS · {fps.app}</span>
                          <span className="tabular-nums ml-auto text-[0.6875rem] text-white/50">{t("overlay.frame", { avg: fps.frameMs, worst: fps.worstMs })}</span>
                        </div>
                        <Line data={hist.frame} color={fpsTone(fps.fps)} />
                      </>
                    ) : tick?.fpsStatus === "off" ? (
                      <div className="flex items-center gap-3 py-1">
                        <Gauge size={18} className="shrink-0 text-white/50" />
                        <div className="min-w-0 flex-1 text-[0.6875rem] leading-snug text-white/60">{t("overlay.fpsAdmin")}</div>
                        <button onClick={() => invoke("relaunch_elevated")} className="shrink-0 rounded-full bg-white px-3 py-1.5 text-[0.6875rem] font-semibold text-black hover:bg-white/85">
                          {t("overlay.asAdmin")}
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3 py-1.5 text-[0.6875rem] text-white/55">
                        <Gauge size={18} className="shrink-0 text-white/50" />
                        {tick?.fpsStatus === "failed" ? t("overlay.fpsFailed") : t("overlay.fpsWaiting")}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <Tile label={t("overlay.cpu")} value={`${cpu ?? "—"}%`} sub={tick?.cpuTemp ? `${tick.cpuTemp} °C` : undefined} color={cpu !== null && cpu >= 92 ? RED : BLUE} data={hist.cpu} max={100} />
                  <Tile
                    label={t("overlay.gpu")}
                    value={tick?.gpuLoad !== null && tick?.gpuLoad !== undefined ? `${tick.gpuLoad}%` : "—"}
                    sub={tick?.gpuTemp ? `${tick.gpuTemp} °C` : undefined}
                    color="#a78bfa"
                    data={hist.gpu}
                    max={100}
                  />
                  <Tile label={t("overlay.ram")} value={`${ram ?? "—"}%`} color={ram !== null && ram >= 93 ? RED : "#38bdf8"} data={hist.ram} max={100} />
                  <Tile
                    label={t("overlay.ping")}
                    value={ping !== null ? `${ping} ${t("overlay.ms")}` : "—"}
                    sub={loss ? t("overlay.loss", { pct: loss }) : tick?.routerMs !== null && tick?.routerMs !== undefined ? t("overlay.router", { ms: tick.routerMs }) : undefined}
                    color={pingTone(ping)}
                    data={hist.ping}
                  />
                </div>

                {tick?.wifi && (
                  <div className="mt-2 flex items-center gap-2 rounded-[14px] bg-white/[0.045] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] px-3 py-2 text-[0.6875rem] text-white/60">
                    <Wifi size={13} />
                    <span className="truncate text-white/85">{tick.wifi.ssid}</span>
                    <Bars rssi={tick.wifi.rssi} />
                    <span className="tabular-nums ml-auto">{tick.wifi.rssi} dBm</span>
                  </div>
                )}

                <Phones now={phones} />

                <button onClick={() => invoke("overlay_open_main", { page: "eye" })} className="mt-2 flex w-full items-center gap-2.5 rounded-[14px] bg-white/[0.045] px-3 py-2 text-left text-[0.75rem] text-white/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] hover:bg-white/[0.08] hover:text-white/85" data-testid="overlay-eye">
                  <LiveEye data={eye} mini className="pointer-events-none h-5 w-5" />
                  {t("overlay.askEyeLong")}
                </button>

                <div className="mt-2 px-1 text-[0.625rem] text-white/35">{t("overlay.keys", { open: OPEN_KEY, toggle: TOGGLE_KEY })}</div>

                <div className="mt-3 flex gap-2">
                  <button onClick={() => invoke("overlay_open_main", { page: null })} className="flex-1 rounded-full bg-white py-2 text-[0.75rem] font-semibold text-black hover:bg-white/85" data-testid="overlay-open-main">
                    {t("overlay.openApp")}
                  </button>
                  <button
                    onClick={() => invoke("overlay_save", { settings: { ...settings, enabled: false } })}
                    className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-[0.75rem] text-white/80 hover:bg-white/15"
                  >
                    <EyeOff size={13} />
                    {t("overlay.hide")}
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </LayoutGroup>
    </div>
  );
}
