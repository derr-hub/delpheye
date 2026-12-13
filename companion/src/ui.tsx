import { L } from "./lang";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** A light tap felt in the hand (where the phone allows it): on every action, never on scrolling. */
export const haptic = (ms = 8) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* no vibration here */
  }
};

/**
 * A sheet from the bottom (2.0): details open over the screen they came from, not instead of it. Pulled down
 * by its handle (or tapped outside) it goes away; Back closes it too.
 */
export function Sheet({ open, close, title, children, tall }: { open: boolean; close: () => void; title?: string; children: ReactNode; tall?: boolean }) {
  const [drag, setDrag] = useState(0);
  const from = useRef<number | null>(null);
  // Back closes the sheet first.
  useEffect(() => {
    if (!open) return;
    haptic();
    window.history.pushState({ ...(window.history.state ?? {}), sheet: true }, "");
    const back = () => close();
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [open]);
  if (!open) return null;
  const end = () => {
    if (drag > 110) {
      haptic(6);
      window.history.back();
    }
    setDrag(0);
    from.current = null;
  };
  return createPortal(
    <>
      <div className="overlay" onClick={() => window.history.back()} />
      <div className={`sheet ${tall ? "tall" : ""}`} role="dialog" aria-label={title} style={{ transform: drag ? `translateY(${drag}px)` : undefined, transition: drag ? "none" : undefined }}>
        <div
          className="sheet-grab"
          onPointerDown={(e) => {
            from.current = e.clientY;
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => from.current !== null && setDrag(Math.max(0, e.clientY - from.current))}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <span />
        </div>
        {title && <h2 className="sheet-title">{title}</h2>}
        <div className="sheet-body">{children}</div>
      </div>
    </>,
    document.body,
  );
}

/**
 * Pull down at the top of the screen to look again (2.0): a ring follows the finger and turns once it is far
 * enough; letting go then refreshes.
 */
export function usePull(refresh: () => Promise<unknown> | void, far?: () => void) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let from: number | null = null;
    let now = 0;
    const down = (e: TouchEvent) => {
      from = window.scrollY <= 0 && !document.querySelector(".sheet") ? e.touches[0].clientY : null;
    };
    const move = (e: TouchEvent) => {
      if (from === null) return;
      now = Math.max(0, Math.min(far ? 170 : 120, (e.touches[0].clientY - from) * 0.5));
      setPull(now);
    };
    const up = async () => {
      // Pulled far: the search (Spotlight-like); a usual pull: look again.
      if (from !== null && far && now >= 130) {
        haptic(16);
        far();
      } else if (from !== null && now >= 70) {
        haptic(12);
        setBusy(true);
        try {
          await refresh();
        } finally {
          setBusy(false);
        }
      }
      from = null;
      now = 0;
      setPull(0);
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
    };
  }, [refresh, far]);
  return pull > 4 || busy ? (
    <div className={`pull ${far && pull >= 130 ? "far" : ""}`} style={{ height: busy ? 44 : pull * 0.6 }}>
      {far && pull >= 100 ? <small>{pull >= 130 ? L("Відпусти — пошук", "Let go — search") : L("Тягни далі — пошук", "Pull further — search")}</small> : <span className={busy ? "spin" : ""} style={{ transform: `rotate(${pull * 3}deg)`, opacity: Math.min(1, pull / 70 + (busy ? 1 : 0)) }} />}
    </div>
  ) : null;
}

/** A number that counts up to its value the first time it shows (and moves smoothly after). */
export function CountUp({ value, ms = 900 }: { value: number; ms?: number }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(Math.round(a + (value - a) * e));
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <>{shown}</>;
}

/** The person confirms with a fingerprint, face or PIN (Android's own prompt); false if they did not. */
export async function confirmed(title: string, subtitle?: string): Promise<boolean> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("confirm_identity", { title, subtitle: subtitle ?? "" });
    return true;
  } catch {
    return false;
  }
}
