import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Bug, Clock, Dog, Eye, Radar, Zap, type LucideIcon } from "lucide-react";
import { Switch } from "../../components/ui";
import { go } from "../../lib/app";
import { useEye } from "../../lib/eye";

interface State {
  nerve: { alive: boolean; watches: string[]; signals: number } | null;
  guard: { running: boolean; on: boolean; auto: boolean; elevated: boolean } | null;
  canary: { on: boolean; files: string[] } | null;
  watchdog: boolean | null;
  recording: boolean | null;
}

/**
 * DelphEye's protection as modules, like implants in slots: what each one listens to, what it may do, what
 * rights it needs, whether it works right now, and a switch where switching makes sense.
 */
export function ModulesPanel({ bare = false }: { bare?: boolean }) {
  const { t } = useTranslation();
  const eyeMode = useEye((s) => s.settings.mode);
  const [s, setS] = useState<State>({ nerve: null, guard: null, canary: null, watchdog: null, recording: null });
  const load = () =>
    Promise.all([
      invoke<State["nerve"]>("security_guard_status").catch(() => null),
      invoke<State["guard"]>("security_guard").catch(() => null),
      invoke<State["canary"]>("security_canary").catch(() => null),
      invoke<boolean>("security_watchdog").catch(() => null),
      invoke<{ paused: boolean }>("timeline_stats").then((x) => (x ? !x.paused : null)).catch(() => null),
    ]).then(([nerve, guard, canary, watchdog, recording]) => setS({ nerve, guard, canary, watchdog, recording }));
  useEffect(() => {
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
  }, []);

  const items: { id: string; icon: LucideIcon; working: boolean | null; detail?: string; toggle?: { on: boolean; set: (on: boolean) => void }; open?: () => void }[] = [
    { id: "reflex", icon: Zap, working: s.nerve?.alive ?? null, detail: s.nerve ? t("security.modules.reflexDetail", { watches: s.nerve.watches.length, signals: s.nerve.signals }) : undefined },
    { id: "guard", icon: Radar, working: s.guard ? s.guard.running && s.guard.on : null, toggle: s.guard ? { on: s.guard.auto, set: (on) => invoke("security_guard_auto", { on }).then(load) } : undefined, open: s.guard && !s.guard.on ? () => go("watcher") : undefined },
    { id: "canary", icon: Bug, working: s.canary?.on ?? null, detail: s.canary?.on ? t("security.modules.canaryDetail", { n: s.canary.files.length }) : undefined, toggle: s.canary ? { on: s.canary.on, set: (on) => invoke("security_canary_set", { on }).then(load) } : undefined },
    { id: "watchdog", icon: Dog, working: s.watchdog, toggle: s.watchdog !== null ? { on: s.watchdog, set: (on) => invoke("security_watchdog_set", { on }).then(load) } : undefined },
    { id: "timemachine", icon: Clock, working: s.recording, open: () => go("timeline") },
    { id: "eye", icon: Eye, working: true, detail: t(`eye.set.${eyeMode}`) },
  ];

  return (
    <section className="rounded-card border border-line bg-surface p-5" data-testid="modules-panel">
      <h2 className="text-[0.9375rem] font-semibold">{t("security.modules.title")}</h2>
      {!bare && <p className="mt-1 max-w-[80ch] text-[0.75rem] leading-relaxed text-muted">{t("security.modules.lead")}</p>}
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {items.map((m) => {
          const I = m.icon;
          const state = m.working === null ? "unknown" : m.working ? "on" : "off";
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
                {m.toggle && <Switch on={m.toggle.on} onChange={() => m.toggle!.set(!m.toggle!.on)} label={t(`security.map.module.${m.id}`)} />}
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
  );
}
