import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown } from "lucide-react";
import { useModules } from "../lib/modules";

const NAMES: Record<string, string> = { uk: "Українська", en: "English" };
const SHORT: Record<string, string> = { uk: "Укр", en: "Eng" };

/**
 * The language at the side panel's foot, as one small button ("Укр ▾"): a list opens above it, over the whole
 * window (the panel clips what leaves it). Languages from modules join the list.
 */
export function LangMenu({ compact }: { compact: boolean }) {
  const { i18n, t } = useTranslation();
  const extra = useModules((s) => s.languages);
  const codes = ["uk", "en", ...extra.map((l) => l.lang)];
  const lang = codes.includes(i18n.language) ? i18n.language : i18n.language.startsWith("uk") ? "uk" : "en";
  const short = (c: string) => SHORT[c] ?? extra.find((l) => l.lang === c)?.short ?? c;
  const name = (c: string) => NAMES[c] ?? extra.find((l) => l.lang === c)?.name ?? c;
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState({ left: 0, bottom: 0 });
  const box = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const r = box.current?.getBoundingClientRect();
    if (r) setAt({ left: r.left, bottom: window.innerHeight - r.top + 8 });
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <>
      <button
        ref={box}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t("nav.language", { defaultValue: "Language" })}
        title={name(lang)}
        data-testid="lang-menu"
        className={`flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-line text-[0.75rem] text-muted transition-colors hover:bg-raised hover:text-fg ${compact ? "w-8" : "px-2.5"}`}
      >
        {short(lang)}
        {!compact && <ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />}
      </button>
      {createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              ref={menu}
              initial={{ opacity: 0, y: 6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.97 }}
              transition={{ type: "spring", stiffness: 480, damping: 34 }}
              style={{ left: at.left, bottom: at.bottom, transformOrigin: "bottom left" }}
              className="fixed z-[90] w-[11rem] rounded-xl border border-line bg-surface p-1 shadow-[0_16px_40px_-12px_rgb(0_0_0/0.5)]"
              role="menu"
            >
              {codes.map((c) => (
                <button
                  key={c}
                  role="menuitemradio"
                  aria-checked={lang === c}
                  onClick={() => {
                    void i18n.changeLanguage(c);
                    setOpen(false);
                  }}
                  data-testid={`lang-${c}`}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.75rem] ${lang === c ? "bg-accent/10 text-fg" : "text-muted hover:bg-raised hover:text-fg"}`}
                >
                  <span className="num w-7 text-[0.6875rem] text-muted">{short(c)}</span>
                  <span className="flex-1 truncate">{name(c)}</span>
                  {lang === c && <Check size={13} className="text-accent" />}
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
