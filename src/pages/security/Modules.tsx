import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { BellRing, Bug, Clock, Dog, Eye, PackageCheck, Radar, Zap, type LucideIcon } from "lucide-react";
import { Switch } from "../../components/ui";
import { go } from "../../lib/app";
import { useEye } from "../../lib/eye";

interface State {
  nerve: { alive: boolean; watches: string[]; signals: number } | null;
  guard: { running: boolean; on: boolean; auto: boolean; elevated: boolean } | null;
  canary: { on: boolean; files: string[] } | null;
  watchdog: boolean | null;
  recording: boolean | null;
  watcher: boolean | null;
  updates: { ready: boolean; auto: boolean } | null;
}

/**
 * DelphEye's modules: what each one listens to, what it may do, what rights it needs and whether it works.
 * They work as one system, so the core has no off switch; only real choices are offered — whether the Guard
 * acts by itself, the optional traps, and for the rest a way to their own page.
 */
/** The modules by what they are for. */
const GROUPS: { id: "protection" | "memory" | "helpers"; ids: string[] }[] = [
  { id: "protection", ids: ["reflex", "guard", "watchdog", "canary"] },
  { id: "memory", ids: ["timemachine", "watcher"] },
  { id: "helpers", ids: ["eye", "updates"] },
];

/** `only` shows one group (Protection shows its own); without it, all three. */
export function ModulesPanel({ only }: { only?: "protection" | "memory" | "helpers" }) {
  const { t } = useTranslation();
  const eyeMode = useEye((s) => s.settings.mode);
  const [s, setS] = useState<State>({ nerve: null, guard: null, canary: null, watchdog: null, recording: null, watcher: null, updates: null });
  const load = () =>
    Promise.all([
      invoke<State["nerve"]>("security_guard_status").catch(() => null),
      invoke<State["guard"]>("security_guard").catch(() => null),
      invoke<State["canary"]>("security_canary").catch(() => null),
      invoke<boolean>("security_watchdog").catch(() => null),
      invoke<{ paused: boolean }>("timeline_stats").then((x) => (x ? !x.paused : null)).catch(() => null),
      invoke<{ enabled: boolean }>("watcher_settings").then((x) => x.enabled).catch(() => null),
      invoke<{ ready: boolean; auto: boolean }>("updates_auto").catch(() => null),
    ]).then(([nerve, guard, canary, watchdog, recording, watcher, updates]) => setS({ nerve, guard, canary, watchdog, recording, watcher, updates }));
  useEffect(() => {
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
  }, []);

  const items: { id: string; icon: LucideIcon; working: boolean | null; optional?: boolean; detail?: string; toggle?: { on: boolean; set: (on: boolean) => void; label: string }; open?: () => void }[] = [
    { id: "reflex", icon: Zap, working: s.nerve?.alive ?? null, detail: s.nerve ? t("security.modules.reflexDetail", { watches: s.nerve.watches.length, signals: s.nerve.signals }) : undefined },
    { id: "guard", icon: Radar, working: s.guard ? s.guard.running && s.guard.on : null, toggle: s.guard ? { on: s.guard.auto, set: (on) => invoke("security_guard_auto", { on }).then(load), label: t("security.modules.actsSelf") } : undefined, open: s.guard && !s.guard.on ? () => go("watcher") : undefined },
    { id: "watchdog", icon: Dog, working: s.watchdog },
    { id: "watcher", icon: BellRing, working: s.watcher, open: () => go("watcher") },
    { id: "timemachine", icon: Clock, working: s.recording, open: () => go("timeline") },
    { id: "eye", icon: Eye, working: true, detail: t(`eye.set.${eyeMode}`) },
    { id: "updates", icon: PackageCheck, working: true, detail: s.updates ? t(s.updates.auto ? "security.modules.updatesAuto" : "security.modules.updatesManual") : undefined, open: () => go("updates") },
    { id: "canary", icon: Bug, optional: true, working: s.canary?.on ?? null, detail: s.canary?.on ? t("security.modules.canaryDetail", { n: s.canary.files.length }) : undefined, toggle: s.canary ? { on: s.canary.on, set: (on) => invoke("security_canary_set", { on }).then(load), label: t("security.modules.turnOn") } : undefined },
  ];

  return (
    <>
    {GROUPS.filter((g) => !only || g.id === only).map((g) => (
    <section key={g.id} className="rounded-card border border-line bg-surface p-5" data-testid={g.id === "protection" ? "modules-panel" : `modules-${g.id}`}>
      <h2 className="text-[0.9375rem] font-semibold">{t(`security.modules.group.${g.id}.title`)}</h2>
      <p className="mt-1 max-w-[80ch] text-[0.75rem] leading-relaxed text-muted">{t(`security.modules.group.${g.id}.lead`)}</p>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {g.ids.map((id) => items.find((m) => m.id === id)!).map((m) => {
          const I = m.icon;
          const state = m.working === null ? "unknown" : m.working ? "on" : m.optional ? "optional" : "off";
          return (
            <div key={m.id} className="flex flex-col gap-2 rounded-xl border border-line bg-raised/40 p-4" data-testid={`module-${m.id}`}>
              <div className="flex items-center gap-2.5">
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${state === "on" ? "bg-safe/12 text-safe" : "bg-raised text-muted"}`}>
                  <I size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[0.8125rem] font-semibold">{t(`security.map.module.${m.id}`)}</div>
                  <div className={`text-[0.6875rem] ${state === "on" ? "text-safe" : "text-muted"}`}>{t(`security.modules.state.${state}`)}</div>
                </div>
                {m.toggle && (
                  <label className="flex items-center gap-2 text-[0.6875rem] text-muted">
                    {m.toggle.label}
                    <Switch on={m.toggle.on} onChange={() => m.toggle!.set(!m.toggle!.on)} label={`${t(`security.map.module.${m.id}`)}: ${m.toggle.label}`} />
                  </label>
                )}
              </div>
              <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-[0.6875rem] leading-snug">
                {(["listens", "does", "needs"] as const).map((k) => (
                  <div key={k} className="contents">
                    <dt className="text-muted">{t(`security.modules.${k}`)}</dt>
                    <dd>{t(`security.modules.m.${m.id}.${k}`)}</dd>
                  </div>
                ))}
              </dl>
              {m.detail && <div className="text-[0.6875rem] text-muted">{m.detail}</div>}
              {m.open && (
                <button onClick={m.open} className="self-start text-[0.6875rem] text-accent hover:underline">
                  {t("security.modules.open")}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
    ))}
    </>
  );
}
