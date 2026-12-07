import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Activity, ChevronDown, Cpu, Eye, FolderLock, Globe, KeyRound, Play, Rocket, ShieldAlert, ShieldCheck, ShieldOff, ShieldQuestion, ShieldX, Sparkles, Usb, Wifi, type LucideIcon } from "lucide-react";
import type { ScanReport, Section } from "../../lib/security";
import { LIVE_ORDER, line, strengthen, worst, type Defender, type GuardAction, type Hit, type Live, type LiveData, type Mark, type StageId, type StageView } from "../../lib/defense";
import { Switch } from "../../components/ui";

/**
 * The line of defense as a live map of the system: the way an attack would have to go — from the internet (and,
 * on the side, a USB device) through the network, sign-in, program start and Windows' core to your files. Each
 * stage shows one state right now — working, standing, noticed something, holding a hit, breached, not working
 * or not checked — with its icon, word and colour. What could be made stronger is advice, kept apart and folded.
 */

const STAGE_ICON: Record<StageId, LucideIcon> = { network: Wifi, signin: KeyRound, execution: Rocket, core: Cpu, data: FolderLock };

export const LOOK: Record<Live, { icon: LucideIcon; color: string }> = {
  works: { icon: Activity, color: "var(--color-safe)" },
  standing: { icon: ShieldCheck, color: "var(--color-safe)" },
  noticed: { icon: Eye, color: "var(--color-accent)" },
  holding: { icon: ShieldAlert, color: "var(--color-warn)" },
  breached: { icon: ShieldX, color: "var(--color-risk)" },
  down: { icon: ShieldOff, color: "var(--color-risk)" },
  unchecked: { icon: ShieldQuestion, color: "var(--color-muted)" },
};
const MARK_COLOR: Record<Mark, string> = { ok: "var(--color-safe)", weak: "var(--color-accent)", bad: "var(--color-risk)", unknown: "var(--color-muted)" };
const MARK_RANK: Record<Mark, number> = { bad: 0, weak: 1, unknown: 2, ok: 3 };
const still = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Held {
  pid: number;
  name: string;
}

export function DefenseMap({ report, onOpen }: { report: ScanReport; onOpen: (s: Section) => void }) {
  const { t, i18n } = useTranslation();
  const [live, setLive] = useState<LiveData | null>(null);
  const [actions, setActions] = useState<GuardAction[]>([]);
  const [practice, setPractice] = useState<GuardAction[]>([]);
  const [held, setHeld] = useState<Held[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [open, setOpen] = useState<StageId | null>(null);
  const [more, setMore] = useState(false);
  /** A shot running along the line to the stage it reached. */
  const [shot, setShot] = useState<{ key: number; stage: StageId; usb: boolean; color: string } | null>(null);
  const known = useRef<Set<number> | null>(null);
  const practiceId = useRef(-1);

  const fly = (h: Hit) => {
    if (still()) return;
    setShot({ key: Date.now(), stage: h.stage, usb: !!h.usb, color: h.kind === "notice" ? "var(--color-accent)" : "var(--color-risk)" });
    window.setTimeout(() => setShot(null), 2600);
  };

  const loadSettings = () =>
    invoke<{ key: string; value: string }[]>("settings_all")
      .then((list) => setSettings(Object.fromEntries(list.map((s) => [s.key, s.value]))))
      .catch(() => {});

  useEffect(() => {
    const load = () => {
      setNow(Date.now() / 1000);
      invoke<{ recent: GuardAction[]; held: Held[] }>("security_guard")
        .then((v) => {
          const ids = v.recent.map((a) => a.id);
          if (known.current === null) known.current = new Set(ids);
          else {
            const added = v.recent.filter((a) => !known.current!.has(a.id));
            added.forEach((a) => known.current!.add(a.id));
            const first = added[0] && line(null, null, [added[0]], {}, Date.now() / 1000).flatMap((s) => s.hits)[0];
            if (first) fly(first);
          }
          setActions(v.recent);
          setHeld(v.held ?? []);
        })
        .catch(() => {});
      invoke<LiveData>("security_live")
        .then(setLive)
        .catch(() => {});
    };
    load();
    loadSettings();
    // Live: every three seconds while the map is open.
    const id = window.setInterval(load, 3000);
    return () => window.clearInterval(id);
  }, []);

  const view = useMemo(() => line(report, live, [...practice, ...actions], settings, now), [report, live, practice, actions, settings, now]);
  const top = worst(view);
  const opened = view.find((s) => s.id === (open ?? top?.id ?? "execution")) ?? view[0];
  const advice = strengthen(view);
  const stageName = (id: StageId) => t(`security.map.stage.${id}.name`);
  const time = (s: number) => new Date(s * 1000).toLocaleTimeString(i18n.language.startsWith("en") ? "en-GB" : "uk-UA", { hour: "2-digit", minute: "2-digit" });
  const today = actions.filter((a) => a.at >= now - 86_400).map((a) => line(null, null, [a], {}, now).flatMap((s) => s.hits)[0]).filter((h) => h && h.kind === "hit").length;

  /** A practice shot: shows how a held attack looks; nothing happens to the system. */
  const demo = () => {
    const network = Math.random() < 0.5;
    const a: GuardAction = { id: practiceId.current--, at: Date.now() / 1000, undone: false, details: { action: network ? "proxy" : "pause", name: t("security.map.demoWhat") } };
    setPractice((p) => [a, ...p]);
    setNow(Date.now() / 1000);
    fly({ id: a.id, at: a.at, stage: network ? "network" : "execution", kind: "hit", action: a.details.action, name: "", undone: false });
    window.setTimeout(() => setPractice((p) => p.filter((x) => x.id !== a.id)), 12000);
  };

  const setShield = (key: string, on: boolean) => invoke("settings_set", { key, value: on ? "1" : "0" }).then(loadSettings).catch(() => {});

  const eventText = (h: Hit) => {
    const d = h.details ?? { action: h.action };
    if (h.action === "ransom") return t(d.paused ? "security.line.event.ransom" : "security.line.event.ransomLoose");
    if (h.action === "usb") return t(d.level === "warn" ? "security.line.event.usbWarn" : "security.line.event.usb");
    if (h.action === "net") return t(d.why === "place" ? "security.line.event.netPlace" : d.why === "port" ? "security.line.event.netPort" : "security.line.event.net");
    return t(`security.line.event.${h.action}`);
  };
  const defenderName = (d: Defender) => t(`security.line.defender.${d.id}`);
  const toGuard = () => document.querySelector("[data-testid=guard-card]")?.scrollIntoView({ behavior: "smooth", block: "start" });

  // Centres along the line: the sources, then the five stages, in equal columns.
  const cols = view.length + 1;
  const centre = (i: number) => `${((i + 0.5) / cols) * 100}%`;
  const index = (id: StageId) => view.findIndex((s) => s.id === id);
  const usbHit = view.find((s) => s.id === "execution")?.hits.find((h) => h.usb && !h.undone && now - h.at < 600);
  const usbOff = view.find((s) => s.id === "execution")?.defenders.find((d) => d.id === "usb")?.on === false;

  /** The track into stage i (0-based among the stages). */
  const segment = (i: number): { className: string; style: CSSProperties } => {
    const target = view[i];
    const c = LOOK[target.live].color;
    if (view.slice(0, i).some((s) => s.live === "breached")) return { className: "", style: { background: "var(--color-risk)" } };
    if (target.live === "holding" || target.live === "breached") return { className: "line-incoming", style: { ["--c" as string]: c } };
    if (target.live === "down" || target.live === "unchecked") return { className: "line-dashed", style: { ["--c" as string]: c } };
    return { className: "", style: { background: `color-mix(in srgb, ${c} 45%, var(--color-line))` } };
  };

  return (
    <div className="rounded-card border border-line bg-surface" data-testid="defense-map">
      {nowBar()}

      {/* The line itself. */}
      <div className="overflow-x-auto">
        <div className="relative min-w-[46rem] px-3 pt-5">
          {view.map((s, i) => {
            const seg = segment(i);
            return <div key={s.id} className={`absolute top-[2.75rem] h-[3px] -translate-y-1/2 rounded-full ${seg.className}`} style={{ left: centre(i), width: `${100 / cols}%`, ...seg.style }} aria-hidden data-segment={s.id} />;
          })}
          {shot && !shot.usb && (
            <span
              key={shot.key}
              className="siege-dot absolute top-[2.75rem] z-20 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ background: shot.color, ["--from" as string]: centre(0), ["--to" as string]: centre(index(shot.stage) + 1) }}
              aria-hidden
            />
          )}
          <div className="relative z-10 grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            <div className="flex flex-col items-center gap-1 px-1 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-line bg-raised text-muted">
                <Globe size={20} />
              </span>
              <span className="text-[0.75rem] font-medium">{t("security.map.internet")}</span>
              <span className="text-[0.6875rem] leading-snug text-muted">{t("security.map.internetSub")}</span>
            </div>
            {view.map((s) => (
              stageNode(s, opened.id === s.id, shot?.stage === s.id)
            ))}
          </div>

          {/* The side door: a USB device comes in straight at program start. */}
          <div className="relative h-11" aria-hidden={false}>
            <div
              className={`absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full ${usbHit ? "line-incoming" : usbOff ? "line-dashed" : ""}`}
              style={{ left: centre(0), width: `${(index("execution") + 1) * (100 / cols)}%`, ...(usbHit ? { ["--c" as string]: "var(--color-accent)" } : usbOff ? { ["--c" as string]: "var(--color-muted)" } : { background: "var(--color-line-strong)" }) }}
              aria-hidden
            />
            <div className="absolute top-0 h-1/2 w-[3px] -translate-x-1/2 rounded-full" style={{ left: centre(index("execution") + 1), background: usbHit ? "var(--color-accent)" : "var(--color-line-strong)" }} aria-hidden />
            <span className="absolute -top-1 h-0 w-0 -translate-x-1/2 border-x-[5px] border-b-[6px] border-x-transparent" style={{ left: centre(index("execution") + 1), borderBottomColor: usbHit ? "var(--color-accent)" : "var(--color-line-strong)" }} aria-hidden />
            {shot?.usb && (
              <span
                key={shot.key}
                className="siege-dot absolute top-1/2 z-20 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{ background: shot.color, ["--from" as string]: centre(0), ["--to" as string]: centre(index("execution") + 1) }}
                aria-hidden
              />
            )}
            <div className="absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full border border-line bg-raised px-2 py-1 text-[0.6875rem]" style={{ left: centre(0) }} title={t("security.line.source.usbSub")}>
              <Usb size={13} className="text-muted" />
              <span className="font-medium">{t("security.line.source.usb")}</span>
            </div>
          </div>
        </div>
      </div>

      {stageDetail(opened)}

      {/* Advice, not alarm: folded until asked. */}
      {advice.length > 0 && (
        <div className="border-t border-line/60" data-testid="defense-strengthen">
          <button onClick={() => setMore((m) => !m)} aria-expanded={more} className="flex w-full items-center gap-2.5 px-5 py-3 text-left hover:bg-raised/30">
            <Sparkles size={15} className="shrink-0 text-accent" />
            <span className="text-[0.8125rem] font-semibold">{t("security.line.strengthen")}</span>
            <span className="num rounded-full bg-raised px-2 py-0.5 text-[0.6875rem] text-muted">{advice.length}</span>
            <span className="hidden min-w-0 flex-1 truncate text-[0.6875rem] text-muted sm:block">{t("security.line.strengthenHint")}</span>
            <ChevronDown size={15} className={`ml-auto shrink-0 text-muted transition-transform ${more ? "rotate-180" : ""}`} />
          </button>
          {more && (
            <ul className="grid gap-1.5 px-5 pb-4 sm:grid-cols-2">
              {advice.map((b) => (
                <li key={b.id} className="flex items-center gap-2.5 rounded-lg border border-line bg-raised/40 px-3 py-2 text-[0.75rem]">
                  <span className="min-w-0 flex-1">
                    {t(`security.map.barrier.${b.id}`)}
                    <span className="block text-[0.6875rem] text-muted">{stageName(b.stage)}</span>
                  </span>
                  <button onClick={() => onOpen(b.section)} className="shrink-0 rounded-md px-2 py-1 text-[0.6875rem] text-accent hover:bg-accent/10">
                    {t("security.line.how2")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Every state, so the colours never have to be guessed. */}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-t border-line/60 px-5 py-2.5 text-[0.6875rem] text-muted" data-testid="defense-legend">
        {LIVE_ORDER.map((s) => {
          const L = LOOK[s];
          const I = L.icon;
          return (
            <span key={s} className="flex items-center gap-1" title={t(`security.line.stateWhy.${s}`)}>
              <I size={12} style={{ color: L.color }} />
              {t(`security.line.state.${s}`)}
            </span>
          );
        })}
        <button onClick={demo} className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 text-accent hover:bg-accent/10" title={t("security.map.demoHint")} data-testid="siege-demo">
          <Play size={11} />
          {t("security.map.demo")}
        </button>
      </div>
    </div>
  );

  /** One sentence about the line now, with the one thing to do when there is one. */
  function nowBar() {
    const s = top;
    const tone = s ? LOOK[s.live].color : "var(--color-safe)";
    const I = s ? LOOK[s.live].icon : Activity;
    let title: string;
    let lines: string[] = [];
    let act: { label: string; run: () => void } | null = null;
    if (!s) {
      title = t("security.line.now.calm");
      lines = [today ? t("security.map.now.today", { count: today }) : t("security.map.now.quietDay")];
    } else if (s.live === "breached") {
      title = t("security.line.now.breached", { stage: stageName(s.id) });
      if (s.cause) {
        lines = [t("security.line.now.ransom", { name: s.cause.name || "?", files: s.cause.details?.files ?? "?" }), t("security.line.now.ransomDo")];
        act = { label: t("security.line.now.look"), run: toGuard };
      } else {
        const bad = s.barriers.filter((b) => b.mark === "bad");
        lines = [t("security.line.now.planted", { what: bad.map((b) => t(`security.map.barrier.${b.id}`)).join(", ") })];
        if (bad[0]) act = { label: t("security.line.now.fix"), run: () => onOpen(bad[0].section) };
      }
    } else if (s.live === "holding" && s.cause) {
      const h = s.cause;
      title = t("security.map.now.attack", { stage: stageName(s.id), time: time(h.at) });
      lines = [`${t("security.map.now.seen", { what: h.name || eventText(h) })} → ${eventText(h)} → ${t(held.length && (h.action === "pause" || h.action === "ransom") ? "security.map.now.choiceHeld" : "security.map.now.choiceUndo")}`];
      act = { label: t("security.map.now.open"), run: toGuard };
    } else if (s.live === "down") {
      title = t("security.line.now.down", { stage: stageName(s.id), what: s.downs.map(defenderName).join(", ") });
      lines = [t(`security.line.defenderWhy.${s.downs[0].id}`)];
      const d = s.downs[0];
      act = d.setting && settings[d.setting] === "0" ? { label: t("security.line.now.turnOn"), run: () => setShield(d.setting!, true) } : d.section ? { label: t("security.line.now.fix"), run: () => onOpen(d.section!) } : { label: t("security.line.now.look"), run: toGuard };
    } else {
      const h = s.cause!;
      title = t("security.line.now.noticed", { stage: stageName(s.id), what: eventText(h) });
      lines = [h.name ? `${h.name} · ${time(h.at)}` : time(h.at)];
      act = { label: t("security.line.now.look"), run: () => setOpen(s.id) };
    }
    const loud = s && (s.live === "breached" || s.live === "holding");
    return (
      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line/60 px-5 py-3"
        style={s ? { background: `color-mix(in srgb, ${tone} ${loud ? 10 : 6}%, var(--color-surface))`, borderBottomColor: `color-mix(in srgb, ${tone} 35%, var(--color-line))` } : undefined}
        data-testid="defense-now"
        data-state={s?.live ?? "calm"}
        role="status"
      >
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${loud ? "line-ripple" : !s ? "line-beat" : ""}`} style={{ color: tone, background: `color-mix(in srgb, ${tone} 16%, transparent)`, ["--c" as string]: tone }}>
          <I size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[0.8125rem] font-semibold">{title}</div>
          {lines.map((l, i) => (
            <div key={i} className="mt-0.5 text-[0.75rem] leading-snug text-muted">
              {l}
            </div>
          ))}
        </div>
        {act && (
          <button onClick={act.run} className="rounded-md border border-line px-2.5 py-1 text-[0.75rem] hover:bg-raised">
            {act.label}
          </button>
        )}
        {live && (
          <span className="text-[0.6875rem] text-muted" title={t(`security.map.now.startsWhy.${live.starts === "listening" ? "on" : "off"}`)}>
            {t(live.starts === "listening" ? "security.map.now.instant" : "security.map.now.polling")}
          </span>
        )}
      </div>
    );
  }

  function stageNode(s: StageView, active: boolean, struck: boolean) {
    const L = LOOK[s.live];
    const Badge = L.icon;
    const I = STAGE_ICON[s.id];
    const filled = s.live === "breached";
    const dashed = s.live === "down" || s.live === "unchecked";
    const pulse = s.live === "works" ? "line-beat" : s.live === "holding" ? "line-ripple" : struck ? "siege-shield" : "";
    return (
      <button
        key={s.id}
        onClick={() => setOpen(s.id)}
        aria-pressed={active}
        className={`group flex flex-col items-center gap-1 rounded-xl px-1.5 pb-2 text-center transition-colors ${active ? "bg-raised/70" : "hover:bg-raised/40"}`}
        data-stage={s.id}
        data-live={s.live}
        title={t(`security.line.stateWhy.${s.live}`)}
      >
        <span
          className={`relative flex h-12 w-12 items-center justify-center rounded-full border-2 ${dashed ? "border-dashed" : ""} ${pulse}`}
          style={{ borderColor: L.color, color: filled ? "var(--color-surface)" : L.color, background: filled ? L.color : s.live === "standing" ? "var(--color-surface)" : `color-mix(in srgb, ${L.color} 10%, var(--color-surface))`, ["--c" as string]: L.color }}
        >
          <I size={20} />
          <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-surface" style={{ color: L.color }}>
            <Badge size={11} />
          </span>
        </span>
        <span className="mt-0.5 text-[0.8125rem] font-semibold leading-tight">{t(`security.map.stage.${s.id}.name`)}</span>
        <span className="text-[0.6875rem] font-medium" style={{ color: L.color }}>
          {t(`security.line.state.${s.live}`)}
        </span>
        {s.strength.total > 0 && (
          <span className="flex gap-[3px]" title={t("security.line.strength", s.strength)} aria-label={t("security.line.strength", s.strength)}>
            {Array.from({ length: s.strength.total }, (_, i) => (
              <span key={i} className="h-1.5 w-1.5 rounded-full" style={i < s.strength.ok ? { background: "color-mix(in srgb, var(--color-fg) 55%, transparent)" } : { boxShadow: "inset 0 0 0 1px var(--color-line-strong)" }} />
            ))}
          </span>
        )}
      </button>
    );
  }

  function stageDetail(s: StageView) {
    const L = LOOK[s.live];
    const SI = L.icon;
    return (
      <div className="grid gap-5 border-t border-line/60 p-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]" data-testid="stage-detail" data-stage={s.id}>
        <section>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[0.875rem] font-semibold">{stageName(s.id)}</h3>
            <span className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium" style={{ color: L.color, background: `color-mix(in srgb, ${L.color} 12%, transparent)` }}>
              <SI size={11} />
              {t(`security.line.state.${s.live}`)}
            </span>
          </div>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t(`security.line.stateWhy.${s.live}`)}</p>

          <h4 className="mt-4 text-[0.75rem] font-semibold">{t("security.line.defendersTitle")}</h4>
          {s.defenders.length ? (
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {s.defenders.map((d) => {
                const state = d.on === null ? "unknown" : d.on ? "on" : d.needsAdmin ? "needsAdmin" : "off";
                const c = d.on ? "var(--color-safe)" : d.on === null || d.needsAdmin || !d.key ? "var(--color-muted)" : "var(--color-risk)";
                return (
                  <li key={d.id} className="flex items-start gap-2.5 rounded-lg border border-line bg-raised/40 px-3 py-2.5" title={t(`security.line.defenderWhy.${d.id}`)} data-defender={d.id} data-on={String(d.on)}>
                    <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${d.on ? "line-beat" : ""}`} style={{ background: c, ["--c" as string]: c }} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[0.75rem] font-medium leading-snug">{defenderName(d)}</span>
                      <span className="block text-[0.6875rem]" style={{ color: c }}>
                        {t(`security.line.${state}`)}
                        {d.on && d.how ? <span className="text-muted"> · {t(`security.line.how.${d.how}`, d.howVars ?? {})}</span> : null}
                      </span>
                    </span>
                    {d.setting && (
                      <Switch on={settings[d.setting] !== "0"} onChange={() => setShield(d.setting!, settings[d.setting!] === "0")} label={defenderName(d)} />
                    )}
                    {!d.setting && d.on === false && d.section && (
                      <button onClick={() => onOpen(d.section!)} className="shrink-0 rounded-md px-1.5 py-0.5 text-[0.6875rem] text-accent hover:bg-accent/10">
                        {t("security.line.now.fix")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-[0.75rem] leading-relaxed text-muted">{t("security.line.passiveOnly")}</p>
          )}

          <h4 className="mt-4 text-[0.75rem] font-semibold">{t("security.line.barriersTitle")}</h4>
          {s.barriers.length ? (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {[...s.barriers]
                .sort((a, b) => MARK_RANK[a.mark] - MARK_RANK[b.mark])
                .map((b) => (
                  <li key={b.id}>
                    <button onClick={() => onOpen(b.section)} className="flex items-center gap-1.5 rounded-full border border-line bg-raised/40 px-2.5 py-1 text-[0.6875rem] hover:border-accent/40" data-barrier={b.id} data-mark={b.mark}>
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: MARK_COLOR[b.mark] }} />
                      {t(`security.map.barrier.${b.id}`)}
                      {b.note && <span className="num text-muted">{b.note}</span>}
                      <span style={{ color: MARK_COLOR[b.mark] }}>· {t(`security.line.mark.${b.mark}`)}</span>
                    </button>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-[0.75rem] text-muted">{t("security.line.noScan")}</p>
          )}
        </section>

        <section>
          <h4 className="text-[0.75rem] font-semibold">{t("security.line.eventsTitle")}</h4>
          {s.hits.length ? (
            <ul className="mt-2 grid gap-1.5" data-testid="stage-events">
              {s.hits.slice(0, 6).map((h) => {
                const c = h.kind === "breach" ? "var(--color-risk)" : h.kind === "hit" ? "var(--color-warn)" : "var(--color-accent)";
                const HI = h.kind === "breach" ? ShieldX : h.kind === "hit" ? ShieldAlert : h.usb ? Usb : Eye;
                return (
                  <li key={h.id} className="flex items-start gap-2.5 rounded-lg border border-line bg-raised/40 px-3 py-2 text-[0.75rem]">
                    <HI size={14} className="mt-0.5 shrink-0" style={{ color: c }} />
                    <span className="min-w-0 flex-1">
                      <span className="block leading-snug">{eventText(h)}</span>
                      {h.name && <span className="block truncate text-[0.6875rem] text-muted">{h.name}</span>}
                    </span>
                    <span className="num shrink-0 text-[0.6875rem] text-muted">
                      {time(h.at)}
                      {h.undone && <span className="block">{t("security.line.event.undone")}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-[0.75rem] text-muted">{t("security.line.eventsNone")}</p>
          )}
          <p className="mt-4 text-[0.6875rem] leading-relaxed text-muted">{t(`security.map.stage.${s.id}.why`)}</p>
        </section>
      </div>
    );
  }
}
