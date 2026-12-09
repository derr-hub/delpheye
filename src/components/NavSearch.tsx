import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { CornerDownLeft, Search } from "lucide-react";
import { ICONS, usePcName } from "./Sidebar";
import type { Page } from "../lib/app";
import { groupOf, openSearch, searchPages, useNav } from "../lib/nav";

/** Ctrl+K: type a few letters of a section's name, in Ukrainian or English, and go there. */
export function NavSearch({ onChange }: { onChange: (p: Page) => void }) {
  const { t, i18n } = useTranslation();
  const open = useNav((s) => s.search);
  const pc = usePcName();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const groupLabel = (p: Page) => {
    const g = groupOf(p);
    if (!g) return "";
    const part = g.parts?.find((x) => x.pages.includes(p));
    const head = g.id === "pc" ? pc : t(`nav.group.${g.id}`);
    return part ? `${head} · ${t(`nav.group.${part.id}`)}` : head;
  };

  const found = useMemo(() => {
    const langs = Object.keys(i18n.store?.data ?? { uk: 1, en: 1 });
    const names = (p: Page) => langs.map((l) => i18n.getFixedT(l)(`nav.${p}`) as string);
    const groups = (p: Page) => {
      const g = groupOf(p);
      if (!g) return [];
      const part = g.parts?.find((x) => x.pages.includes(p));
      return langs.flatMap((l) => [g.id === "pc" ? pc : (i18n.getFixedT(l)(`nav.group.${g.id}`) as string), part ? (i18n.getFixedT(l)(`nav.group.${part.id}`) as string) : ""]).filter(Boolean);
    };
    return searchPages(q, names, groups);
  }, [q, i18n, pc]);

  useEffect(() => {
    if (open) {
      setQ("");
      setAt(0);
      requestAnimationFrame(() => input.current?.focus());
    }
  }, [open]);
  useEffect(() => setAt(0), [q]);

  const go = (p: Page | undefined) => {
    if (!p) return;
    openSearch(false);
    onChange(p);
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[80] flex items-start justify-center bg-black/30 pt-[14vh] backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onMouseDown={(e) => e.target === e.currentTarget && openSearch(false)}
          data-testid="nav-search-box"
        >
          <motion.div
            initial={{ y: -8, scale: 0.98 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: -6, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 34 }}
            className="w-[min(30rem,90vw)] overflow-hidden rounded-card border border-line bg-surface shadow-2xl"
            role="dialog"
            aria-label={t("nav.search.open")}
          >
            <div className="flex items-center gap-2.5 border-b border-line px-4">
              <Search size={16} className="text-muted" />
              <input
                ref={input}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") openSearch(false);
                  else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setAt((i) => Math.min(found.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setAt((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter") go(found[at]);
                }}
                placeholder={t("nav.search.placeholder")}
                className="no-ring h-12 min-w-0 flex-1 border-0 bg-transparent text-[0.9375rem] shadow-none outline-none ring-0 placeholder:text-muted focus:outline-none focus-visible:outline-none"
                data-testid="nav-search-input"
              />
              <kbd className="rounded border border-line px-1.5 text-[0.625rem] text-muted">Esc</kbd>
            </div>
            <ul className="max-h-[50vh] overflow-y-auto p-1.5">
              {found.length === 0 && <li className="px-3 py-6 text-center text-[0.8125rem] text-muted">{t("nav.search.none")}</li>}
              {found.map((p, i) => {
                const Icon = ICONS[p];
                return (
                  <li key={p}>
                    <button
                      onMouseMove={() => setAt(i)}
                      onClick={() => go(p)}
                      data-testid={`nav-found-${p}`}
                      className={`flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-[0.8125rem] ${i === at ? "bg-raised text-fg" : "text-muted"}`}
                    >
                      <Icon size={16} className={i === at ? "text-accent" : ""} />
                      <span className="min-w-0 truncate">{t(`nav.${p}`)}</span>
                      <span className="ml-auto truncate text-[0.6875rem] text-muted">{groupLabel(p)}</span>
                      {i === at && <CornerDownLeft size={12} className="shrink-0 text-muted" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
