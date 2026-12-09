import { useEffect, useState } from "react";
import { useSimple } from "../lib/mode";
import { Effects } from "./journal/Effects";
import { Events } from "./journal/Events";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { ArchiveRestore, Brush, ChevronDown, Eye, History, Radar, ListX, Rocket, ShieldHalf, ShieldOff, Trash2, Undo2, type LucideIcon } from "lucide-react";
import type { CategoryResult } from "../lib/cleanup";
import { useFmt } from "../lib/format";
import { useCleanupNames } from "./cleanup/Report";
import { RestorePoints } from "./RestorePoints";

interface Entry {
  id: number;
  /** Unix seconds. */
  at: number;
  kind: string;
  bytes: number;
  files: number;
  skipped: number;
  details: {
    categories?: CategoryResult[];
    sandbox?: boolean;
    items?: { path: string; bytes: number }[];
    name?: string;
    from?: string;
    to?: string;
    /** The Eye's actions: what it did, where, and what. */
    action?: "mkdirs" | "desktop" | "run" | "undo";
    base?: string;
    made?: string[];
    path?: string;
    admin?: boolean;
    moves?: { from: string; to: string; group: string }[];
  } | null;
}

/** Each kind of action has its own colour, so a day reads at a glance. */
const TONE: Record<string, string> = {
  cleanup: "bg-accent/12 text-accent",
  trash: "bg-risk/12 text-risk",
  quarantine: "bg-warn/12 text-warn",
  restore: "bg-safe/12 text-safe",
  purge: "bg-risk/12 text-risk",
  startup: "bg-accent/12 text-accent",
  security: "bg-safe/12 text-safe",
  process: "bg-warn/12 text-warn",
  eye: "bg-intellect/12 text-intellect",
  guard: "bg-risk/12 text-risk",
};

function Row({ entry }: { entry: Entry }) {
  const { t, i18n } = useTranslation();
  const fmt = useFmt();
  const names = useCleanupNames();
  const [open, setOpen] = useState(false);
  const categories = entry.details?.categories ?? [];
  const items = entry.details?.items ?? [];
  const Icon: LucideIcon = { trash: Trash2, quarantine: ArchiveRestore, restore: Undo2, purge: ShieldOff, startup: Rocket, security: ShieldHalf, process: ListX, eye: Eye, guard: Radar }[entry.kind] ?? Brush;
  const known = ["cleanup", "trash", "quarantine", "restore", "purge", "startup", "security", "process"].includes(entry.kind);
  // The Eye's actions have their own titles: made folders, tidied the desktop, ran a file, undid something.
  const eye = entry.kind === "eye" ? (entry.details?.action ?? "run") : null;
  // Quarantine and restore move things but free nothing, so they show a count instead.
  const frees = !["quarantine", "restore", "startup", "security", "process", "eye", "guard"].includes(entry.kind);

  return (
    <li className="border-b border-line last:border-b-0" data-testid="journal-entry">
      <button
        className="flex w-full items-center gap-3.5 px-5 py-3.5 text-left transition-colors duration-150 hover:bg-raised/40"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${TONE[entry.kind] ?? "bg-raised text-muted"}`}>
          <Icon size={17} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[0.875rem] font-medium">
            {eye ? t(`journal.eye.${eye}`) : entry.kind === "guard" ? t(`security.guard.did.${String((entry.details as { action?: string } | null)?.action ?? "pause")}`, { name: String((entry.details as { name?: string } | null)?.name ?? "") }) : known ? t(`journal.${entry.kind}`) : entry.kind}
            {entry.details?.sandbox && (
              <span className="rounded-full bg-warn/10 px-2 py-0.5 text-[0.6875rem] font-normal text-warn">{t("app.sandbox")}</span>
            )}
          </div>
          <div className="num text-[0.75rem] text-muted">{new Date(entry.at * 1000).toLocaleTimeString(i18n.language.startsWith("uk") ? "uk-UA" : "en-US", { hour: "2-digit", minute: "2-digit" })}</div>
        </div>
        <div className="shrink-0 text-right">
          {frees && <div className="num text-[0.875rem] text-safe">{t("journal.freed", { value: fmt.bytes(entry.bytes) })}</div>}
          <div className={`num text-muted ${frees ? "text-[0.6875rem]" : "text-[0.8125rem]"}`}>
            {t(frees ? "journal.files" : "journal.items", { value: fmt.int(entry.files) })}
            {entry.skipped > 0 && ` · ${t("journal.skipped", { value: fmt.int(entry.skipped) })}`}
          </div>
        </div>
        <motion.span animate={{ rotate: open ? 180 : 0 }} transition={{ duration: 0.2 }} className="shrink-0 text-muted">
          <ChevronDown size={16} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.ul
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden border-t border-line/60 bg-bg/40 pl-[70px] pr-5 text-[0.8125rem]"
          >
            {eye === "mkdirs" &&
              (entry.details?.made ?? []).map((m) => (
                <li key={m} className="num truncate py-2 text-[0.75rem]" title={m}>
                  {m}
                </li>
              ))}
            {eye === "run" && entry.details?.path && (
              <li className="num truncate py-2 text-[0.75rem]" title={entry.details.path}>
                {entry.details.path}
                {entry.details.admin && <span className="ml-2 text-warn">{t("journal.eye.admin")}</span>}
              </li>
            )}
            {eye === "desktop" &&
              (entry.details?.moves ?? []).map((m) => (
                <li key={m.from} className="flex items-center gap-3 py-2 text-[0.75rem]">
                  <span className="num min-w-0 flex-1 truncate" title={m.from}>
                    {m.from.split("\\").pop()}
                  </span>
                  <span className="shrink-0 text-muted">→ {m.to.split("\\").slice(-2, -1)[0]}</span>
                </li>
              ))}
            {entry.details?.name && (
              <li className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate">{entry.details.name}</span>
                <span className="shrink-0 text-muted">
                  {t(`startup.state.${entry.details.from}`)} → {t(`startup.state.${entry.details.to}`, { defaultValue: entry.details.to })}
                </span>
              </li>
            )}
            {items.map((item) => (
              <li key={item.path} className="flex items-center gap-3 py-2">
                <span className="num min-w-0 flex-1 truncate text-[0.75rem]" title={item.path}>
                  {item.path}
                </span>
                <span className="num shrink-0 text-muted">{fmt.bytes(item.bytes)}</span>
              </li>
            ))}
            {categories.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate">{names.category(c)}</span>
                {c.skippedFiles > 0 && (
                  <span className="num shrink-0 text-[0.6875rem] text-warn">{t("journal.skipped", { value: fmt.int(c.skippedFiles) })}</span>
                )}
                <span className="num shrink-0 text-muted">{fmt.bytes(c.freedBytes)}</span>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </li>
  );
}

export function Journal() {
  const { t, i18n } = useTranslation();
  const fmt = useFmt();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [picked, setView] = useState<"done" | "events">("done");
  // Simple mode: only what DelphEye changed and how to put it back; the system's event stream is in full.
  const simple = useSimple("journal");
  const view = simple ? "done" : picked;

  useEffect(() => {
    invoke<Entry[]>("journal_list", { limit: 200 })
      .then((l) => setEntries(l ?? []))
      .catch((e) => {
        console.error("journal_list failed", e);
        setEntries([]);
      });
  }, []);

  if (!entries) return null;
  // Two views of one history: what DelphEye did (and undo), and everything that happened, from every source.
  const tabs = simple ? null : (
    <div className="mb-4 flex gap-1.5" data-testid="journal-views">
      {(["done", "events"] as const).map((v) => (
        <button key={v} onClick={() => setView(v)} aria-pressed={view === v} className={`rounded-lg px-3 py-1.5 text-[0.8125rem] ${view === v ? "bg-raised font-medium text-fg" : "text-muted hover:text-fg"}`} data-testid={`journal-view-${v}`}>
          {t(`journal.view.${v}`)}
        </button>
      ))}
    </div>
  );
  if (view === "events")
    return (
      <div className="pb-2">
        {tabs}
        <Events />
      </div>
    );
  if (entries.length === 0) {
    return (
      <>
      {tabs}
      <div className="grid items-start gap-4 pb-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid gap-4">
          <RestorePoints />
          <div className="rounded-card border border-line bg-surface p-5" data-testid="journal-empty">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-raised text-muted">
                <History size={18} />
              </span>
              <div>
                <h2 className="text-[0.875rem] font-semibold">{t("journal.empty")}</h2>
                <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t("journal.emptyText")}</p>
              </div>
            </div>
            <ul className="mt-4 grid gap-1.5 text-[0.75rem] text-muted">
              {(["cleanup", "startup", "quarantine", "updates"] as const).map((k) => (
                <li key={k} className="flex gap-2">
                  <span className="mt-[0.45rem] h-1 w-1 shrink-0 rounded-full bg-line-strong" />
                  {t(`journal.goesIn.${k}`)}
                </li>
              ))}
            </ul>
            <div className="mt-4">
              <ErrorLogLink />
            </div>
          </div>
        </div>
        {/* What DelphEye does by itself, so an empty journal does not read as "nothing happens". */}
        <div className="rounded-card border border-line bg-surface p-5" data-testid="journal-auto">
          <h2 className="text-[0.875rem] font-semibold">{t("journal.auto.title")}</h2>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t("journal.auto.lead")}</p>
          <ul className="mt-4 grid gap-3">
            {(
              [
                ["watch", ShieldHalf],
                ["record", History],
                ["snapshot", ArchiveRestore],
                ["restore", Undo2],
                ["update", Rocket],
              ] as const
            ).map(([k, Icon]) => (
              <li key={k} className="flex gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                  <Icon size={15} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[0.8125rem]">{t(`journal.auto.${k}.title`)}</span>
                  <span className="block text-[0.6875rem] leading-relaxed text-muted">{t(`journal.auto.${k}.text`)}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[0.6875rem] text-muted">{t("journal.auto.never")}</p>
        </div>
      </div>
      </>
    );
  }
  // By day, newest first: "Today", "Yesterday", then dates.
  const locale = i18n.language.startsWith("uk") ? "uk-UA" : "en-US";
  const dayKey = (at: number) => new Date(at * 1000).toDateString();
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - 86_400_000).toDateString();
  const days: { key: string; label: string; items: Entry[] }[] = [];
  for (const e of entries) {
    const k = dayKey(e.at);
    let d = days.find((x) => x.key === k);
    if (!d) {
      const label = k === today ? t("journal.today") : k === yesterday ? t("journal.yesterday") : new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date(e.at * 1000));
      d = { key: k, label, items: [] };
      days.push(d);
    }
    d.items.push(e);
  }
  return (
    <div className="space-y-5 pb-2">
      {tabs}
      <Effects />
      <RestorePoints />
      {days.map((d) => {
        const freed = d.items.reduce((a, e) => a + (["cleanup", "trash", "purge"].includes(e.kind) ? e.bytes : 0), 0);
        return (
          <section key={d.key} data-testid="journal-day">
            <div className="mb-2 flex items-baseline gap-2 px-1">
              <h3 className="text-[0.8125rem] font-semibold first-letter:uppercase">{d.label}</h3>
              <span className="text-[0.75rem] text-muted">{t("journal.actions", { count: d.items.length })}</span>
              {freed > 0 && <span className="num ml-auto text-[0.75rem] text-safe">{t("journal.freed", { value: fmt.bytes(freed) })}</span>}
            </div>
            <ul className="rows-enter overflow-hidden rounded-card border border-line bg-surface">
              {d.items.map((entry) => (
                <Row key={entry.id} entry={entry} />
              ))}
            </ul>
          </section>
        );
      })}
      <ErrorLogLink />
    </div>
  );
}

/** Where to find the error log when something went wrong. */
function ErrorLogLink() {
  const { t } = useTranslation();
  return (
    <p className="px-1 text-[0.75rem] text-muted">
      {t("journal.errorLog")}{" "}
      <button className="text-accent hover:underline" onClick={() => invoke("open_log_folder").catch(console.error)} data-testid="open-log">
        {t("journal.openErrorLog")}
      </button>
    </p>
  );
}
