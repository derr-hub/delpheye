import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { AlertCircle, ArrowUpCircle, Check, Loader2, RefreshCw } from "lucide-react";
import { useApp } from "../lib/app";
import { checkForUpdate, installUpdate, later, notesFor, useUpdate } from "../lib/update";
import { Button, Modal } from "./ui";

/** The version at the foot of the navigation; it turns into an invitation when a newer release exists. */
export function UpdateChip({ compact = false }: { compact?: boolean }) {
  const { t, i18n } = useTranslation();
  const version = useApp((s) => s.status?.version);
  const { phase, version: next, notes, progress, error, ask } = useUpdate();
  const [asked, setOpen] = useState(false);
  const open = asked || ask;
  const close = () => {
    setOpen(false);
    if (ask) later();
  };

  return (
    <>
      <AnimatePresence mode="popLayout" initial={false}>
        {phase === "available" || phase === "downloading" || phase === "ready" ? (
          <motion.button
            key="available"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            onClick={() => setOpen(true)}
            data-testid="update-available"
            title={compact ? t("update.available", { version: next }) : undefined}
            className={`reveal mb-2 flex w-full items-center gap-2 rounded-lg bg-accent/10 py-2 text-left text-[0.75rem] text-accent hover:bg-accent/15 ${compact ? "justify-center px-0" : "px-3"}`}
          >
            <ArrowUpCircle size={15} />
            {!compact && <span className="min-w-0 flex-1 truncate">{t("update.available", { version: next })}</span>}
          </motion.button>
        ) : compact ? null : (
          // The version and its state in one calm line of its own: the words live in the tooltip, a small sign
          // says it at a glance (latest, look again, could not, looking), so nothing is cut.
          <div key="version" className="mb-2 flex items-center gap-1 px-2">
          <motion.button
            key="version"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => checkForUpdate(false)}
            disabled={phase === "checking"}
            title={`${t(`update.${phase === "idle" ? "check" : phase === "none" ? "latest" : phase === "error" ? "failed" : "checking"}`)}${error ? ` — ${error}` : ""}`}
            data-testid="update-check"
            className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[0.6875rem] text-muted transition-colors hover:bg-surface hover:text-fg"
          >
            <span className="num">v{version ?? "…"}</span>
            {phase === "checking" ? (
              <Loader2 size={11} className="animate-spin" />
            ) : phase === "none" ? (
              <Check size={11} className="text-safe" />
            ) : phase === "error" ? (
              <AlertCircle size={11} className="text-warn" />
            ) : (
              <RefreshCw size={11} />
            )}
          </motion.button>
          <button onClick={() => window.dispatchEvent(new Event("delpheye:changelog"))} title={t("whatsnew.logHint")} className="ml-auto shrink-0 rounded-md px-1.5 py-1 text-[0.6875rem] text-muted transition-colors hover:bg-surface hover:text-fg" data-testid="changelog">
            {t("whatsnew.log")}
          </button>
          </div>
        )}
      </AnimatePresence>

      <Modal open={open} onClose={() => phase !== "downloading" && close()}>
        <h2 className="font-display text-[1.125rem] font-semibold">{t("update.title", { version: next })}</h2>
        <p className="mt-1 text-[0.75rem] text-muted">{t("update.current", { version })}</p>
        {notes && <div className="mt-3 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-bg/50 px-3 py-2 text-[0.75rem] leading-relaxed">{notesFor(notes, i18n.language)}</div>}
        <p className="mt-3 text-[0.75rem] leading-relaxed text-muted">{t("update.how")}</p>
        {phase === "downloading" && (
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-raised">
            <motion.div className="h-full rounded-full bg-accent" animate={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        {phase === "error" && <p className="mt-3 text-[0.75rem] text-risk">{t("update.error", { message: error })}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <Button onClick={close} disabled={phase === "downloading"}>
            {t("update.later")}
          </Button>
          <Button variant="primary" onClick={installUpdate} disabled={phase === "downloading" || phase === "ready"} data-testid="update-install">
            {phase === "downloading" ? t("update.downloading", { value: Math.round(progress * 100) }) : t("update.install")}
          </Button>
        </div>
      </Modal>
    </>
  );
}
