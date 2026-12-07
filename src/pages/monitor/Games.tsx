import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Flame, Gamepad2, Thermometer, TrendingDown, TrendingUp, Zap } from "lucide-react";
import { Card } from "../../components/ui";
import { loadGames, useGames, type GameSession, type Profile } from "../../lib/games";

const exe = (n: string) => n.replace(/\.exe$/i, "");
const fpsTone = (f: number | null) => (f === null ? "var(--color-muted)" : f >= 90 ? "var(--color-safe)" : f >= 50 ? "var(--color-warn)" : "var(--color-risk)");
const tempTone = (t: number | null) => (t === null ? "var(--color-muted)" : t >= 92 ? "var(--color-risk)" : t >= 82 ? "var(--color-warn)" : "var(--color-fg)");

function Stat({ label, value, color, icon }: { label: string; value: string; color?: string; icon: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-raised/50 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[0.6875rem] text-muted">
        {icon}
        {label}
      </div>
      <div className="num mt-0.5 text-[1.0625rem] font-semibold" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

function Session({ s, title }: { s: GameSession; title: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith("uk") ? "uk-UA" : "en-GB";
  const when = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(s.start * 1000));
  const time = (u: number) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(u * 1000));
  return (
    <Card className="grid gap-3" data-testid="game-session">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/12 text-accent">
          <Gamepad2 size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[0.9375rem] font-semibold">{title}</h3>
          <p className="text-[0.75rem] text-muted">{t("monitor.games.when", { when, minutes: s.minutes })}</p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat icon={<Zap size={12} />} label={t("monitor.games.avg")} value={s.fpsAvg !== null ? `${s.fpsAvg}` : "—"} color={fpsTone(s.fpsAvg)} />
        <Stat icon={<TrendingDown size={12} />} label={t("monitor.games.low")} value={s.fpsLow !== null ? `${s.fpsLow}` : "—"} color={fpsTone(s.fpsLow)} />
        <Stat icon={<Thermometer size={12} />} label={t("monitor.games.cpu")} value={s.cpuTempMax !== null ? `${s.cpuTempMax} °C` : "—"} color={tempTone(s.cpuTempMax)} />
        <Stat icon={<Thermometer size={12} />} label={t("monitor.games.gpu")} value={s.gpuTempMax !== null ? `${s.gpuTempMax} °C` : "—"} color={tempTone(s.gpuTempMax)} />
      </div>
      {s.fpsAvg === null && <p className="text-[0.75rem] text-muted">{t("monitor.games.noFps")}</p>}
      {s.hotSeconds > 0 && (
        <p className="flex items-center gap-1.5 text-[0.75rem] text-warn">
          <Flame size={13} />
          {t("monitor.games.hot", { minutes: Math.max(1, Math.round(s.hotSeconds / 60)) })}
        </p>
      )}
      {s.fpsAvg !== null &&
        (s.drops.length ? (
          <div className="grid gap-1">
            <div className="text-[0.75rem] font-medium">{t("monitor.games.drops")}</div>
            <ul className="grid gap-1 text-[0.75rem] text-muted">
              {s.drops.map((d) => (
                <li key={d.t} className="flex gap-2" data-testid="game-drop">
                  <span className="num w-12 shrink-0 text-fg">{time(d.t)}</span>
                  <span className="num shrink-0">
                    {d.from} → <span style={{ color: fpsTone(d.to) }}>{d.to}</span> FPS · {t("monitor.games.sec", { count: d.seconds })}
                  </span>
                  <span className="min-w-0">— {t(`monitor.games.cause.${d.cause}`, { who: exe(d.who ?? "") })}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-[0.75rem] text-safe">{t("monitor.games.smooth")}</p>
        ))}
    </Card>
  );
}

/** FPS of each session as a small line, oldest to newest. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const max = Math.max(...values) * 1.08;
  const min = Math.min(...values) * 0.85;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${30 - ((v - min) / Math.max(1, max - min)) * 28}`).join(" ");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-8 w-full" aria-hidden>
      <polyline points={pts} fill="none" stroke="var(--color-accent)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** A game over the last months: hours, sessions, its FPS line, and a warning when it got slower. */
function ProfileCard({ p }: { p: Profile }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith("uk") ? "uk-UA" : "en-GB";
  const day = (u: number) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(u * 1000));
  const fps = p.sessions.map((s) => s.fps).filter((f): f is number => f !== null);
  const slower = p.trend && p.trend.change < 0;
  return (
    <Card className="grid gap-2" data-testid="game-profile">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-[0.875rem] font-semibold">{p.title ?? exe(p.name)}</h4>
          <p className="text-[0.6875rem] text-muted">{t("monitor.games.profile", { count: p.sessions.length, hours: p.hours })}</p>
        </div>
        {p.fps !== null && (
          <span className="num shrink-0 text-[1rem] font-semibold" style={{ color: fpsTone(p.fps) }}>
            {Math.round(p.fps)} <span className="text-[0.625rem] font-normal text-muted">FPS</span>
          </span>
        )}
      </div>
      <Spark values={fps} />
      <div className="flex flex-wrap gap-x-3 text-[0.6875rem] text-muted">
        {p.cpuTempMax !== null && <span>{t("monitor.games.cpu")}: <span style={{ color: tempTone(p.cpuTempMax) }}>{p.cpuTempMax} °C</span></span>}
        {p.gpuTempMax !== null && <span>{t("monitor.games.gpu")}: <span style={{ color: tempTone(p.gpuTempMax) }}>{p.gpuTempMax} °C</span></span>}
        {!fps.length && <span>{t("monitor.games.noFpsShort")}</span>}
      </div>
      {p.trend && (
        <div className={`rounded-lg px-2.5 py-1.5 text-[0.75rem] ${slower ? "bg-warn/10 text-warn" : "bg-safe/10 text-safe"}`} data-testid="game-trend">
          <div className="flex items-center gap-1.5 font-medium">
            {slower ? <TrendingDown size={13} /> : <TrendingUp size={13} />}
            {t(slower ? "monitor.games.slower" : "monitor.games.faster", { pct: Math.abs(p.trend.change), since: day(p.trend.since) })}
          </div>
          {p.trend.suspects.length > 0 && (
            <div className="mt-0.5 text-muted">
              {t("monitor.games.between")} {p.trend.suspects.map((s) => `${t(`monitor.games.kind.${s.kind}`)} ${s.name} (${day(s.t)})`).join(", ")}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/** Game sessions: one card per game played, newest first. */
export function GamesTab() {
  const { t } = useTranslation();
  const sessions = useGames((s) => s.sessions);
  const profiles = useGames((s) => s.profiles);
  // Games by the name people know them by, from the time machine's record of programs.
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    loadGames();
    const now = Math.floor(Date.now() / 1000);
    invoke<{ name: string; title: string | null }[]>("timeline_runs", { from: now - 60 * 86_400, to: now })
      .then((rs) => setTitles(new Map(rs.filter((r) => r.title).map((r) => [r.name.toLowerCase(), r.title as string]))))
      .catch(() => {});
  }, []);
  const list = useMemo(() => sessions ?? [], [sessions]);
  if (sessions === null) return null;
  return (
    <div className="grid gap-4">
      <p className="text-[0.8125rem] leading-relaxed text-muted">{t("monitor.games.lead")}</p>
      {!!profiles?.length && (
        <>
          <h3 className="text-[0.9375rem] font-semibold">{t("monitor.games.profiles")}</h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {profiles.map((p) => (
              <ProfileCard key={p.name} p={p} />
            ))}
          </div>
          <h3 className="mt-2 text-[0.9375rem] font-semibold">{t("monitor.games.reports")}</h3>
        </>
      )}
      {!list.length ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <Gamepad2 size={28} className="text-muted" />
          <p className="text-[0.875rem] font-medium">{t("monitor.games.empty")}</p>
          <p className="max-w-md text-[0.75rem] text-muted">{t("monitor.games.emptyHint")}</p>
        </Card>
      ) : (
        list.map((s) => <Session key={`${s.name}-${s.start}`} s={s} title={titles.get(s.name.toLowerCase()) ?? exe(s.name)} />)
      )}
    </div>
  );
}
