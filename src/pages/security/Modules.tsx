import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { BellRing, Clock, Dog, Eye, FileLock2, Network, PackageCheck, Radar, Usb, Zap, type LucideIcon } from "lucide-react";
import { Switch } from "../../components/ui";
import { go } from "../../lib/app";
import { useEye } from "../../lib/eye";

interface State {
  nerve: { alive: boolean; watches: string[]; signals: number } | null;
  guard: { running: boolean; on: boolean; auto: boolean; elevated: boolean } | null;
  watchdog: boolean | null;
  recording: boolean | null;
  watcher: boolean | null;
  updates: { ready: boolean; auto: boolean } | null;
  live: { elevated: boolean; net: string; libraries: boolean; ransom: number; usb: boolean } | null;
  settings: Record<string, string>;
}

/**
 * DelphEye's modules: what each one listens to, what it may do, what rights it needs and whether it works.
 * They work as one system, so the core has no off switch; only real choices are offered — whether the Guard
 * acts by itself, and for the rest a way to their own page.
 */
/** The modules by what they are for. */
const GROUPS: { id: "protection" | "memory" | "helpers"; ids: string[] }[] = [
  { id: "protection", ids: ["reflex", "guard", "watchdog", "ransom", "usb", "netwatch"] },
  { id: "memory", ids: ["timemachine", "watcher"] },
  { id: "helpers", ids: ["eye", "updates"] },
];

/** `only` shows one group (Protection shows its own); without it, all three. */
export function ModulesPanel({ only }: { only?: "protection" | "memory" | "helpers" }) {
  const { t } = useTranslation();
  const eyeMode = useEye((s) => s.settings.mode);
  const [s, setS] = useState<State>({ nerve: null, guard: null, watchdog: null, recording: null, watcher: null, updates: null, live: null, settings: {} });
  const load = () =>
    Promise.all([
      invoke<State["nerve"]>("security_guard_status").catch(() => null),
      invoke<State["guard"]>("security_guard").catch(() => null),
      invoke<boolean>("security_watchdog").catch(() => null),
      invoke<{ paused: boolean }>("timeline_stats").then((x) => (x ? !x.paused : null)).catch(() => null),
      invoke<{ enabled: boolean }>("watcher_settings").then((x) => x.enabled).catch(() => null),
      invoke<{ ready: boolean; auto: boolean }>("updates_auto").catch(() => null),
      invoke<State["live"]>("security_live").catch(() => null),
      invoke<{ key: string; value: string }[]>("settings_all")
        .then((l) => Object.fromEntries(l.map((x) => [x.key, x.value])))
        .catch(() => ({}) as Record<string, string>),
    ]).then(([nerve, guard, watchdog, recording, watcher, updates, live, settings]) => setS({ nerve, guard, watchdog, recording, watcher, updates, live, settings }));
  /** A shield's switch: the setting it lives in, flipped and read back. */
  const shield = (key: string) => ({ on: s.settings[key] !== "0", set: (on: boolean) => invoke("settings_set", { key, value: on ? "1" : "0" }).then(load), label: t("security.modules.on") });
  useEffect(() => {
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
  }, []);

  const items: { id: string; icon: LucideIcon; working: boolean | null; optional?: boolean; detail?: string; toggle?: { on: boolean; set: (on: boolean) => void; label: string }; open?: () => void }[] = [
    { id: "reflex", icon: Zap, working: s.nerve?.alive ?? null, detail: s.nerve ? t("security.modules.reflexDetail", { watches: s.nerve.watches.length, signals: s.nerve.signals }) : undefined },
    { id: "guard", icon: Radar, working: s.guard ? s.guard.running && s.guard.on : null, toggle: s.guard ? { on: s.guard.auto, set: (on) => invoke("security_guard_auto", { on }).then(load), label: t("security.modules.actsSelf") } : undefined, open: s.guard && !s.guard.on ? () => go("watcher") : undefined },
    { id: "watchdog", icon: Dog, working: s.watchdog },
    { id: "ransom", icon: FileLock2, working: s.live ? s.live.ransom > 0 && s.settings.shield_ransom !== "0" : null, toggle: shield("shield_ransom"), detail: s.live ? t("security.modules.ransomDetail", { n: s.live.ransom }) : undefined },
    { id: "usb", icon: Usb, working: s.live ? s.live.usb && s.settings.shield_usb !== "0" : null, toggle: shield("shield_usb") },
    {
      id: "netwatch",
      icon: Network,
      working: s.live ? s.live.net !== "off" && s.settings.shield_net !== "0" : null,
      toggle: shield("shield_net"),
      detail: s.live ? t(s.live.net === "events" ? "security.modules.netEvents" : "security.modules.netTable") + (s.live.libraries ? ` · ${t("security.modules.libsOn")}` : ` · ${t("security.modules.libsAdmin")}`) : undefined,
    },
    { id: "watcher", icon: BellRing, working: s.watcher, open: () => go("watcher") },
    { id: "timemachine", icon: Clock, working: s.recording, open: () => go("timeline") },
    { id: "eye", icon: Eye, working: true, detail: t(`eye.set.${eyeMode}`) },
    { id: "updates", icon: PackageCheck, working: true, detail: s.updates ? t(s.updates.auto ? "security.modules.updatesAuto" : "security.modules.updatesManual") : undefined, open: () => go("updates") },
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
