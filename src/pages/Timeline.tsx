import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useApp } from "../lib/app";
import { invoke } from "@tauri-apps/api/core";
import { Camera, CircleHelp, Clock, Crosshair, Database, GitBranch, GitCompareArrows, Loader2, MousePointerClick, Move, Pause, Play, Radio, Rewind as RewindIcon, Spline, TextSelect, ZoomIn } from "lucide-react";
import { useFmt } from "../lib/format";
import { LANES, TRACKS, laneOf, loadEvents, loadReadings, type LaneId, type Reading, type Row, type Stats, type TimelineEvent, type TrackId } from "../lib/timeline";
import { Board, Overview, type View } from "./timeline/Board";
import { loadRuns, type Run } from "../lib/levels";
import { EventCard, EventList, MomentCard, RunCard } from "./timeline/Cards";
import { Story } from "./timeline/Story";
import { Compare } from "./timeline/Compare";
import { Connections } from "./timeline/Connections";
import { Rewind } from "./timeline/Rewind";
import { Memory, Snapshots } from "./timeline/Archive";
import { TimelineSimple } from "./timeline/Simple";

const DAY = 86_400;
const PRESETS = [
  ["day", DAY],
  ["week", 7 * DAY],
  ["month", 30 * DAY],
  ["quarter", 91 * DAY],
] as const;
const SECTIONS = [
  ["line", Clock],
  ["rewind", RewindIcon],
  ["connections", GitBranch],
  ["compare", GitCompareArrows],
  ["snapshots", Camera],
  ["memory", Database],
] as const;
type Section = (typeof SECTIONS)[number][0];
const seconds = () => Math.floor(Date.now() / 1000);

function remembered<T extends string>(key: string, all: readonly T[]): Set<T> {
  try {
    const off = JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
    return new Set(all.filter((x) => !off.includes(x)));
  } catch {
    return new Set(all);
  }
}
function remember(key: string, all: readonly string[], on: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify(all.filter((x) => !on.has(x))));
  } catch {
    /* this session only */
  }
}
const TRACK_IDS = TRACKS.map((k) => k.id);
const LANE_IDS = LANES.map((l) => l.id);

export function Timeline() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const still = useReducedMotion();
  const [now, setNow] = useState(seconds);
  const [stats, setStats] = useState<Stats | null>(null);
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  const [present, setPresent] = useState<Row[]>([]);
  const [tab, setTab] = useState<Section>("line");
  // Simple for everyone by default; the technical view keeps everything it had.
  const [mode, setModeState] = useState<"simple" | "technical">(() => {
    try {
      return localStorage.getItem("timeline.mode") === "technical" ? "technical" : "simple";
    } catch {
      return "simple";
    }
  });
  const setMode = (m: "simple" | "technical") => {
    setModeState(m);
    try {
      localStorage.setItem("timeline.mode", m);
    } catch {
      /* this session only */
    }
  };
  const [view, setView] = useState<View>(() => ({ from: seconds() - 7 * DAY, to: seconds() }));
  const [cursor, setCursor] = useState(seconds);
  const [picked, setPicked] = useState<TimelineEvent | null>(null);
  const [problem, setProblem] = useState<TimelineEvent | null>(null);
  const [readings, setReadings] = useState<Reading[]>([]);
  const [step, setStep] = useState(60);
  const [runs, setRuns] = useState<Run[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [span, setSpan] = useState<View | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [tracks, setTracks] = useState(() => remembered("timeline.tracksOff", TRACK_IDS));
  const [lanes, setLanes] = useState(() => remembered("timeline.lanesOff", LANE_IDS));
  const [links, setLinks] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [help, setHelp] = useState(() => {
    try {
      return localStorage.getItem("timeline.helpSeen") !== "1";
    } catch {
      return true;
    }
  });
  const [error, setError] = useState(false);
  // Sent here from another section ("what came before"): open on those hours, with those readings on.
  useEffect(() => {
    const past = useApp.getState().past;
    if (!past) return;
    useApp.setState({ past: null });
    setTab("line");
    setModeState("technical");
    setView({ from: past.at - past.hours * 3600, to: past.at + 300 });
    setCursor(past.at);
    setTracks((on) => new Set([...on, ...(past.tracks as TrackId[])]));
  }, []);

  const load = useCallback(async () => {
    try {
      const [s, e, p] = await Promise.all([invoke<Stats>("timeline_stats"), loadEvents(), invoke<Row[]>("timeline_present")]);
      setStats(s);
      setEvents(e);
      setPresent(p);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    load();
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setNow(seconds());
      load();
    }, 60_000);
    return () => window.clearInterval(id);
  }, [load]);

  const extent = useMemo<View>(() => {
    const first = Math.min(stats?.firstEvent ?? now, stats?.firstReading ?? now, now - 30 * DAY);
    return { from: first - DAY, to: now };
  }, [stats?.firstEvent, stats?.firstReading, now]);

  // Readings for what is on screen (and a little beyond), as fine as the pixels can show.
  useEffect(() => {
    const span = view.to - view.from;
    const s = Math.max(60, Math.ceil(span / 700 / 60) * 60);
    let alive = true;
    const id = window.setTimeout(() => {
      loadReadings(view.from - span / 2, view.to + span / 2, s)
        .then((r) => {
          if (!alive) return;
          setReadings(Array.isArray(r) ? r : []);
          setStep(s);
        })
        .catch(() => {});
      loadRuns(view.from - span / 2, view.to + span / 2)
        .then((r) => alive && setRuns(r))
        .catch(() => {});
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [view.from, view.to, now]);

  // The view and the moment glide to where they are sent.
  const live = useRef({ cursor, view });
  live.current = { cursor, view };
  const glide = useRef(0);
  const send = (to: View, moment?: number) => {
    cancelAnimationFrame(glide.current);
    const a = { ...live.current };
    if (still) {
      setView(to);
      if (moment !== undefined) setCursor(moment);
      return;
    }
    const began = performance.now();
    const tick = (n: number) => {
      const k = Math.min(1, (n - began) / 550);
      const e = 1 - (1 - k) ** 3;
      setView({ from: a.view.from + (to.from - a.view.from) * e, to: a.view.to + (to.to - a.view.to) * e });
      if (moment !== undefined) setCursor(a.cursor + (moment - a.cursor) * e);
      if (k < 1) glide.current = requestAnimationFrame(tick);
    };
    glide.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(glide.current), []);

  // Playing: the moment walks through what is on screen in about twenty seconds.
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const tick = (at: number) => {
      const p = live.current;
      const next = p.cursor + ((at - last) / 20_000) * (p.view.to - p.view.from);
      last = at;
      if (next >= p.view.to) {
        setCursor(p.view.to);
        setPlaying(false);
        return;
      }
      setCursor(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const at = useMemo(() => {
    let best: Reading | null = null;
    for (const r of readings) if (Math.abs(r.t + step / 2 - cursor) < Math.abs((best?.t ?? -1e12) + step / 2 - cursor)) best = r;
    return best && Math.abs(best.t + step / 2 - cursor) <= Math.max(step, 60) * 2 ? best : null;
  }, [readings, cursor, step]);

  const shown = useMemo(() => (events ?? []).filter((e) => lanes.has(laneOf(e).id)), [events, lanes]);
  const inView = useMemo(() => shown.filter((e) => e.t >= view.from && e.t <= view.to).reverse(), [shown, view.from, view.to]);

  const focus = (e: TimelineEvent) => {
    setPlaying(false);
    setRun(null);
    setPicked(e);
    const w = view.to - view.from;
    if (e.t >= view.from && e.t <= view.to) return setCursor(e.t);
    const from = Math.min(Math.max(e.t - w / 2, extent.from), extent.to - w);
    send({ from, to: from + w }, e.t);
  };
  const toggle = <T extends string>(set: Set<T>, id: T) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };
  const preset = (w: number) => {
    const width = Math.min(w, extent.to - extent.from);
    const to = Math.min(extent.to, Math.max(extent.from + width, cursor + (now - cursor < width / 2 ? width : width / 2)));
    send({ from: to - width, to });
  };
  const closeHelp = () => {
    setHelp(false);
    try {
      localStorage.setItem("timeline.helpSeen", "1");
    } catch {
      /* this session only */
    }
  };
  const rewindTo = (s: number) => {
    setCursor(Math.min(now, s));
    setTab("rewind");
  };

  if (error && !events) return <div className="rounded-card border border-line bg-surface p-6 text-center text-[0.8125rem] text-muted">{t("timeline.error")}</div>;
  if (!events || !stats)
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-[0.8125rem] text-muted">
        <Loader2 size={16} className="animate-spin" />
        {t("timeline.loading")}
      </div>
    );

  // Toolbar buttons: raised like any button; a turned-on one takes the accent's tint, not a frame.
  const tool = (on: boolean) => `btn-raised flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[0.75rem] transition-colors ${on ? "bg-accent/15 text-fg [&>svg]:text-accent" : "bg-raised/60 text-muted hover:bg-raised hover:text-fg"}`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 pb-6" data-testid="timeline-page">
      <div className="flex justify-end">
        <div className="segmented flex rounded-lg p-0.5 text-[0.75rem]" data-testid="timeline-mode">
          {(["simple", "technical"] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className={`rounded-md px-3 py-1 ${mode === m ? "is-on text-fg" : "text-muted hover:text-fg"}`}>
              {t(`timeline.mode.${m}`)}
            </button>
          ))}
        </div>
      </div>
      {mode === "simple" ? (
        <TimelineSimple stats={stats} events={events} />
      ) : (
      <>
      <div>
        {/* One segmented bar, as on both systems; what the chosen part is for stands under it. */}
        <div className="flex gap-0.5 rounded-xl p-1" role="tablist">
          {SECTIONS.map(([k, Icon]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`relative flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-[0.8125rem] transition-colors ${tab === k ? "font-medium text-fg" : "text-muted hover:text-fg"}`} data-testid={`timeline-tab-${k}`}>
              {tab === k && <motion.span layoutId="timeline-tab" className="absolute inset-0 rounded-lg" transition={{ type: "spring", stiffness: 420, damping: 36 }} />}
              <Icon size={16} className={`relative shrink-0 ${tab === k ? "text-accent" : ""}`} />
              <span className="relative min-w-0 truncate whitespace-nowrap">{t(`timeline.tab.${k}`)}</span>
            </button>
          ))}
        </div>
        <p className="mt-1.5 px-1 text-[0.6875rem] text-muted" data-testid="timeline-tab-hint">{t(`timeline.tabHint.${tab}`)}</p>
      </div>

      {tab === "compare" ? (
        <Compare events={events} stats={stats} now={now} />
      ) : tab === "rewind" ? (
        <Rewind at={cursor} onAt={setCursor} extent={extent} events={events} stats={stats} present={present} now={now} />
      ) : tab === "connections" ? (
        <Connections all={events} start={problem} />
      ) : tab === "snapshots" ? (
        <Snapshots present={present} onChange={load} />
      ) : tab === "memory" ? (
        <Memory
          events={events}
          stats={stats}
          now={now}
          onReload={() => {
            setPicked(null);
            load();
          }}
          onPick={(e) => {
            setTab("line");
            focus(e);
          }}
        />
      ) : (
        <>
          {help && (
            <div className="rounded-card border border-line bg-surface px-5 py-4" data-testid="timeline-help-card">
              <div className="flex items-start gap-4">
                <p className="flex-1 text-[0.8125rem] leading-relaxed">{t("timeline.help.lead")}</p>
                <button onClick={closeHelp} className="shrink-0 text-[0.75rem] font-medium text-accent">
                  {t("timeline.help.ok")}
                </button>
              </div>
              <ul className="mt-3 grid gap-2 text-[0.75rem] text-muted sm:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    [Move, "drag"],
                    [ZoomIn, "zoom"],
                    [MousePointerClick, "click"],
                    [Spline, "links"],
                  ] as const
                ).map(([Icon, k]) => (
                  <li key={k} className="flex gap-2">
                    <Icon size={15} className="mt-0.5 shrink-0 text-accent" />
                    {t(`timeline.help.${k}`)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <section className="rounded-card border border-line bg-surface p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <button
                onClick={() => {
                  cancelAnimationFrame(glide.current);
                  if (!playing && (cursor >= view.to - (view.to - view.from) / 100 || cursor < view.from)) setCursor(view.from);
                  setPicked(null);
                  setPlaying(!playing);
                }}
                className="btn-lit flex h-8 items-center gap-2 rounded-lg bg-accent px-3 text-[0.75rem] font-semibold text-bg hover:bg-accent-hover"
                data-testid="timeline-play"
              >
                {playing ? <Pause size={13} /> : <Play size={13} />}
                {t(playing ? "timeline.stop" : "timeline.play")}
              </button>
              <div className="segmented flex rounded-lg p-0.5 text-[0.75rem]">
                {PRESETS.map(([k, w]) => (
                  <button key={k} onClick={() => preset(w)} className={`rounded-md px-2.5 py-1 ${Math.abs(view.to - view.from - w) < 60 ? "is-on text-fg" : "text-muted hover:text-fg"}`} data-testid={`timeline-${k}`}>
                    {t(`timeline.preset.${k}`)}
                  </button>
                ))}
                <button onClick={() => send(extent)} className={`rounded-md px-2.5 py-1 ${Math.abs(view.from - extent.from) < 60 ? "is-on text-fg" : "text-muted hover:text-fg"}`} data-testid="timeline-all">
                  {t("timeline.preset.all")}
                </button>
              </div>
              <button
                onClick={() => {
                  const w = view.to - view.from;
                  setPicked(null);
                  setPlaying(false);
                  send({ from: now - w, to: now }, now);
                }}
                className={tool(false)}
                data-testid="timeline-now"
              >
                <Crosshair size={13} />
                {t("timeline.toNow")}
              </button>
              <button
                onClick={() => {
                  setChoosing(!choosing);
                  if (span) setSpan(null);
                }}
                aria-pressed={choosing || !!span}
                className={tool(choosing || !!span)}
                title={t("timeline.spanHint")}
                data-testid="timeline-interval"
              >
                <TextSelect size={13} />
                {t("timeline.interval")}
              </button>
              <button onClick={() => setLinks(!links)} aria-pressed={links} className={tool(links)} title={t("timeline.linksHint")} data-testid="timeline-links">
                <Spline size={13} />
                {t("timeline.links")}
              </button>
              <span className={`ml-auto flex items-center gap-1.5 text-[0.6875rem] ${stats.paused ? "text-warn" : "text-muted"}`} title={t("timeline.recordHint")}>
                <Radio size={13} className={stats.paused ? "" : "text-safe"} />
                {stats.paused ? t("timeline.paused") : t("timeline.recording", { size: fmt.bytes(stats.bytes) })}
              </span>
              <button onClick={() => (help ? closeHelp() : setHelp(true))} aria-expanded={help} title={t("timeline.help.title")} aria-label={t("timeline.help.title")} className="flex h-8 w-8 items-center justify-center rounded-lg border border-line text-muted hover:bg-raised hover:text-fg" data-testid="timeline-help">
                <CircleHelp size={15} />
              </button>
            </div>
            <Board
              view={view}
              extent={extent}
              onView={(v) => {
                cancelAnimationFrame(glide.current);
                setPlaying(false);
                setView(v);
              }}
              cursor={cursor}
              onCursor={(c) => {
                setPlaying(false);
                setCursor(c);
              }}
              readings={readings}
              step={step}
              events={shown}
              picked={picked}
              onPick={(e) => {
                setRun(null);
                setPicked(e);
              }}
              runs={runs}
              run={run}
              onRun={(r) => {
                setPicked(null);
                setRun(r);
              }}
              span={span}
              onSpan={setSpan}
              choosing={choosing}
              tracks={tracks}
              lanes={lanes}
              onTrack={(id: TrackId) => {
                const next = toggle(tracks, id);
                setTracks(next);
                remember("timeline.tracksOff", TRACK_IDS, next);
              }}
              onLane={(id: LaneId) => {
                const next = toggle(lanes, id);
                setLanes(next);
                remember("timeline.lanesOff", LANE_IDS, next);
              }}
              at={at}
              links={links}
              playing={playing}
            />
            <div className="mt-3">
              <Overview
                extent={extent}
                view={view}
                onView={(v) => {
                  cancelAnimationFrame(glide.current);
                  setView(v);
                }}
                events={shown}
              />
            </div>
          </section>

          {span && span.to - span.from > 30 && (
            <Story
              from={span.from}
              to={span.to}
              events={events}
              runs={runs}
              readings={readings}
              onCursor={setCursor}
              onEvent={(e) => {
                setRun(null);
                setPicked(e);
              }}
              onRun={(r) => {
                setPicked(null);
                setRun(r);
              }}
              onClose={() => {
                setSpan(null);
                setChoosing(false);
              }}
            />
          )}

          <div className="grid items-start gap-4 lg:grid-cols-2">
            {run && !picked ? (
              <RunCard r={run} at={Math.min(Math.max(Math.floor(cursor / 60) * 60, run.start), run.end)} all={events} onPick={focus} onRewind={rewindTo} />
            ) : picked ? (
              <EventCard
                e={picked}
                all={events}
                onPick={focus}
                onRewind={rewindTo}
                onConnections={(e) => {
                  setProblem(e);
                  setTab("connections");
                }}
              />
            ) : (
              <MomentCard cursor={cursor} at={at} events={shown} now={now} recordedFrom={stats.firstReading} onPick={focus} onRewind={rewindTo} />
            )}
            <EventList events={inView} picked={picked} cursor={cursor} onPick={focus} />
          </div>
        </>
      )}
      </>
      )}
    </div>
  );
}
