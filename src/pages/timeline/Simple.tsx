import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowRight, CircleHelp, Cpu, Loader2, PackagePlus, Power, Radio, Send, Snail, Thermometer } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card } from "../../components/ui";
import { useFmt } from "../../lib/format";
import { openEye } from "../../lib/eye";
import { ask } from "../../lib/eyeBrain";
import { invoke } from "@tauri-apps/api/core";
import { crashStory, heatStory, moment, nowS, summary, type Story } from "../../lib/past";
import type { Run } from "../../lib/levels";
import { SEVERITY, severities, useUsedPrograms, type Stats, type TimelineEvent } from "../../lib/timeline";
import { list } from "../../lib/i18nList";

const DAY = 86_400;
const TONE = { ok: "var(--color-safe)", warn: "var(--color-warn)", bad: "var(--color-risk)", info: "var(--color-accent)" } as const;

/** One answer: a sentence, the numbers behind it, what to try. */
function StoryView({ s }: { s: Story }) {
  return (
    <div className="grid gap-2">
      <p className="text-[0.875rem] leading-relaxed">{s.sentence}</p>
      {!!s.todo?.length && (
        <ul className="grid gap-1 text-[0.75rem] leading-relaxed text-muted">
          {s.todo.map((x) => (
            <li key={x} className="flex gap-1.5">
              <span className="text-accent">→</span>
              {x}
            </li>
          ))}
        </ul>
      )}
      {!!s.facts.length && (
        <div className="flex flex-wrap gap-1.5">
          {s.facts.map((f) => (
            <span key={f.label} className="rounded-full bg-raised/70 px-2.5 py-0.5 text-[0.6875rem]">
              <span className="text-muted">{f.label} </span>
              <span className="num font-medium">{f.value}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface Notable {
  e: TimelineEvent;
  icon: LucideIcon;
  text: string;
  problem: "crash" | "heat" | null;
}

/**
 * The time machine for everyone: that it records, how things stand today and this week, what is worth knowing
 * from the last days with "why?" beside each problem, and a line to ask anything about the past. The
 * technical mode keeps the full timeline, rewind and connections.
 */
export function TimelineSimple({ stats, events }: { stats: Stats | null; events: TimelineEvent[] }) {
  const { t, i18n } = useTranslation();
  const fmt = useFmt();
  const [today, setToday] = useState<Story | null>(null);
  const [week, setWeek] = useState<Story | null>(null);
  const [open, setOpen] = useState<Record<string, Story | "loading">>({});
  const [text, setText] = useState("");
  // Programs by the name people know them by (a game's title rather than "game.dat").
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    invoke<Run[]>("timeline_runs", { from: nowS() - 14 * DAY, to: nowS() })
      .then((rs) => setTitles(new Map(rs.filter((r) => r.title).map((r) => [r.name.toLowerCase(), r.title as string]))))
      .catch(() => {});
  }, []);
  useEffect(() => {
    const now = nowS();
    const midnight = Math.floor(new Date(new Date().toDateString()).getTime() / 1000);
    summary({ from: midnight, to: now }).then(setToday);
    summary({ from: now - 7 * DAY, to: now }).then(setWeek);
    // The stories are worded when made: a new language words them again.
    setOpen({});
  }, [events.length, i18n.language]);

  // The same shades as the technical timeline: how serious each failure is.
  const used = useUsedPrograms();
  const sev = useMemo(() => severities(events, used), [events, used]);
  const notable = useMemo<Notable[]>(() => {
    const now = nowS();
    const out: Notable[] = [];
    for (const e of [...events].reverse()) {
      if (e.t < now - 7 * DAY) break;
      // Drivers come as "maker|class|name": the name is enough here.
      const name = e.kind === "driver" ? (e.name.split("|").pop() ?? e.name).replace(/_/g, " ") : titles.get(e.name.toLowerCase()) ?? e.name.replace(/\.exe$/i, "");
      if (e.kind === "appcrash") out.push({ e, icon: AlertTriangle, text: t("timeline.simple.ev.appcrash", { name }), problem: "crash" });
      else if (e.kind === "hang") out.push({ e, icon: Snail, text: t("timeline.simple.ev.hang", { name }), problem: "crash" });
      else if (e.kind === "crash") out.push({ e, icon: Power, text: t("timeline.simple.ev.crash", { how: t(`monitor.verdict.cause.${(e.now ?? "").split("|")[0] || "unknown"}.title`, { defaultValue: "" }) }), problem: "crash" });
      else if (e.kind === "alert") out.push({ e, icon: Thermometer, text: t("timeline.simple.ev.alert", { temp: e.now ?? "" }), problem: "heat" });
      else if (e.kind === "driver" || e.kind === "update") out.push({ e, icon: Cpu, text: t(`timeline.simple.ev.${e.kind}`, { name }), problem: null });
      else if (e.kind === "program" && e.action === "added") out.push({ e, icon: PackagePlus, text: t("timeline.simple.ev.program", { name }), problem: null });
      if (out.length >= 10) break;
    }
    return out;
  }, [events, t, titles]);

  const why = async (n: Notable) => {
    setOpen((o) => ({ ...o, [n.e.id]: "loading" }));
    const s = n.problem === "heat" ? await heatStory({ from: n.e.t - 30 * 60, to: n.e.t + 5 * 60, at: n.e.t }) : await crashStory(n.e.kind === "crash" ? "" : n.e.name, n.e.id);
    setOpen((o) => ({ ...o, [n.e.id]: s }));
  };
  const send = (q: string) => {
    if (!q.trim()) return;
    openEye();
    void ask(q.trim());
    setText("");
  };
  const days = stats?.firstReading ? Math.max(1, Math.round((nowS() - stats.firstReading) / DAY)) : 0;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4" data-testid="timeline-simple">
      {/* That it records, and that nothing leaves the computer. */}
      <Card className="flex items-center gap-4">
        <span className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${stats?.paused ? "bg-raised text-muted" : "bg-safe/12 text-safe"}`}>
          <Radio size={18} />
          {!stats?.paused && <span className="absolute inset-0 animate-ping rounded-full bg-safe/20 [animation-duration:2.6s]" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[0.9375rem] font-semibold">{t(stats?.paused ? "timeline.simple.paused" : "timeline.simple.recording")}</div>
          <div className="text-[0.75rem] leading-relaxed text-muted">{t("timeline.simple.recordingText", { days, size: fmt.bytes(stats?.bytes ?? 0) })}</div>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {[
          ["today", today],
          ["week", week],
        ].map(([k, s]) => (
          <Card key={k as string} className="flex flex-col gap-2" attention={!!s && typeof s !== "string" && (s as Story).tone !== "ok" && (s as Story).tone !== "info"}>
            <div className="flex items-center gap-2 text-[0.75rem] text-muted">
              <span className="h-2 w-2 rounded-full" style={{ background: s ? TONE[(s as Story).tone] : "var(--color-line)" }} />
              {t(`timeline.simple.${k}`)}
            </div>
            {s ? <StoryView s={s as Story} /> : <Loader2 size={16} className="animate-spin text-muted" />}
          </Card>
        ))}
      </div>

      <Card className="flex flex-col gap-1">
        <h3 className="mb-1 text-[0.875rem] font-semibold">{t("timeline.simple.notable")}</h3>
        {!notable.length && <p className="text-[0.8125rem] text-muted">{t("timeline.simple.nothing")}</p>}
        <ul className="grid grid-cols-[minmax(0,1fr)]">
          {notable.map((n) => {
            const I = n.icon;
            const o = open[n.e.id];
            const level = n.problem === "crash" ? sev.get(n.e.id) : undefined;
            return (
              <li key={n.e.id} className="border-b border-line/60 py-2.5 last:border-b-0">
                <div className="flex items-center gap-3">
                  <I size={16} className={`shrink-0 ${level ? "" : n.problem ? "text-warn" : "text-muted"}`} style={level ? { color: SEVERITY[level] } : undefined} />
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{n.text}</span>
                  {level && (
                    <span className="shrink-0 rounded-full px-1.5 text-[0.625rem] font-medium" style={{ color: SEVERITY[level], background: `${SEVERITY[level]}22` }} data-testid="notable-sev">
                      {t(`timeline.sev.${level}`)}
                    </span>
                  )}
                  <span className="num shrink-0 text-[0.6875rem] text-muted">{moment(n.e.t)}</span>
                  {n.problem && !o && (
                    <button onClick={() => why(n)} className="flex shrink-0 items-center gap-1 rounded-lg bg-raised/70 px-2.5 py-1 text-[0.75rem] hover:bg-raised" data-testid="timeline-why">
                      <CircleHelp size={13} />
                      {t("timeline.simple.why")}
                    </button>
                  )}
                </div>
                {o && <div className="mt-2 rounded-xl bg-raised/40 px-4 py-3 pl-9">{o === "loading" ? <Loader2 size={15} className="animate-spin text-muted" /> : <StoryView s={o} />}</div>}
              </li>
            );
          })}
        </ul>
      </Card>

      {/* Anything else about the past: the Eye answers from the same records. */}
      <Card className="flex flex-col gap-3">
        <h3 className="text-[0.875rem] font-semibold">{t("timeline.simple.askTitle")}</h3>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("timeline.simple.askPlaceholder")} className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-bg/60 px-3 text-[0.875rem] outline-none placeholder:text-muted focus:border-accent/60" data-testid="timeline-ask" />
          <button type="submit" disabled={!text.trim()} className="btn-lit flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-[0.8125rem] font-medium text-bg disabled:opacity-40">
            <Send size={14} />
            {t("lab.ask")}
          </button>
        </form>
        <div className="flex flex-wrap gap-2">
          {list(t("timeline.simple.chips", { returnObjects: true })).map((c) => (
            <button key={c} onClick={() => send(c)} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-[0.75rem] text-muted hover:border-accent/50 hover:text-fg">
              {c}
              <ArrowRight size={11} />
            </button>
          ))}
        </div>
      </Card>
    </div>
  );
}
