import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Ban, Bug, Globe, Pause, Play, Radar, RotateCcw, Rocket, ShieldOff, Undo2, WifiOff, X } from "lucide-react";
import { Switch } from "../../components/ui";
import { go } from "../../lib/app";

interface Held {
  pid: number;
  name: string;
  cmd: string;
  reason: string;
  at: number;
}
interface Action {
  id: number;
  at: number;
  undone: boolean;
  details: { action: "autostart" | "proxy" | "pause" | "resume" | "end" | "canary" | "block" | "restarted"; name?: string; value?: string; after?: { server: string; pac: string } };
}
interface View {
  running: boolean;
  on: boolean;
  auto: boolean;
  elevated: boolean;
  held: Held[];
  recent: Action[];
}

/**
 * The guard (security/guard.rs) as a card: whether it is watching, whether it may act by itself, the programs
 * it paused (resume or end), and what it did lately (each answer can be put back).
 */
export function GuardCard() {
  const { t, i18n } = useTranslation();
  const [v, setV] = useState<View | null>(null);
  const [blockErr, setBlockErr] = useState<string | null>(null);
  const load = () => invoke<View>("security_guard").then(setV).catch(() => {});
  useEffect(() => {
    load();
    const id = window.setInterval(load, 4000);
    return () => window.clearInterval(id);
  }, []);
  if (!v) return null;
  const time = (s: number) => new Date(s * 1000).toLocaleString(i18n.language.startsWith("uk") ? "uk-UA" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const watching = v.running && v.on;
  const icon = { autostart: Rocket, proxy: Globe, pause: Pause, resume: Play, end: Ban, canary: Bug, block: ShieldOff, restarted: RotateCcw } as const;
  return (
    <section className="min-w-0 rounded-card border border-line bg-surface p-5" data-testid="guard-card">
      <div className="flex flex-wrap items-start gap-3">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${watching ? "bg-safe/12 text-safe" : "bg-raised text-muted"}`}>
          <Radar size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[0.9375rem] font-semibold">{t("security.guard.title")}</h2>
            <span className={`rounded-full px-2 py-0.5 text-[0.6875rem] ${watching ? "bg-safe/12 text-safe" : "bg-raised text-muted"}`} data-testid="guard-status">
              {t(watching ? "security.guard.on" : v.on ? "security.guard.starting" : "security.guard.off")}
            </span>
          </div>
          <p className="mt-1 max-w-[80ch] text-[0.75rem] leading-relaxed text-muted">{t("security.guard.text")}</p>
          {!v.on && (
            <button onClick={() => go("watcher")} className="mt-1 text-[0.75rem] text-accent hover:underline">
              {t("security.guard.turnOn")}
            </button>
          )}
        </div>
        <label className="flex items-center gap-2.5 text-[0.75rem]">
          <span className="max-w-[13rem] text-right leading-snug text-muted">{t("security.guard.auto")}</span>
          <Switch
            on={v.auto}
            onChange={() => invoke("security_guard_auto", { on: !v.auto }).then(load)}
            label={t("security.guard.auto")}
          />
        </label>
      </div>

      {v.held.length > 0 && (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-2" data-testid="guard-held">
          {v.held.map((h) => (
            <div key={h.pid} className="flex flex-wrap items-center gap-3 rounded-xl border border-risk/30 bg-risk/[0.06] px-4 py-3">
              <Pause size={16} className="shrink-0 text-risk" />
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-medium">{t("security.guard.held", { name: h.name })}</div>
                <div className="num truncate text-[0.6875rem] text-muted" title={h.cmd}>
                  {h.cmd || `PID ${h.pid}`}
                </div>
                <div className="text-[0.6875rem] text-muted">{t(`security.reason.${h.reason}`, { defaultValue: t(`security.guard.why.${h.reason}`, { defaultValue: "" }) })}</div>
              </div>
              <button
                onClick={() =>
                  invoke("security_guard_block", { pid: h.pid })
                    .then(() => {
                      setBlockErr(null);
                      load();
                    })
                    .catch((e) => setBlockErr(String(e)))
                }
                title={v.elevated ? t("security.guard.blockHint") : t("security.guard.blockAdmin")}
                className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[0.75rem] hover:bg-raised"
              >
                <WifiOff size={13} />
                {t("security.guard.block")}
              </button>
              <button onClick={() => invoke("security_guard_release", { pid: h.pid, end: false }).then(load)} className="rounded-lg border border-line px-3 py-1.5 text-[0.75rem] hover:bg-raised">
                {t("security.guard.resume")}
              </button>
              <button onClick={() => invoke("security_guard_release", { pid: h.pid, end: true }).then(load)} className="flex items-center gap-1.5 rounded-lg bg-risk px-3 py-1.5 text-[0.75rem] font-medium text-bg hover:opacity-90">
                <X size={13} />
                {t("security.guard.end")}
              </button>
            </div>
          ))}
        </div>
      )}

      {blockErr && <p className="mt-2 text-[0.75rem] text-warn">{t(blockErr.includes("needs-admin") ? "security.guard.blockAdmin" : "security.guard.blockFailed")}</p>}
      {v.recent.length > 0 && (
        <ul className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-1 border-t border-line/60 pt-3" data-testid="guard-recent">
          {v.recent.slice(0, 6).map((a) => {
            const I = icon[a.details.action] ?? Radar;
            const canUndo = (a.details.action === "autostart" || a.details.action === "proxy" || a.details.action === "block") && !a.undone;
            return (
              <li key={a.id} className="flex items-center gap-3 py-1.5 text-[0.75rem]">
                <I size={14} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate" title={a.details.value ?? a.details.after?.server ?? ""}>
                  {t(`security.guard.did.${a.details.action}`, { name: a.details.name ?? "" })}
                  {a.undone && <span className="ml-2 text-muted">· {t("security.guard.undone")}</span>}
                </span>
                <span className="num shrink-0 text-[0.6875rem] text-muted">{time(a.at)}</span>
                {canUndo && (
                  <button onClick={() => invoke("security_guard_undo", { id: a.id }).then(load).catch(() => {})} className="flex shrink-0 items-center gap-1 text-accent hover:underline" data-testid="guard-undo">
                    <Undo2 size={12} />
                    {t("security.guard.undo")}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
