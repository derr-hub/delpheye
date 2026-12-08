import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Loader2, ShieldCheck, ShieldOff } from "lucide-react";
import { Switch } from "./ui";
import { relaunchElevated, useApp } from "../lib/app";

interface AdminStatus {
  elevated: boolean;
  always: boolean;
}

/**
 * The administrator mark at the foot of the side panel: always there — lit when DelphEye runs as administrator,
 * dim when not. Opened, it restarts DelphEye as administrator, and holds the switch "always as administrator"
 * (a Task Scheduler task: Windows asks once, then never again).
 */
export function AdminChip({ compact }: { compact: boolean }) {
  const { t } = useTranslation();
  const elevated = !!useApp((s) => s.status?.elevated);
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<AdminStatus | null>(null);
  const [busy, setBusy] = useState<"relaunch" | "always" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; bottom: number }>({ left: 12, bottom: 60 });

  useEffect(() => {
    if (!open) return;
    setError(null);
    invoke<AdminStatus>("admin_status").then(setSt).catch(() => setSt(null));
    const r = box.current?.getBoundingClientRect();
    if (r) setAt({ left: r.left, bottom: window.innerHeight - r.top + 8 });
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [open]);

  const relaunch = async () => {
    setBusy("relaunch");
    if (!(await relaunchElevated())) setError(t("admin.declined"));
    setBusy(null);
  };
  const always = async (on: boolean) => {
    setBusy("always");
    setError(null);
    try {
      setSt(await invoke<AdminStatus>("admin_always_set", { on }));
    } catch (e) {
      setError(String(e).includes("declined") ? t("admin.declined") : t("admin.failed"));
    }
    setBusy(null);
  };

  const Icon = elevated ? ShieldCheck : ShieldOff;
  return (
    <div ref={box} className="relative mb-2">
      <button
        onClick={() => setOpen((o) => !o)}
        data-testid="admin-chip"
        data-on={elevated || undefined}
        title={t(elevated ? "admin.on" : "admin.off")}
        aria-label={t(elevated ? "admin.on" : "admin.off")}
        aria-expanded={open}
        className={`flex h-8 w-full items-center gap-2 rounded-lg text-[0.75rem] transition-colors ${compact ? "justify-center" : "px-3"} ${
          elevated ? "text-accent hover:bg-accent/10" : "text-muted/60 hover:bg-surface hover:text-muted"
        }`}
      >
        <Icon size={15} className={elevated ? "drop-shadow-[0_0_6px_var(--color-accent)]" : ""} />
        {!compact && <span className="truncate">{t("app.admin")}</span>}
      </button>
      {createPortal(
      <AnimatePresence>
        {open && (
          <motion.div
            ref={panel}
            style={{ left: at.left, bottom: at.bottom }}
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.16 }}
            className="fixed z-[90] w-72 rounded-card border border-line bg-surface p-4 text-[0.75rem] shadow-2xl"
            data-testid="admin-panel"
          >
            <div className="flex items-center gap-2 text-[0.8125rem] font-semibold">
              <Icon size={15} className={elevated ? "text-accent" : "text-muted"} />
              {t(elevated ? "admin.on" : "admin.off")}
            </div>
            <p className="mt-1 leading-relaxed text-muted">{t("admin.why")}</p>
            {!elevated && (
              <button
                onClick={relaunch}
                disabled={busy !== null}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 py-2 text-[0.75rem] font-medium text-bg hover:brightness-110 disabled:opacity-60"
                data-testid="admin-relaunch"
              >
                {busy === "relaunch" ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                {t("admin.relaunch")}
              </button>
            )}
            <div className="mt-3 flex items-start gap-3 border-t border-line pt-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{t("admin.always")}</div>
                <div className="mt-0.5 leading-relaxed text-muted">{t("admin.alwaysHow")}</div>
              </div>
              {busy === "always" || st === null ? (
                <Loader2 size={16} className="mt-1 animate-spin text-muted" />
              ) : (
                <Switch on={st.always} onChange={() => always(!st.always)} label={t("admin.always")} />
              )}
            </div>
            {st?.always && !elevated && <p className="mt-2 text-muted">{t("admin.nextStart")}</p>}
            {error && <p className="mt-2 text-risk">{error}</p>}
          </motion.div>
        )}
      </AnimatePresence>,
      document.body,
      )}
    </div>
  );
}
