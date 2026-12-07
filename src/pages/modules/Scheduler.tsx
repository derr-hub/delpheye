import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { CalendarClock, PauseCircle } from "lucide-react";

interface JobView {
  name: string;
  everySecs: number;
  heavy: boolean;
  lastRun: number | null;
  lastMs: number;
  runs: number;
  running: boolean;
  nextIn: number;
  waiting: string | null;
}

/** "5 хв", "2 год", "40 с": the shortest plain span. */
export function span(secs: number, uk: boolean): string {
  if (secs < 90) return `${Math.max(1, Math.round(secs))} ${uk ? "с" : "s"}`;
  if (secs < 5400) return `${Math.round(secs / 60)} ${uk ? "хв" : "min"}`;
  return `${Math.round(secs / 3600)} ${uk ? "год" : "h"}`;
}

/** The one schedule all background work runs on, and what holds the heavy part right now. */
export function SchedulerPanel() {
  const { t, i18n } = useTranslation();
  const uk = i18n.language.startsWith("uk");
  const [v, setV] = useState<{ jobs: JobView[]; hold: string | null } | null>(null);
  useEffect(() => {
    const load = () =>
      invoke<{ jobs: JobView[]; hold: string | null }>("scheduler_status")
        .then(setV)
        .catch(() => {});
    load();
    const id = window.setInterval(load, 4000);
    return () => window.clearInterval(id);
  }, []);
  if (!v) return null;
  const now = Date.now() / 1000;
  return (
    <section className="rounded-card border border-line bg-surface p-5" data-testid="scheduler-panel">
      <h2 className="flex items-center gap-2 text-[0.9375rem] font-semibold">
        <CalendarClock size={16} className="text-accent" />
        {t("scheduler.title")}
      </h2>
      <p className="mt-1 max-w-[80ch] text-[0.75rem] leading-relaxed text-muted">{t("scheduler.lead")}</p>
      <p className={`mt-3 flex items-center gap-1.5 text-[0.75rem] ${v.hold ? "text-warn" : "text-safe"}`} data-testid="scheduler-hold">
        {v.hold && <PauseCircle size={14} />}
        {v.hold ? t("scheduler.holdNow", { why: t(`scheduler.why.${v.hold}`) }) : t("scheduler.free")}
      </p>
      <ul className="mt-3 grid gap-1.5 md:grid-cols-2">
        {[...v.jobs]
          .sort((a, b) => Number(b.heavy) - Number(a.heavy) || a.name.localeCompare(b.name))
          .map((j) => (
            <li key={j.name} className="flex items-center gap-2.5 rounded-lg border border-line bg-raised/40 px-3 py-2 text-[0.75rem]" data-job={j.name}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${j.running ? "bg-accent" : j.waiting ? "bg-warn" : "bg-safe"}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{t(`scheduler.job.${j.name}`, { defaultValue: j.name })}</span>
                <span className="block truncate text-[0.6875rem] text-muted">
                  {t(j.heavy ? "scheduler.heavy" : "scheduler.light")} · {t("scheduler.every", { v: span(j.everySecs, uk) })} ·{" "}
                  {j.running ? t("scheduler.running") : j.waiting ? t("scheduler.waiting", { why: t(`scheduler.why.${j.waiting}`) }) : j.lastRun ? t("scheduler.last", { v: span(now - j.lastRun, uk), ms: j.lastMs }) : t("scheduler.never")}
                </span>
              </span>
              {!j.running && !j.waiting && <span className="num shrink-0 text-[0.6875rem] text-muted">{t("scheduler.next", { v: span(j.nextIn, uk) })}</span>}
            </li>
          ))}
      </ul>
    </section>
  );
}
