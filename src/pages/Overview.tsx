import { useEffect, useMemo } from "react";
import { TopThree } from "../components/TopThree";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowRight, ArrowUp, Brush, Cpu, HardDrive, Hourglass, ListTree, MemoryStick, MonitorCog, Network, ShieldHalf } from "lucide-react";
import type { TFunction } from "i18next";
import { AnimatedNumber, Bar, Card, Sparkline, loadColor } from "../components/ui";
import { go } from "../lib/app";
import { isVisible, useCleanup } from "../lib/cleanup";
import { formatUptime, useFmt } from "../lib/format";
import { healthScore, useMetrics, type HealthLevel } from "../lib/metrics";
import { find, runQuick, useMonitor } from "../lib/monitor";
import { LiveEye, useEyeData } from "../components/LiveEye";
import { openEye } from "../lib/eye";
import { HelpCard } from "../components/HelpCard";
import { checkSlowdown } from "../components/Slowdown";
import { Snail } from "lucide-react";
import { useSecurity } from "../lib/security";
import { PausedBar } from "../components/PausedBar";

const LEVEL_KEY: Record<HealthLevel, string> = {
  good: "overview.healthGood",
  warn: "overview.healthWarn",
  bad: "overview.healthBad",
};

type Tone = "good" | "warn" | "bad";
const TONE_DOT: Record<Tone, string> = { good: "bg-safe", warn: "bg-warn", bad: "bg-risk" };

/** A few plain sentences on what is fine and what is not, worst first; each opens its page. */
function useStatusNotes() {
  const { t } = useTranslation();
  const m = useMetrics((s) => s.current);
  const cpuHistory = useMetrics((s) => s.history.cpu);
  const throttle = useMonitor((s) => s.frame?.throttle);
  const quick = useMonitor((s) => s.quick);
  const security = useSecurity((s) => s.report);
  useEffect(() => {
    if (!useMonitor.getState().quick && !useMonitor.getState().quickLoading) runQuick();
  }, []);
  const notes: { tone: Tone; text: string; open: () => void }[] = [];
  if (!m) return { notes, securityRun: !!security };
  const toStability = () => {
    useMonitor.setState({ tab: "stability" });
    go("monitoring");
  };

  const fixed = m.disks.filter((d) => !d.removable && d.total > 0).map((d) => ({ mount: d.mount.replace(/\\$/, ""), value: Math.round(((d.total - d.available) / d.total) * 100) }));
  const worstDisk = fixed.sort((a, b) => b.value - a.value)[0];
  if (worstDisk && worstDisk.value >= 90) notes.push({ tone: "bad", text: t("overview.status.diskFull", worstDisk), open: () => go("cleanup") });
  else if (worstDisk && worstDisk.value >= 85) notes.push({ tone: "warn", text: t("overview.status.diskTight", worstDisk), open: () => go("disk") });
  else notes.push({ tone: "good", text: t("overview.status.diskOk"), open: () => go("disk") });

  const mem = Math.round((m.memUsed / Math.max(1, m.memTotal)) * 100);
  notes.push(
    mem >= 88
      ? { tone: "bad", text: t("overview.status.memHigh", { value: mem }), open: () => go("processes") }
      : mem >= 75
        ? { tone: "warn", text: t("overview.status.memBusy", { value: mem }), open: () => go("processes") }
        : { tone: "good", text: t("overview.status.memOk", { value: mem }), open: () => go("processes") },
  );

  const cpuAvg = cpuHistory.length ? Math.round(cpuHistory.reduce((a, b) => a + b, 0) / cpuHistory.length) : Math.round(m.cpuUsage);
  const temp = throttle?.temp ? Math.round(throttle.temp) : null;
  if (throttle?.state === "thermal") notes.push({ tone: "warn", text: t("overview.status.cpuHot", { temp: temp ?? "—" }), open: () => go("monitoring") });
  else if (cpuAvg > 60) notes.push({ tone: "warn", text: t("overview.status.cpuBusy", { value: cpuAvg }), open: () => go("processes") });
  else notes.push({ tone: "good", text: t("overview.status.cpuOk", { temp: temp !== null ? t("overview.status.tempSuffix", { temp }) : "" }), open: () => go("monitoring") });

  if (quick) {
    const field: Record<string, string[]> = { bluescreens: ["bluescreens"], shutdowns: ["unexpectedShutdowns"], "hardware-errors": ["hardwareErrors", "hardwareWarnings"] };
    const count = (id: string) => {
      const v = (quick.checks.find((c) => c.id === id)?.values ?? {}) as Record<string, unknown>;
      return field[id].reduce((sum, k) => sum + (Number(v[k]) || 0), 0);
    };
    const parts = [
      count("bluescreens") && t("overview.status.bluescreens", { count: count("bluescreens") }),
      count("shutdowns") && t("overview.status.shutdowns", { count: count("shutdowns") }),
      count("hardware-errors") && t("overview.status.whea", { count: count("hardware-errors") }),
    ].filter(Boolean);
    const bad = quick.checks.some((c) => ["bluescreens", "shutdowns", "hardware-errors"].includes(c.id) && c.level === "bad");
    notes.push(parts.length ? { tone: bad ? "bad" : "warn", text: t("overview.status.crashes", { text: parts.join(", ") }), open: toStability } : { tone: "good", text: t("overview.status.crashesOk"), open: toStability });
  }

  if (security) {
    const high = security.findings.filter((f) => f.severity === "high").length;
    const medium = security.findings.filter((f) => f.severity === "medium").length;
    notes.push(
      high
        ? { tone: "bad", text: t("overview.status.security", { count: high }), open: () => go("security") }
        : medium
          ? { tone: "warn", text: t("overview.status.securityWarn", { count: medium }), open: () => go("security") }
          : { tone: "good", text: t("overview.status.securityOk", { score: security.hardening.score }), open: () => go("security") },
    );
  }

  const order: Record<Tone, number> = { bad: 0, warn: 1, good: 2 };
  notes.sort((a, b) => order[a.tone] - order[b.tone]);
  return { notes, securityRun: !!security };
}

function StatusNotes({ notes, securityRun }: ReturnType<typeof useStatusNotes>) {
  const { t } = useTranslation();
  return (
    <ul className="mt-2 space-y-0.5" data-testid="health-notes">
      {notes.map((n) => (
        <li key={n.text}>
          <button onClick={n.open} className="group flex w-full items-start gap-2 rounded-md py-0.5 text-left text-[0.75rem] leading-relaxed text-muted hover:text-fg">
            <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[n.tone]}`} />
            <span className={n.tone === "good" ? "" : "text-fg/90"}>{n.text}</span>
          </button>
        </li>
      ))}
      {!securityRun && (
        <li>
          <button onClick={() => go("security")} className="flex items-start gap-2 py-0.5 text-left text-[0.75rem] text-muted/70 hover:text-fg">
            <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-muted/50" />
            {t("overview.status.securityNotRun")}
          </button>
        </li>
      )}
    </ul>
  );
}

/**
 * The state's colour, from the score: deep red at the bottom, through red and amber, to green at the top.
 * Smooth, so 72 and 78 look a little different, and the same everywhere it is shown.
 */
export function scoreColor(score: number): string {
  const stops: [number, [number, number, number]][] = [
    [0, [122, 28, 40]],
    [35, [217, 72, 82]],
    [62, [241, 180, 91]],
    [85, [75, 199, 176]],
    [100, [75, 199, 176]],
  ];
  const v = Math.max(0, Math.min(100, score));
  const i = Math.max(0, stops.findIndex(([at]) => at >= v) - 1);
  const [a, ca] = stops[i];
  const [b, cb] = stops[Math.min(stops.length - 1, i + 1)];
  const k = b === a ? 0 : (v - a) / (b - a);
  const c = ca.map((x, j) => Math.round(x + (cb[j] - x) * k));
  return `rgb(${c[0]} ${c[1]} ${c[2]})`;
}

/** "Good morning" and so on, by the hour on this computer. */
function greeting(t: TFunction) {
  const h = new Date().getHours();
  return t(`overview.hello.${h < 5 ? "night" : h < 12 ? "morning" : h < 18 ? "day" : "evening"}`);
}

/** A status line with a dot: the dot is the colour, the words say it. */
function Dot({ ok, text }: { ok: boolean; text: string }) {
  return (
    <div className="mt-1.5 flex items-center gap-2 text-[0.8125rem] font-medium">
      <span className={`h-2 w-2 rounded-full ${ok ? "bg-safe" : "bg-warn"}`} />
      {text}
    </div>
  );
}

/** A temperature on an arc that opens at the bottom: green up to about 65 °C, amber near 80, red from about 95. */
function Arc({ value, max, label, sub }: { value: number | null; max: number; label: string; sub: string }) {
  const size = 96;
  const r = 38;
  const c = 2 * Math.PI * r;
  const part = 0.75;
  const k = value === null ? 0 : Math.min(1, Math.max(0, value / max));
  const color = value === null ? "var(--color-line-strong)" : scoreColor(100 - Math.min(100, Math.max(0, ((value - 62) / 36) * 100)));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} data-testid="arc" title={sub}>
      <svg width={size} height={size} className="rotate-[135deg]">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-raised)" strokeWidth={7} strokeLinecap="round" strokeDasharray={`${c * part} ${c}`} />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={7} strokeLinecap="round" initial={false} animate={{ strokeDasharray: `${c * part * k} ${c}` }} transition={{ duration: 0.6, ease: "easeOut" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num font-display text-[1.25rem] font-semibold leading-none">
          {value === null ? "—" : Math.round(value)}
          <span className="text-[0.75rem] text-muted">{value === null ? "" : label}</span>
        </span>
      </div>
    </div>
  );
}

const SECTOR_PAGE = { cpu: "monitoring", ram: "processes", disk: "disk", net: "network", guard: "security" } as const;
const openSector = (id: keyof typeof SECTOR_PAGE) => go(SECTOR_PAGE[id]);

export function Overview() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const report = useCleanup((s) => s.report);
  const info = useMetrics((s) => s.info);
  const m = useMetrics((s) => s.current);
  const history = useMetrics((s) => s.history);
  const clock = useMonitor((s) => s.frame?.throttle?.mhz ?? null);
  const hot = useMonitor((s) => s.frame?.throttle?.state === "thermal" || (s.frame?.throttle?.temp ?? 0) >= 92);
  const status = useStatusNotes();
  const eye = useEyeData();
  const sectorNames = useMemo(() => ({ cpu: t("eye.live.cpu"), ram: t("eye.live.ram"), disk: t("eye.live.disk"), net: t("eye.live.net"), guard: t("eye.live.guard") }), [t]);
  const frame = useMonitor((s) => s.frame);
  const cpuTemp = useMonitor((s) => s.frame?.throttle?.temp ?? null);
  // The card for graphics shows the card that does the work: a discrete one if there is one.
  const gpus = frame?.hardware.filter((h) => h.type.startsWith("Gpu")) ?? [];
  const gpu = gpus.find((h) => h.type === "GpuNvidia" || h.type === "GpuAmd") ?? gpus[0];
  const gpuTemp = find(gpu, "Temperature", "GPU Core")?.value ?? null;
  const gpuLoad = find(gpu, "Load", "GPU Core", "D3D 3D")?.value ?? null;

  if (!m) {
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <motion.span animate={{ opacity: [0.4, 1, 0.4] }} transition={{ duration: 1.6, repeat: Infinity }}>
          {t("overview.waiting")}
        </motion.span>
      </div>
    );
  }

  const { score: live } = healthScore(m, history.cpu);
  // The number and the words come from the same things: what is wrong now and what the notes below say.
  // A serious note costs 25 points, a warning 12; so "needs attention" can never stand beside 100.
  const bad = status.notes.filter((n) => n.tone === "bad").length;
  const warns = status.notes.filter((n) => n.tone === "warn").length;
  const score = Math.max(0, Math.round(live - Math.min(60, bad * 25 + warns * 12)));
  const level: HealthLevel = score >= 85 ? "good" : score >= 55 ? "warn" : "bad";
  const reclaimable = report?.categories.filter(isVisible).reduce((sum, c) => sum + c.bytes, 0) ?? 0;
  const memPct = (m.memUsed / Math.max(m.memTotal, 1)) * 100;
  const units = { d: t("units.d"), h: t("units.h"), m: t("units.m") };
  const netMax = Math.max(...history.rx, ...history.tx, 64 * 1024);

  return (
    <motion.div
      initial="hidden"
      animate="show"
      variants={{ show: { transition: { staggerChildren: 0.05 } } }}
      className="grid grid-cols-12 gap-4"
    >
      <PausedBar />
      <TopThree />
      {/* Health */}
      <Card className="leaf col-span-12 flex flex-col gap-4 lg:col-span-5" attention={level !== "good"}>
        {/* The Living Eye: the computer as an iris; a click on a sector opens it, a click on the pupil asks the Eye. */}
        <div className="relative -mx-2 -mt-2" data-testid="overview-eye">
          <LiveEye data={eye} names={sectorNames} onSector={openSector} className="mx-auto aspect-[6/5] w-full max-w-[30rem]" />
          <button onClick={() => openEye()} className="absolute left-1/2 top-1/2 h-[18%] w-[18%] -translate-x-1/2 -translate-y-1/2 rounded-full" title={t("overview.askEye")} aria-label={t("overview.askEye")} />
        </div>
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[0.8125rem] text-muted">{greeting(t)}</div>
            <div className="font-display text-[1.75rem] font-semibold leading-tight" style={{ color: scoreColor(score) }}>
              {t(LEVEL_KEY[level])}
            </div>
          </div>
          <div className="shrink-0 text-right" title={t("overview.health")}>
            <span className="num font-display text-[2rem] font-semibold leading-none" style={{ color: scoreColor(score) }}>
              <AnimatedNumber value={score} />
            </span>
            <span className="text-[0.75rem] text-muted"> / 100</span>
          </div>
        </div>
        <div className="min-w-0">
          <StatusNotes {...status} />
          <button
            onClick={checkSlowdown}
            data-testid="slowdown-open"
            className="reveal mt-3 inline-flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[0.75rem] text-fg transition-colors hover:bg-raised"
          >
            <Snail size={14} className="text-accent" />
            {t("slowdown.button")}
          </button>
        </div>
        <dl className="mt-auto grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 border-t border-line/60 pt-4 text-[0.8125rem]">
          <dt className="text-muted">{info?.hostName || "—"}</dt>
          <dd className="text-right">
            {info ? `${info.osName} ${info.osVersion}` : "—"}
          </dd>
          <dt className="text-muted">{t("overview.uptime")}</dt>
          <dd className="num text-right">{formatUptime(m.uptime, units)}</dd>
          <dt className="text-muted">{t("overview.processes")}</dt>
          <dd className="num text-right">{m.processCount}</dd>
        </dl>
      </Card>

      {/* The parts, beside the Eye, in a column of their own so neither side leaves empty space. */}
      <div className="col-span-12 grid content-start gap-4 sm:grid-cols-12 lg:col-span-7">
      {/* Processor: load now, and how hot it runs, on an arc. */}
      <Card className="sm:col-span-7" title={t("overview.cpu")} icon={<Cpu size={15} />} to="monitoring" attention={hot}>
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.75rem] text-muted" title={info?.cpuBrand}>
              {info?.cpuBrand}
            </div>
            <Dot ok={!hot && (cpuTemp ?? 0) < 85} text={hot || (cpuTemp ?? 0) >= 85 ? t("overview.state.hot") : t("overview.state.ok")} />
            <div className="mt-4 flex items-baseline gap-1">
              <span className="font-display text-[1.75rem] font-semibold leading-none">
                <AnimatedNumber value={m.cpuUsage} />
              </span>
              <span className="text-muted">%</span>
              {clock ? <span className="num ml-auto text-[0.75rem] text-muted">{fmt.frequency(clock)}</span> : null}
            </div>
            <div className="mt-2">
              <Bar value={m.cpuUsage} color={loadColor(m.cpuUsage, 80, 95)} />
            </div>
          </div>
          <Arc value={cpuTemp} max={105} label="°C" sub={t("overview.temp")} />
        </div>
      </Card>

      {/* Memory */}
      <Card className="sm:col-span-5" title={t("overview.memory")} icon={<MemoryStick size={15} />} attention={memPct >= 90}>
        <div className="text-[0.75rem] text-muted">{t("overview.of", { value: fmt.bytes(m.memTotal) })}</div>
        <Dot ok={memPct < 90} text={memPct < 90 ? t("overview.state.ok") : t("overview.state.full")} />
        <div className="mt-4 flex items-baseline gap-1">
          <span className="font-display text-[1.75rem] font-semibold leading-none">
            <AnimatedNumber value={memPct} />
          </span>
          <span className="text-muted">%</span>
          <span className="num ml-auto text-[0.75rem] text-muted">{fmt.bytes(m.memUsed)}</span>
        </div>
        <div className="mt-2">
          <Bar value={memPct} color={loadColor(memPct)} />
        </div>
      </Card>

      {/* Graphics */}
      <Card className="sm:col-span-7" title={t("overview.gpu")} icon={<MonitorCog size={15} />} to="monitoring">
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.75rem] text-muted">{gpu?.name ?? t("overview.noGpu")}</div>
            <Dot ok={(gpuTemp ?? 0) < 85} text={(gpuTemp ?? 0) < 85 ? t("overview.state.ok") : t("overview.state.hot")} />
            <div className="mt-4 flex items-baseline gap-1">
              <span className="font-display text-[1.75rem] font-semibold leading-none">{gpuLoad !== null ? <AnimatedNumber value={gpuLoad} /> : "—"}</span>
              <span className="text-muted">%</span>
            </div>
            <div className="mt-2">
              <Bar value={gpuLoad ?? 0} color={loadColor(gpuLoad ?? 0, 85, 97)} />
            </div>
          </div>
          <Arc value={gpuTemp} max={100} label="°C" sub={t("overview.temp")} />
        </div>
      </Card>

      {/* Disks */}
      <Card className="flex flex-col sm:col-span-5" title={t("overview.disks")} icon={<HardDrive size={15} />} to="disk" attention={m.disks.some((d) => d.total > 0 && d.available / d.total < 0.05)}>
        <ul className="space-y-3">
          {m.disks.slice(0, 3).map((d) => {
            const usedPct = d.total ? ((d.total - d.available) / d.total) * 100 : 0;
            return (
              <li key={d.mount}>
                <div className="mb-1 flex items-baseline gap-2 text-[0.75rem]">
                  <span className="num font-medium">{d.mount.replace(/\\$/, "")}</span>
                  <span className="num ml-auto text-muted">{t("overview.free", { value: fmt.bytes(d.available) })}</span>
                </div>
                <Bar value={usedPct} color={loadColor(usedPct, 85, 95)} />
              </li>
            );
          })}
        </ul>
        <button className="group mt-auto flex items-center gap-2 pt-3 text-left text-[0.75rem] text-muted hover:text-fg" onClick={(e) => { e.stopPropagation(); go("cleanup"); }} data-testid="reclaim-cta">
          <Brush size={13} className="text-accent" />
          <span className="flex-1 truncate">{reclaimable > 0 ? t("overview.reclaimFound", { value: fmt.bytes(reclaimable) }) : t("overview.reclaimCta")}</span>
          <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
        </button>
      </Card>

      {/* Network: one wide wave of what goes in and out. */}
      <Card className="sm:col-span-12" title={t("overview.network")} icon={<Network size={15} />} to="network" aside={
        <span className="num flex gap-3 text-[0.75rem]">
          <span className="flex items-center gap-1"><ArrowDown size={12} className="text-accent" />{fmt.bytes(m.netRx)}{t("units.perSec")}</span>
          <span className="flex items-center gap-1"><ArrowUp size={12} className="text-safe" />{fmt.bytes(m.netTx)}{t("units.perSec")}</span>
        </span>
      }>
        <Dot ok text={t("overview.state.connected")} />
        <div className="mt-3 space-y-1">
          <Sparkline data={history.rx} max={netMax} height={52} color="var(--color-accent)" />
          <Sparkline data={history.tx} max={netMax} height={26} color="var(--color-safe)" />
        </div>
      </Card>

      </div>

      {/* Top processes */}
      <Card className="col-span-12" title={t("overview.topProcesses")} icon={<ListTree size={15} />} to="processes">
        <ul className="space-y-2 text-[0.8125rem]">
          {m.topProcesses.slice(0, 5).map((p) => (
            <li key={p.name} className="flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate">
                {p.name}
                {p.count > 1 && <span className="ml-2 text-[0.6875rem] text-muted">{t("overview.procCount", { count: p.count })}</span>}
              </span>
              <span className="num w-20 text-right">{fmt.bytes(p.memory)}</span>
            </li>
          ))}
        </ul>
      </Card>

      {/* Tools: where to go next, each with a quiet pattern of its own. */}
      {(
        [
          ["cleanup", Brush, "dots"],
          ["timeline", Hourglass, "rings"],
          ["security", ShieldHalf, "grid"],
        ] as const
      ).map(([page, Icon, pattern]) => (
        <button key={page} onClick={() => go(page)} className={`tool-${pattern} rounded-card group relative col-span-12 overflow-hidden border border-line bg-surface p-5 text-left sm:col-span-4`} data-testid={`tool-${page}`}>
          <div className="relative">
            <div className="font-display text-[1.125rem] font-semibold">{t(`nav.${page}`)}</div>
            <div className="text-[0.75rem] text-muted">{t(`overview.tool.${page}`)}</div>
            <span className="btn-raised mt-5 inline-flex h-8 items-center gap-1.5 rounded-lg bg-raised/70 px-3 text-[0.75rem] font-medium group-hover:bg-raised">
              <Icon size={14} className="text-accent" />
              {t("overview.open")}
              <ArrowRight size={13} />
            </span>
          </div>
        </button>
      ))}
      <div className="col-span-12">
        <HelpCard />
      </div>
    </motion.div>
  );
}
