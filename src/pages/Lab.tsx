import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { Card } from "../components/ui";
import { EyeIcons } from "../components/icons";
import { go } from "../lib/app";
import { useFmt } from "../lib/format";
import { useMetrics } from "../lib/metrics";
import { useMonitor } from "../lib/monitor";

/**
 * A place to try "an answer instead of a table": each block asks the question a person has, answers it in
 * one sentence first, backs it with two or three facts, and keeps the full list one click away.
 */
type Tone = "ok" | "warn" | "bad";
const TONE: Record<Tone, string> = { ok: "var(--color-safe)", warn: "var(--color-warn)", bad: "var(--color-risk)" };

function Answer({ icon: Icon, question, answer, tone, facts, more, to, open: start = false }: {
  icon: (typeof EyeIcons)[keyof typeof EyeIcons];
  question: string;
  answer: string;
  tone: Tone;
  facts: { label: string; value: string }[];
  more: React.ReactNode;
  to: Parameters<typeof go>[0];
  open?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(start);
  return (
    <Card attention={tone !== "ok"} className="flex flex-col">
      <div className="flex items-center gap-2 text-[0.75rem] text-muted">
        <Icon size={16} style={{ color: TONE[tone] }} />
        {question}
      </div>
      {/* The answer is the biggest thing on the card. */}
      <p className="mt-2 font-display text-[1.375rem] font-semibold leading-snug" data-testid="lab-answer">
        {answer}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {facts.map((f) => (
          <span key={f.label} className="rounded-full bg-raised/70 px-3 py-1 text-[0.75rem]">
            <span className="text-muted">{f.label} </span>
            <span className="num font-medium">{f.value}</span>
          </span>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3 border-t border-line/60 pt-3 text-[0.75rem]">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 text-muted hover:text-fg">
          {t(open ? "lab.less" : "lab.more")}
          <ChevronDown size={13} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        <button onClick={() => go(to)} className="ml-auto text-accent hover:underline">
          {t("lab.open")}
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="pt-3">{more}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  );
}

export function Lab() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const m = useMetrics((s) => s.current);
  const temp = useMonitor((s) => s.frame?.throttle?.temp ?? null);
  const thermal = useMonitor((s) => s.frame?.throttle?.state === "thermal");
  if (!m) return <p className="text-muted">{t("overview.waiting")}</p>;

  const top = m.topProcesses[0];
  const memPct = Math.round((m.memUsed / Math.max(1, m.memTotal)) * 100);
  const cpu = Math.round(m.cpuUsage);
  const slowTone: Tone = thermal || cpu >= 85 || memPct >= 90 ? "bad" : cpu >= 60 || memPct >= 80 || (temp ?? 0) >= 88 ? "warn" : "ok";
  const slow =
    thermal ? t("lab.slow.hot", { temp: Math.round(temp ?? 0) }) : memPct >= 90 ? t("lab.slow.memory", { name: top?.name ?? "" }) : cpu >= 60 ? t("lab.slow.cpu", { value: cpu }) : t("lab.slow.none");
  const disk = [...m.disks].sort((a, b) => a.available / Math.max(1, a.total) - b.available / Math.max(1, b.total))[0];
  const freePct = disk ? Math.round((disk.available / Math.max(1, disk.total)) * 100) : 100;
  const diskTone: Tone = freePct < 5 ? "bad" : freePct < 15 ? "warn" : "ok";

  return (
    <div className="grid gap-4 pb-6">
      <div className="rounded-card border border-dashed border-line px-5 py-4 text-[0.75rem] leading-relaxed text-muted" data-testid="lab-note">
        <span className="font-medium text-fg">{t("lab.title")}. </span>
        {t("lab.lead")}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Answer
          icon={EyeIcons.monitoring}
          question={t("lab.slow.q")}
          answer={slow}
          tone={slowTone}
          to="monitoring"
          facts={[
            { label: t("lab.fact.cpu"), value: `${cpu}%` },
            { label: t("lab.fact.memory"), value: `${memPct}%` },
            ...(temp ? [{ label: t("lab.fact.temp"), value: `${Math.round(temp)} °C` }] : []),
          ]}
          more={<p className="text-[0.75rem] leading-relaxed text-muted">{t("lab.slow.why")}</p>}
        />
        <Answer
          icon={EyeIcons.processes}
          question={t("lab.memory.q")}
          answer={top ? t("lab.memory.a", { name: top.name.replace(/\.exe$/i, ""), size: fmt.bytes(top.memory), count: top.count }) : "—"}
          tone={memPct >= 90 ? "bad" : memPct >= 80 ? "warn" : "ok"}
          to="processes"
          facts={[
            { label: t("lab.fact.used"), value: fmt.bytes(m.memUsed) },
            { label: t("lab.fact.free"), value: fmt.bytes(m.memTotal - m.memUsed) },
          ]}
          more={
            <ul className="grid gap-1.5 text-[0.75rem]">
              {m.topProcesses.slice(0, 6).map((p) => (
                <li key={p.name} className="flex justify-between gap-3">
                  <span className="truncate">{p.name}</span>
                  <span className="num text-muted">{fmt.bytes(p.memory)}</span>
                </li>
              ))}
            </ul>
          }
        />
        <Answer
          icon={EyeIcons.disk}
          question={t("lab.disk.q")}
          answer={disk ? t(diskTone === "ok" ? "lab.disk.ok" : "lab.disk.low", { drive: disk.mount.replace(/\\$/, ""), free: fmt.bytes(disk.available), pct: freePct }) : "—"}
          tone={diskTone}
          to="disk"
          facts={m.disks.slice(0, 3).map((d) => ({ label: d.mount.replace(/\\$/, ""), value: t("lab.disk.freeShort", { value: fmt.bytes(d.available) }) }))}
          more={<p className="text-[0.75rem] leading-relaxed text-muted">{t("lab.disk.why")}</p>}
        />
      </div>
    </div>
  );
}
