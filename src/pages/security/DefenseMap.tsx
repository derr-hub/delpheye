import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Ban, Cpu, FolderLock, Globe, KeyRound, Play, Rocket, ShieldCheck, Wifi, type LucideIcon } from "lucide-react";
import type { ScanReport, Section } from "../../lib/security";

/**
 * The line of defense: the way an attack would have to go, from the internet to your files — network, sign-in
 * and rights, program start, Windows' core, your files. Each stage says in one sentence what it stops and how
 * it holds; the weakest things come first. Live above it: what is happening now — calm, or an attack on a stage
 * and what DelphEye did about it — and how program starts are seen.
 */

type State = "ok" | "weak" | "bad" | "unknown";
type StageId = "network" | "signin" | "execution" | "core" | "data";
interface Barrier {
  id: string;
  state: State;
  section: Section;
  note?: string;
}
interface Stage {
  id: StageId;
  icon: LucideIcon;
  barriers: Barrier[];
  /** DelphEye's modules that stand on this stage live. */
  live: string[];
}

const COLOR: Record<State, string> = { ok: "var(--color-safe)", weak: "var(--color-warn)", bad: "var(--color-risk)", unknown: "var(--color-muted)" };
const RANK: Record<State, number> = { bad: 0, weak: 1, unknown: 2, ok: 3 };
/** What matters most for a home computer comes first among equals. */
const WEIGHT: Record<string, number> = { antivirus: 0, updates: 1, copies: 2, firewall: 3, uac: 4, autostart: 5, processes: 6, "controlled-folders": 7, rdp: 8, smb1: 9, ports: 10, proxy: 11, "router-dns": 12, hosts: 13 };
const still = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The stages and their barriers, judged from the scan. */
export function stages(r: ScanReport): Stage[] {
  const test = (id: string, list = r.hardening.tests): State => {
    const t = list.find((x) => x.id === id);
    return !t ? "unknown" : t.outcome === "pass" ? "ok" : t.outcome === "fail" ? "weak" : "unknown";
  };
  const worst = (states: State[]): State => (states.includes("bad") ? "bad" : states.includes("weak") ? "weak" : states.every((s) => s === "unknown") ? "unknown" : "ok");
  const byKinds = (kinds: string[]): State => {
    const f = r.findings.filter((x) => kinds.includes(x.kind) && x.severity !== "info");
    return f.some((x) => x.severity === "high") ? "bad" : f.length ? "weak" : "ok";
  };
  const count = (kinds: string[]) => r.findings.filter((x) => kinds.includes(x.kind) && x.severity !== "info").length;
  const ports: State = r.exposure.open.some((o) => o.risk === "high") ? "bad" : r.exposure.open.some((o) => o.risk === "medium") ? "weak" : "ok";
  const ext = r.extensions.filter((e) => e.enabled !== false);
  const PERSIST = ["ifeo-debugger", "silent-exit", "winlogon", "appinit", "appcert", "lsa-package", "wmi-subscription", "task-command", "run-command", "startup-file", "forced-extension", "policy-run", "legacy-load", "boot-execute", "verifier-dll", "service", "service-dll", "com-hijack", "accessibility-swap"];
  const PROC = ["masquerade", "double-extension", "odd-location", "running-command"];
  return [
    {
      id: "network",
      icon: Wifi,
      live: ["reflex", "guard", "watcher"],
      barriers: [
        { id: "firewall", section: "windows", state: test("firewall") },
        { id: "ports", section: "network", state: ports, note: r.exposure.open.length ? String(r.exposure.open.length) : undefined },
        { id: "rdp", section: "windows", state: test("rdp") },
        { id: "smb1", section: "windows", state: test("smb1") },
        { id: "net-place", section: "network", state: r.exposure.publicNetworks.length ? "weak" : "ok", note: r.exposure.publicNetworks[0] },
        { id: "router-dns", section: "tamper", state: byKinds(["router-dns", "dns", "dns-policy"]) },
        { id: "proxy", section: "tamper", state: byKinds(["proxy", "winhttp-proxy", "env-proxy", "browser-proxy-policy"]) },
        { id: "hosts", section: "tamper", state: byKinds(["hosts", "root-cert"]) },
      ],
    },
    {
      id: "signin",
      icon: KeyRound,
      live: [],
      barriers: [
        { id: "uac", section: "windows", state: test("uac") },
        { id: "smartscreen", section: "windows", state: test("smartscreen") },
        { id: "autologon", section: "windows", state: test("autologon") },
        { id: "passwords", section: "passwords", state: "unknown" },
      ],
    },
    {
      id: "execution",
      icon: Rocket,
      live: ["reflex", "guard", "watchdog"],
      barriers: [
        { id: "antivirus", section: "windows", state: worst([test("antivirus"), test("antivirus-updates")]) },
        { id: "autostart", section: "threats", state: byKinds(PERSIST), note: count(PERSIST) ? String(count(PERSIST)) : undefined },
        { id: "processes", section: "threats", state: byKinds(PROC), note: count(PROC) ? String(count(PROC)) : undefined },
        { id: "extensions", section: "browser", state: ext.some((e) => e.risk === "high") ? "weak" : "ok", note: String(ext.length) },
      ],
    },
    {
      id: "core",
      icon: Cpu,
      live: ["timemachine"],
      barriers: [
        { id: "updates", section: "windows", state: worst([test("updates"), byKinds(["updates-off", "defender-off", "defender-exclusion"])]) },
        { id: "core-isolation", section: "windows", state: worst([test("core-isolation"), test("lsa-protection")]) },
        { id: "secure-boot", section: "windows", state: test("secure-boot") },
        { id: "tpm", section: "windows", state: test("tpm") },
      ],
    },
    {
      id: "data",
      icon: FolderLock,
      live: ["timemachine"],
      barriers: [
        { id: "copies", section: "backup", state: worst([test("cloud-folders", r.backup.tests), test("file-history", r.backup.tests), test("system-protection", r.backup.tests)]) },
        { id: "controlled-folders", section: "backup", state: test("controlled-folders", r.backup.tests) },
        { id: "encryption", section: "windows", state: test("encryption") },
      ],
    },
  ];
}

const stageState = (s: Stage): State => {
  const st = s.barriers.map((b) => b.state);
  return st.includes("bad") ? "bad" : st.includes("weak") ? "weak" : st.every((x) => x === "unknown") ? "unknown" : "ok";
};

interface GuardAction {
  id: number;
  at: number;
  undone: boolean;
  details: { action: string; name?: string; reason?: string };
}
interface Held {
  pid: number;
  name: string;
}
/** Where on the line each of the guard's actions happened. */
const STAGE_OF: Record<string, StageId> = { autostart: "execution", pause: "execution", restarted: "execution", proxy: "network", block: "network" };

/** An event on the line: one of the guard's actions, or a practice shot (negative id). */
interface Hit {
  id: number;
  at: number;
  stage: StageId;
  action: string;
  name: string;
  undone: boolean;
}

export function DefenseMap({ report, onOpen }: { report: ScanReport; onOpen: (s: Section) => void }) {
  const { t, i18n } = useTranslation();
  const list = useMemo(() => stages(report), [report]);
  const [hits, setHits] = useState<Hit[]>([]);
  const [held, setHeld] = useState<Held[]>([]);
  const [starts, setStarts] = useState<string>("off");
  const [open, setOpen] = useState<StageId>(() => [...list].sort((a, b) => RANK[stageState(a)] - RANK[stageState(b)])[0]?.id ?? "execution");
  /** A shot running along the line to the stage it was stopped at. */
  const [shot, setShot] = useState<{ key: number; stage: StageId } | null>(null);
  const known = useRef<Set<number> | null>(null);
  const practice = useRef(-1);

  const fly = (stage: StageId) => {
    if (still()) return;
    setShot({ key: Date.now(), stage });
    window.setTimeout(() => setShot(null), 2600);
  };

  useEffect(() => {
    const load = () => {
      invoke<{ recent: GuardAction[]; held: Held[] }>("security_guard")
        .then((v) => {
          const day = Date.now() / 1000 - 86_400;
          const fresh: Hit[] = v.recent
            .filter((a) => a.at >= day && STAGE_OF[a.details.action])
            .map((a) => ({ id: a.id, at: a.at, stage: STAGE_OF[a.details.action], action: a.details.action, name: a.details.name ?? "", undone: a.undone }));
          if (known.current === null) known.current = new Set(fresh.map((h) => h.id));
          else {
            const added = fresh.filter((h) => !known.current!.has(h.id));
            added.forEach((h) => known.current!.add(h.id));
            if (added[0]) fly(added[0].stage);
          }
          setHits((h) => [...fresh, ...h.filter((x) => x.id < 0)]);
          setHeld(v.held ?? []);
        })
        .catch(() => {});
      invoke<{ starts: string }>("security_guard_status")
        .then((s) => setStarts(s.starts))
        .catch(() => {});
    };
    load();
    // Live: every two seconds while the map is open.
    const id = window.setInterval(load, 2000);
    return () => window.clearInterval(id);
  }, []);

  /** A practice shot: shows how a stopped attack looks; nothing happens to the system. */
  const demo = () => {
    const stage: StageId = (["network", "execution"] as const)[Math.floor(Math.random() * 2)];
    const hit: Hit = { id: practice.current--, at: Date.now() / 1000, stage, action: stage === "network" ? "proxy" : "pause", name: t("security.map.demoWhat"), undone: false };
    setHits((h) => [hit, ...h]);
    fly(stage);
    window.setTimeout(() => setHits((h) => h.filter((x) => x.id !== hit.id)), 12000);
  };

  // An incident is anything stopped in the last ten minutes and not taken back.
  const now = Date.now() / 1000;
  const incident = hits.filter((h) => !h.undone && now - h.at < 600).sort((a, b) => b.at - a.at)[0] ?? null;
  const today = hits.filter((h) => h.id > 0).length;
  const time = (s: number) => new Date(s * 1000).toLocaleTimeString(i18n.language.startsWith("en") ? "en-GB" : "uk-UA", { hour: "2-digit", minute: "2-digit" });
  const important = list
    .flatMap((s) => s.barriers.filter((b) => b.state === "bad" || b.state === "weak").map((b) => ({ ...b, stage: s.id })))
    .sort((a, b) => RANK[a.state] - RANK[b.state] || (WEIGHT[a.id] ?? 50) - (WEIGHT[b.id] ?? 50))
    .slice(0, 4);
  const index = (id: StageId) => list.findIndex((s) => s.id === id);
  // Centres along the line: the internet, then the five stages, in equal columns.
  const centre = (i: number) => `${((i + 0.5) / (list.length + 1)) * 100}%`;
  const opened = list.find((s) => s.id === open) ?? list[0];

  return (
    <div className="rounded-card border border-line bg-surface" data-testid="defense-map">
      {/* Now: calm, or what is happening and what was done. */}
      <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-5 py-3 ${incident ? "border-risk/40 bg-[color-mix(in_srgb,var(--color-risk)_8%,var(--color-surface))]" : "border-line/60"}`} data-testid="defense-now" role="status">
        {incident ? (
          <>
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-risk opacity-60 motion-reduce:hidden" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-risk" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold">{t("security.map.now.attack", { stage: t(`security.map.stage.${incident.stage}.name`), time: time(incident.at) })}</div>
              <ol className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] text-muted">
                <li>{t("security.map.now.seen", { what: incident.name || t(`security.map.now.kind.${incident.action}`) })}</li>
                <li aria-hidden>→</li>
                <li className="text-fg">{t(`security.map.now.did.${incident.action}`)}</li>
                <li aria-hidden>→</li>
                <li>{t(held.length && incident.action === "pause" ? "security.map.now.choiceHeld" : "security.map.now.choiceUndo")}</li>
              </ol>
            </div>
            <button onClick={() => document.querySelector("[data-testid=guard-card]")?.scrollIntoView({ behavior: "smooth", block: "start" })} className="rounded-md border border-line px-2.5 py-1 text-[0.75rem] hover:bg-raised">
              {t("security.map.now.open")}
            </button>
          </>
        ) : (
          <>
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-safe" />
            <div className="min-w-0 flex-1 text-[0.8125rem]">
              <span className="font-semibold">{t("security.map.now.calm")}</span>{" "}
              <span className="text-muted">{today ? t("security.map.now.today", { count: today }) : t("security.map.now.quietDay")}</span>
            </div>
          </>
        )}
        <span className="text-[0.6875rem] text-muted" title={t(`security.map.now.startsWhy.${starts === "listening" ? "on" : "off"}`)}>
          {t(starts === "listening" ? "security.map.now.instant" : "security.map.now.polling")}
        </span>
      </div>

      {/* The line itself. */}
      <div className="overflow-x-auto">
        <div className="relative min-w-[46rem] px-3 pb-3 pt-5">
          <div className="absolute left-[8%] right-[8%] top-[2.65rem] h-[2px] bg-line" aria-hidden />
          {shot && (
            <span
              key={shot.key}
              className="siege-dot absolute top-[2.65rem] z-20 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-risk"
              style={{ ["--from" as string]: centre(0), ["--to" as string]: centre(index(shot.stage) + 1) }}
              aria-hidden
            />
          )}
          <div className="relative z-10 grid" style={{ gridTemplateColumns: `repeat(${list.length + 1}, minmax(0, 1fr))` }}>
            <div className="flex flex-col items-center gap-1.5 px-1 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-full border border-line bg-raised text-muted">
                <Globe size={20} />
              </span>
              <span className="text-[0.75rem] font-medium">{t("security.map.internet")}</span>
              <span className="text-[0.6875rem] leading-snug text-muted">{t("security.map.internetSub")}</span>
            </div>
            {list.map((s) => {
              const st = stageState(s);
              const I = s.icon;
              const struck = incident?.stage === s.id || shot?.stage === s.id;
              const weakest = s.barriers.filter((b) => b.state === "bad" || b.state === "weak").sort((a, b) => RANK[a.state] - RANK[b.state])[0];
              return (
                <button
                  key={s.id}
                  onClick={() => setOpen(s.id)}
                  aria-pressed={open === s.id}
                  className={`group flex flex-col items-center gap-1.5 rounded-xl px-1.5 pb-2 text-center transition-colors ${open === s.id ? "bg-raised/70" : "hover:bg-raised/40"}`}
                  data-stage={s.id}
                >
                  <span
                    className={`relative flex h-11 w-11 items-center justify-center rounded-full border-2 bg-surface ${struck ? "siege-shield" : ""}`}
                    style={{ borderColor: COLOR[st], color: COLOR[st] }}
                  >
                    <I size={19} />
                    {struck && <Ban size={14} className="absolute -right-1 -top-1 rounded-full bg-surface text-risk" />}
                  </span>
                  <span className="text-[0.8125rem] font-semibold leading-tight">{t(`security.map.stage.${s.id}.name`)}</span>
                  <span className="text-[0.6875rem] leading-snug text-muted">{t(`security.map.stage.${s.id}.what`)}</span>
                  <span className="text-[0.6875rem] font-medium" style={{ color: COLOR[st] }}>
                    {weakest ? t("security.map.weakAt", { what: t(`security.map.barrier.${weakest.id}`) }) : t(`security.map.stageState.${st}`)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="grid gap-4 border-t border-line/60 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
        {/* The opened stage: its barriers, who stands on it live. */}
        <section data-testid="stage-detail">
          <h3 className="text-[0.8125rem] font-semibold">{t(`security.map.stage.${opened.id}.name`)}</h3>
          <p className="mt-0.5 text-[0.75rem] leading-relaxed text-muted">{t(`security.map.stage.${opened.id}.why`)}</p>
          <ul className="mt-2.5 grid gap-1.5">
            {[...opened.barriers]
              .sort((a, b) => RANK[a.state] - RANK[b.state])
              .map((b) => (
                <li key={b.id}>
                  <button onClick={() => onOpen(b.section)} className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-raised/40 px-3 py-2 text-left text-[0.75rem] hover:border-accent/40" data-barrier={b.id}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR[b.state] }} />
                    <span className="min-w-0 flex-1">{t(`security.map.barrier.${b.id}`)}</span>
                    {b.note && <span className="num text-[0.6875rem] text-muted">{b.note}</span>}
                    <span className="text-[0.6875rem]" style={{ color: COLOR[b.state] }}>
                      {t(`security.map.state.${b.state}`)}
                    </span>
                  </button>
                </li>
              ))}
          </ul>
          {opened.live.length > 0 && (
            <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[0.6875rem] text-muted">
              <ShieldCheck size={13} className="text-accent" />
              {t("security.map.liveHere")}
              {opened.live.map((m) => (
                <span key={m} className="rounded-full bg-accent/10 px-2 py-0.5 text-accent" title={t(`security.map.moduleWhy.${m}`)}>
                  {t(`security.map.module.${m}`)}
                </span>
              ))}
            </p>
          )}
        </section>

        {/* What matters most now, across the whole line. */}
        <section data-testid="defense-important">
          <h3 className="text-[0.8125rem] font-semibold">{t("security.map.important")}</h3>
          {important.length ? (
            <ul className="mt-2.5 grid gap-1.5">
              {important.map((b) => (
                <li key={b.id} className="flex items-center gap-2.5 rounded-lg border border-line bg-raised/40 px-3 py-2 text-[0.75rem]">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR[b.state] }} />
                  <span className="min-w-0 flex-1">
                    {t(`security.map.barrier.${b.id}`)}
                    <span className="block text-[0.6875rem] text-muted">{t(`security.map.stage.${b.stage}.name`)}</span>
                  </span>
                  <button onClick={() => onOpen(b.section)} className="shrink-0 rounded-md px-2 py-1 text-[0.6875rem] text-accent hover:bg-accent/10">
                    {t("security.map.whatToDo")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[0.75rem] text-muted">{t("security.map.importantNone")}</p>
          )}
        </section>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line/60 px-5 py-2.5 text-[0.6875rem] text-muted">
        {(["ok", "weak", "bad", "unknown"] as State[]).map((s) => (
          <span key={s} className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: COLOR[s] }} />
            {t(`security.map.state.${s}`)}
          </span>
        ))}
        <button onClick={demo} className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 text-accent hover:bg-accent/10" title={t("security.map.demoHint")} data-testid="siege-demo">
          <Play size={11} />
          {t("security.map.demo")}
        </button>
      </div>
    </div>
  );
}
