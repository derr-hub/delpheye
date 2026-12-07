import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Timer, TrendingDown, TrendingUp } from "lucide-react";
import { Card } from "../../components/ui";
import { relaunchElevated } from "../../lib/app";

export interface BootRecord {
  t: number;
  totalMs: number;
  mainMs: number;
  postMs: number;
}
export interface BootHistoryData {
  elevated: boolean;
  boots: BootRecord[];
  culprits: { kind: "app" | "driver" | "service" | "device"; name: string; times: number; worstMs: number; last: number }[];
  trend: { change: number; beforeMs: number; nowMs: number; since: number; suspects: { t: number; kind: string; name: string }[] } | null;
}

const sec = (ms: number) => (ms / 1000).toFixed(ms < 10_000 ? 1 : 0);

/**
 * How long Windows has taken to start, boot by boot: until the desktop (dark) and until it settled (light),
 * the programs, drivers and services Windows itself named as slowing the start, and — when the start got
 * longer lately — what arrived in between.
 */
export function BootHistory() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<BootHistoryData | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    invoke<BootHistoryData>("boot_history").then(setData).catch(() => {});
  }, []);
  if (!data) return null;
  const locale = i18n.language.startsWith("uk") ? "uk-UA" : "en-GB";
  const day = (u: number) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(u * 1000));

  if (!data.elevated) {
    return (
      <Card className="flex flex-wrap items-center gap-3" data-testid="boot-history">
        <Timer size={18} className="text-muted" />
        <div className="min-w-0 flex-1">
          <h3 className="text-[0.875rem] font-semibold">{t("startup.boot.title")}</h3>
          <p className="text-[0.75rem] text-muted">{t("startup.boot.needAdmin")}</p>
        </div>
        <button onClick={() => relaunchElevated()} className="text-[0.75rem] text-accent hover:underline">
          {t("startup.boot.restart")}
        </button>
      </Card>
    );
  }
  if (!data.boots.length) return null;

  const boots = data.boots;
  const max = Math.max(...boots.map((b) => b.totalMs)) * 1.1;
  const last = boots[boots.length - 1];
  const slower = data.trend && data.trend.change > 0;
  return (
    <Card className="grid gap-3" data-testid="boot-history">
      <div className="flex items-start gap-3">
        <Timer size={18} className="mt-0.5 text-accent" />
        <div className="min-w-0 flex-1">
          <h3 className="text-[0.875rem] font-semibold">{t("startup.boot.title")}</h3>
          <p className="text-[0.75rem] text-muted">{t("startup.boot.last", { total: sec(last.totalMs), main: sec(last.mainMs), count: boots.length })}</p>
        </div>
      </div>

      <div className="flex h-24 items-end gap-[3px]" role="img" aria-label={t("startup.boot.chart")}>
        {boots.map((b) => (
          <div key={b.t} className="group relative flex h-full min-w-[4px] flex-1 flex-col justify-end" title={`${day(b.t)}: ${sec(b.totalMs)} s`}>
            <div className="w-full rounded-t-[3px] bg-accent/35" style={{ height: `${(b.postMs / max) * 100}%` }} />
            <div className="w-full bg-accent" style={{ height: `${(b.mainMs / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[0.6875rem] text-muted">
        <span>{day(boots[0].t)}</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-accent" />{t("startup.boot.main")}</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm bg-accent/35" />{t("startup.boot.post")}</span>
        </span>
        <span>{day(last.t)}</span>
      </div>

      {data.trend && (
        <div className={`rounded-lg px-3 py-2 text-[0.75rem] ${slower ? "bg-warn/10 text-warn" : "bg-safe/10 text-safe"}`} data-testid="boot-trend">
          <div className="flex items-center gap-1.5 font-medium">
            {slower ? <TrendingDown size={14} /> : <TrendingUp size={14} />}
            {t(slower ? "startup.boot.slower" : "startup.boot.faster", { pct: Math.abs(data.trend.change), before: sec(data.trend.beforeMs), now: sec(data.trend.nowMs), since: day(data.trend.since) })}
          </div>
          {slower && data.trend.suspects.length > 0 && (
            <div className="mt-1 text-muted">
              {t("startup.boot.between")} {data.trend.suspects.map((s) => `${t(`startup.boot.kind.${s.kind}`, { defaultValue: s.kind })} ${s.name} (${day(s.t)})`).join(", ")}
            </div>
          )}
        </div>
      )}

      {data.culprits.length > 0 && (
        <div>
          <button onClick={() => setOpen(!open)} className="flex items-center gap-1.5 text-[0.75rem] font-medium" aria-expanded={open}>
            <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
            {t("startup.boot.culprits", { count: data.culprits.length })}
          </button>
          {open && (
            <ul className="mt-2 grid gap-1 text-[0.75rem]">
              {data.culprits.map((c) => (
                <li key={`${c.kind}-${c.name}`} className="flex items-center gap-2 border-b border-line/60 py-1 last:border-b-0">
                  <span className="w-16 shrink-0 text-[0.6875rem] text-muted">{t(`startup.boot.who.${c.kind}`)}</span>
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="shrink-0 text-muted">{t("startup.boot.times", { count: c.times, last: day(c.last) })}</span>
                  <span className="num w-14 shrink-0 text-right">+{sec(c.worstMs)} s</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
