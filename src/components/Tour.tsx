import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button } from "./ui";
import { go } from "../lib/app";
import { openEye } from "../lib/eye";

/**
 * A guided tour (1.1): after the first-run wizard, a few steps that light up one part of the window at a time
 * and say in a sentence what it is for. Every step can be skipped; the tour can be watched again later from
 * the Eye's help. Nothing is changed by it.
 */
interface Step {
  id: string;
  /** What to light up (a CSS selector); none = the middle of the window. */
  target?: string;
  /** A page to open first, so the target is on screen. */
  page?: "overview" | "phone" | "security";
}

const STEPS: Step[] = [
  { id: "welcome" },
  { id: "overview", target: '[data-testid="overview-eye"]', page: "overview" },
  { id: "eye", target: '[data-testid="title-eye"]' },
  { id: "groups", target: '[data-testid="nav-group-home"]' },
  { id: "protect", target: '[data-testid="nav-group-protect"]' },
  { id: "search", target: '[data-testid="nav-search"]' },
  { id: "mode", target: '[data-testid="mode-switch"]' },
  { id: "admin", target: '[data-testid="admin-chip"]' },
  { id: "done" },
];

const KEY = "delpheye.tour";
export const useTour = create<{ at: number | null }>(() => ({ at: null }));
export const startTour = () => useTour.setState({ at: 0 });
/** After the wizard: once, unless it was seen. */
export const tourOnce = () => {
  if (localStorage.getItem(KEY) !== "done") startTour();
};
const end = () => {
  localStorage.setItem(KEY, "done");
  useTour.setState({ at: null });
};

export function Tour() {
  const { t } = useTranslation();
  const at = useTour((s) => s.at);
  const [box, setBox] = useState<DOMRect | null>(null);
  const step = at === null ? null : STEPS[at];

  useEffect(() => {
    if (step?.page) go(step.page);
  }, [step?.page]);

  // Where the lit part is; followed while the window changes.
  useLayoutEffect(() => {
    if (!step?.target) {
      setBox(null);
      return;
    }
    let raf = 0;
    const measure = () => {
      const el = document.querySelector(step.target!);
      setBox(el ? el.getBoundingClientRect() : null);
      raf = requestAnimationFrame(measure);
    };
    // Give a page a moment to open.
    const id = window.setTimeout(measure, step.page ? 250 : 0);
    return () => {
      window.clearTimeout(id);
      cancelAnimationFrame(raf);
    };
  }, [step?.target, step?.page]);

  useEffect(() => {
    if (at === null) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") end();
      if (e.key === "ArrowRight" || e.key === "Enter") next();
      if (e.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  if (at === null || !step) return null;
  const last = at === STEPS.length - 1;
  const next = () => (last ? end() : useTour.setState({ at: at + 1 }));
  const back = () => at > 0 && useTour.setState({ at: at - 1 });

  // The bubble sits beside the lit part, inside the window.
  const pad = 8;
  const W = 320;
  const bubble: React.CSSProperties = box
    ? box.left > window.innerWidth / 2
      ? { top: Math.min(Math.max(12, box.top), window.innerHeight - 220), left: Math.max(12, box.left - W - 16) }
      : box.right + W + 24 < window.innerWidth
        ? { top: Math.min(Math.max(12, box.top), window.innerHeight - 220), left: box.right + 16 }
        : { top: Math.min(box.bottom + 12, window.innerHeight - 220), left: Math.min(Math.max(12, box.left), window.innerWidth - W - 12) }
    : { top: "50%", left: "50%", transform: "translate(-50%, -50%)" };

  return createPortal(
    <div className="fixed inset-0 z-[90]" data-testid="tour" role="dialog" aria-modal="true" aria-label={t("tour.label")}>
      {/* The dimmed window with a window cut around the lit part. */}
      {box ? (
        <div
          className="pointer-events-none absolute rounded-xl transition-all duration-300"
          style={{ top: box.top - pad, left: box.left - pad, width: box.width + pad * 2, height: box.height + pad * 2, boxShadow: "0 0 0 9999px rgba(5,7,10,0.72), 0 0 0 2px var(--color-brand2)" }}
        />
      ) : (
        <div className="absolute inset-0 bg-[rgba(5,7,10,0.72)]" />
      )}
      <div className="absolute rounded-2xl border border-line bg-surface p-4 shadow-2xl" style={{ ...bubble, width: W }}>
        <div className="mb-1 text-[0.6875rem] text-muted">
          {t("tour.step", { n: at + 1, of: STEPS.length })}
        </div>
        <h3 className="text-[0.9375rem] font-semibold">{t(`tour.s.${step.id}.title`)}</h3>
        <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted">{t(`tour.s.${step.id}.text`)}</p>
        {step.id === "eye" && (
          <button onClick={() => openEye()} className="mt-2 text-[0.75rem] text-accent hover:underline">
            {t("tour.tryEye")}
          </button>
        )}
        <div className="mt-4 flex items-center gap-2">
          {!last && (
            <button onClick={end} className="text-[0.75rem] text-muted hover:text-fg" data-testid="tour-skip">
              {t("tour.skip")}
            </button>
          )}
          <div className="flex-1" />
          {at > 0 && (
            <Button variant="quiet" onClick={back}>
              {t("tour.back")}
            </Button>
          )}
          <Button variant="primary" onClick={next} data-testid="tour-next">
            {last ? t("tour.finish") : t("tour.next")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
