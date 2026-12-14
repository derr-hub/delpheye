import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, ArrowDown, ArrowUp, Send } from "lucide-react";
import { Bar, Card, loadColor } from "../components/ui";
import { EyeIcons } from "../components/icons";
import { LiveEye, useEyeData } from "../components/LiveEye";
import { checkSlowdown } from "../components/Slowdown";
import { go } from "../lib/app";
import { openEye } from "../lib/eye";
import { ask } from "../lib/eyeBrain";
import { formatUptime, useFmt } from "../lib/format";
import { useMetrics } from "../lib/metrics";
import { find, useMonitor } from "../lib/monitor";
import { list } from "../lib/i18nList";

/**
 * Answers: the questions people actually have about their computer, each answered in one sentence from what
 * DelphEye sees right now, with the numbers behind it and the one thing to do next. Anything else goes to
 * the Eye from the bar at the top.
 */
type Tone = "ok" | "warn" | "bad";
const TONE: Record<Tone, string> = { ok: "var(--color-safe)", warn: "var(--color-warn)", bad: "var(--color-risk)" };

function Answer({ icon: Icon, question, answer, tone, children, action, onAction, testid }: {
  icon: (typeof EyeIcons)[keyof typeof EyeIcons];
  question: string;
  answer: string;
  tone: Tone;
  children: React.ReactNode;
  action: string;
  onAction: () => void;
  testid: string;
}) {
  return (
    <Card attention={tone !== "ok"} className="flex flex-col">
      <div className="flex items-center gap-2 text-[0.75rem] text-muted" data-testid={testid}>
        <Icon size={16} style={{ color: TONE[tone] }} />
        <span className="flex-1">{question}</span>
        <span className="h-2 w-2 rounded-full" style={{ background: TONE[tone], boxShadow: `0 0 8px ${TONE[tone]}` }} />
      </div>
      {/* The answer is the biggest thing on the card. */}
      <p className="mt-2 font-display text-[1.25rem] font-semibold leading-snug" data-testid="lab-answer">
        {answer}
      </p>
      <div className="mt-4 flex-1">{children}</div>
      <button onClick={onAction} className="group mt-4 flex items-center gap-1.5 self-start rounded-lg bg-raised/70 px-3 py-1.5 text-[0.75rem] font-medium hover:bg-raised">
        {action}
        <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
      </button>
    </Card>
  );
}

/** A labelled meter: the name, the value, and a bar coloured by how much. */
function Meter({ label, value, pct, warnAt, riskAt }: { label: string; value: string; pct: number; warnAt?: number; riskAt?: number }) {
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline justify-between gap-3 text-[0.75rem]">
        <span className="min-w-0 truncate text-muted">{label}</span>
        <span className="num shrink-0 font-medium">{value}</span>
      </div>
      <Bar value={pct} color={loadColor(pct, warnAt, riskAt)} />
    </div>
  );
}

export function Lab() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const m = useMetrics((s) => s.current);
  const frame = useMonitor((s) => s.frame);
  const eye = useEyeData();
  const [text, setText] = useState("");
  if (!m) return <p className="text-muted">{t("overview.waiting")}</p>;

  const send = (q: string) => {
    const v = q.trim();
    if (!v) return;
    openEye();
    void ask(v);
    setText("");
  };

  const cpu = Math.round(m.cpuUsage);
  const memPct = Math.round((m.memUsed / Math.max(1, m.memTotal)) * 100);
  const temp = frame?.throttle?.temp ?? null;
  const thermal = frame?.throttle?.state === "thermal";
  const gpus = frame?.hardware.filter((h) => h.type.startsWith("Gpu")) ?? [];
  const gpu = gpus.find((h) => h.type === "GpuNvidia" || h.type === "GpuAmd") ?? gpus[0];
  const gpuTemp = find(gpu, "Temperature", "GPU Core")?.value ?? null;
  const top = m.topProcesses[0];

  const slowTone: Tone = thermal || cpu >= 85 || memPct >= 90 ? "bad" : cpu >= 60 || memPct >= 80 || (temp ?? 0) >= 88 ? "warn" : "ok";
  const slow = thermal ? t("lab.slow.hot", { temp: Math.round(temp ?? 0) }) : memPct >= 90 ? t("lab.slow.memory", { name: top?.name.replace(/\.exe$/i, "") ?? "" }) : cpu >= 60 ? t("lab.slow.cpu", { value: cpu }) : t("lab.slow.none");

  const disks = [...m.disks].filter((d) => d.total > 0).sort((a, b) => a.available / a.total - b.available / b.total);
  const disk = disks[0];
  const freePct = disk ? Math.round((disk.available / disk.total) * 100) : 100;
  const diskTone: Tone = freePct < 5 ? "bad" : freePct < 15 ? "warn" : "ok";

  const hottest = Math.max(temp ?? 0, gpuTemp ?? 0);
  const heatTone: Tone = thermal || hottest >= 95 ? "bad" : hottest >= 85 ? "warn" : "ok";
  const heat =
    temp === null && gpuTemp === null
      ? t("lab.heat.unknown")
      : heatTone === "ok"
        ? t("lab.heat.ok", { temp: Math.round(hottest) })
        : (gpuTemp ?? 0) > (temp ?? 0)
          ? t("lab.heat.gpu", { temp: Math.round(gpuTemp ?? 0) })
          : t("lab.heat.cpu", { temp: Math.round(temp ?? 0) });

  const busy = m.netRx + m.netTx;
  const netTone: Tone = "ok";
  const days = m.uptime / 86400;
  const upTone: Tone = days >= 14 ? "warn" : "ok";
  const units = { d: t("units.d"), h: t("units.h"), m: t("units.m") };
  const memTop = m.topProcesses.slice(0, 4);
  const memMax = Math.max(1, ...memTop.map((p) => p.memory));

  return (
    <div className="grid gap-4 pb-6" data-testid="answers-page">
      {/* Ask anything: the Eye takes it from here. */}
      <Card className="flex flex-col gap-3">
        <form
          className="flex items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <LiveEye data={eye} mini className="pointer-events-none h-9 w-9 shrink-0" />
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("lab.askPlaceholder")}
            className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-bg/60 px-3 text-[0.875rem] outline-none placeholder:text-muted focus:border-accent/60"
            data-testid="answers-ask"
          />
          <button type="submit" disabled={!text.trim()} className="btn-lit flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-[0.8125rem] font-medium text-bg disabled:opacity-40" data-testid="answers-send">
            <Send size={14} />
            {t("lab.ask")}
          </button>
        </form>
        <div className="flex flex-wrap gap-2">
          {list(t("lab.chips", { returnObjects: true })).map((c) => (
            <button key={c} onClick={() => send(c)} className="rounded-full border border-line px-3 py-1 text-[0.75rem] text-muted hover:border-accent/50 hover:text-fg">
              {c}
            </button>
          ))}
        </div>
      </Card>

      <div className="grid items-stretch gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Answer icon={EyeIcons.monitoring} question={t("lab.slow.q")} answer={slow} tone={slowTone} action={t("lab.slow.do")} onAction={checkSlowdown} testid="answer-slow">
          <div className="grid gap-2.5">
            <Meter label={t("lab.fact.cpu")} value={`${cpu}%`} pct={cpu} warnAt={60} riskAt={85} />
            <Meter label={t("lab.fact.memory")} value={`${memPct}%`} pct={memPct} warnAt={80} riskAt={90} />
          </div>
        </Answer>

        <Answer
          icon={EyeIcons.processes}
          question={t("lab.memory.q")}
          answer={top ? t("lab.memory.a", { name: top.name.replace(/\.exe$/i, ""), size: fmt.bytes(top.memory), count: top.count }) : "—"}
          tone={memPct >= 90 ? "bad" : memPct >= 80 ? "warn" : "ok"}
          action={t("lab.memory.do")}
          onAction={() => go("processes")}
          testid="answer-memory"
        >
          <div className="grid gap-2.5">
            {memTop.map((p) => (
              <Meter key={p.name} label={`${p.name.replace(/\.exe$/i, "")}${p.count > 1 ? ` ×${p.count}` : ""}`} value={fmt.bytes(p.memory)} pct={(p.memory / memMax) * 100} warnAt={101} riskAt={101} />
            ))}
          </div>
        </Answer>

        <Answer
          icon={EyeIcons.disk}
          question={t("lab.disk.q")}
          answer={disk ? t(diskTone === "ok" ? "lab.disk.ok" : "lab.disk.low", { drive: disk.mount.replace(/\\$/, ""), free: fmt.bytes(disk.available), pct: freePct }) : "—"}
          tone={diskTone}
          action={t("lab.disk.do")}
          onAction={() => go(diskTone === "ok" ? "disk" : "cleanup")}
          testid="answer-disk"
        >
          <div className="grid gap-2.5">
            {disks.slice(0, 3).map((d) => {
              const used = Math.round(((d.total - d.available) / d.total) * 100);
              return <Meter key={d.mount} label={d.mount.replace(/\\$/, "")} value={t("lab.disk.freeShort", { value: fmt.bytes(d.available) })} pct={used} warnAt={85} riskAt={95} />;
            })}
          </div>
        </Answer>

        <Answer icon={EyeIcons.monitoring} question={t("lab.heat.q")} answer={heat} tone={heatTone} action={t("lab.heat.do")} onAction={() => go("monitoring")} testid="answer-heat">
          <div className="grid gap-2.5">
            {temp !== null && <Meter label={t("lab.heat.cpuName")} value={`${Math.round(temp)} °C`} pct={temp} warnAt={85} riskAt={95} />}
            {gpuTemp !== null && <Meter label={gpu?.name ?? t("lab.heat.gpuName")} value={`${Math.round(gpuTemp)} °C`} pct={gpuTemp} warnAt={85} riskAt={95} />}
            {temp === null && gpuTemp === null && <p className="text-[0.75rem] leading-relaxed text-muted">{t("lab.heat.why")}</p>}
          </div>
        </Answer>

        <Answer
          icon={EyeIcons.network}
          question={t("lab.net.q")}
          answer={busy > 1_000_000 ? t("lab.net.busy", { down: fmt.bytes(m.netRx), up: fmt.bytes(m.netTx) }) : t("lab.net.calm")}
          tone={netTone}
          action={t("lab.net.do")}
          onAction={() => go("network")}
          testid="answer-net"
        >
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg bg-raised/50 px-3 py-2">
              <div className="flex items-center gap-1 text-[0.6875rem] text-muted">
                <ArrowDown size={12} /> {t("lab.net.down")}
              </div>
              <div className="num mt-0.5 text-[1rem] font-semibold">{fmt.bytes(m.netRx)}{t("units.perSec")}</div>
            </div>
            <div className="rounded-lg bg-raised/50 px-3 py-2">
              <div className="flex items-center gap-1 text-[0.6875rem] text-muted">
                <ArrowUp size={12} /> {t("lab.net.up")}
              </div>
              <div className="num mt-0.5 text-[1rem] font-semibold">{fmt.bytes(m.netTx)}{t("units.perSec")}</div>
            </div>
          </div>
        </Answer>

        <Answer
          icon={EyeIcons.timeline}
          question={t("lab.up.q")}
          answer={t(upTone === "ok" ? "lab.up.ok" : "lab.up.long", { time: formatUptime(m.uptime, units) })}
          tone={upTone}
          action={t("lab.up.do")}
          onAction={() => go("timeline")}
          testid="answer-uptime"
        >
          <dl className="grid grid-cols-2 gap-3 text-[0.75rem]">
            <div className="rounded-lg bg-raised/50 px-3 py-2">
              <dt className="text-muted">{t("lab.up.time")}</dt>
              <dd className="num mt-0.5 text-[1rem] font-semibold">{formatUptime(m.uptime, units)}</dd>
            </div>
            <div className="rounded-lg bg-raised/50 px-3 py-2">
              <dt className="text-muted">{t("lab.up.procs")}</dt>
              <dd className="num mt-0.5 text-[1rem] font-semibold">{fmt.int(m.processCount)}</dd>
            </div>
          </dl>
        </Answer>
      </div>
    </div>
  );
}
