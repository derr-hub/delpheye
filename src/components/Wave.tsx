import { useEffect, useState, type RefObject } from "react";
import { motion, useReducedMotion } from "motion/react";

interface Mark {
  key: string;
  y: number;
  /** A group's station on the line, drawn as a ring rather than a point. */
  station: boolean;
}

/**
 * The line along the menu: one thin line with a point for every section and a ring for every group, and a
 * drop of light that flows along it to the chosen section, stretching as it moves and settling into a short
 * bar. When the chosen section sits in a folded group, the drop rests on that group's ring. It moves only when
 * the section changes or a group folds.
 *
 * Whatever in the list carries `data-wave="<key>"` is a mark; `data-station` makes it a group's ring.
 */
export function Wave({ list, active, fallback }: { list: RefObject<HTMLElement | null>; active: string; fallback?: string }) {
  const still = useReducedMotion();
  const [shape, setShape] = useState<{ marks: Mark[]; h: number } | null>(null);
  // The list's ref is set after this component's own layout pass, so it is measured a frame later.
  useEffect(() => {
    let ro: ResizeObserver | null = null;
    let mo: MutationObserver | null = null;
    let frame = 0;
    const id = requestAnimationFrame(() => {
      const box = list.current;
      if (!box) return;
      const measure = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const top = box.getBoundingClientRect().top - box.scrollTop;
          const marks = [...box.querySelectorAll<HTMLElement>("[data-wave]")]
            .filter((el) => el.getClientRects().length > 0)
            .map((el) => {
              const r = el.getBoundingClientRect();
              return { key: el.dataset.wave!, y: r.top - top + r.height / 2, station: el.dataset.station !== undefined };
            });
          setShape({ marks, h: box.scrollHeight });
        });
      };
      measure();
      // Groups fold and unfold inside the list: its content changes size, not the list itself.
      ro = new ResizeObserver(measure);
      ro.observe(box);
      for (const child of box.children) ro.observe(child);
      mo = new MutationObserver(() => {
        for (const child of box.children) ro?.observe(child);
        measure();
      });
      mo.observe(box, { childList: true, subtree: true });
    });
    return () => {
      cancelAnimationFrame(id);
      cancelAnimationFrame(frame);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [list]);
  if (!shape || shape.marks.length === 0) return null;
  const hit = shape.marks.find((m) => m.key === active) ?? (fallback ? shape.marks.find((m) => m.key === fallback) : undefined);
  const at = hit?.y ?? -999;
  const X = 8;
  const top = shape.marks[0].y - 12;
  const bottom = shape.marks[shape.marks.length - 1].y + 12;
  const spring = still ? { duration: 0 } : { type: "spring" as const, stiffness: 260, damping: 26, mass: 0.9 };
  return (
    <svg className="pointer-events-none absolute left-0 top-0" width={18} height={shape.h} style={{ overflow: "visible" }} aria-hidden>
      <defs>
        <linearGradient id="line-fade" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--color-line-strong)" stopOpacity={0} />
          <stop offset="0.06" stopColor="var(--color-line-strong)" stopOpacity={0.8} />
          <stop offset="0.94" stopColor="var(--color-line-strong)" stopOpacity={0.8} />
          <stop offset="1" stopColor="var(--color-line-strong)" stopOpacity={0} />
        </linearGradient>
        <radialGradient id="drop-glow">
          <stop offset="0" stopColor="var(--color-accent)" stopOpacity={0.45} />
          <stop offset="1" stopColor="var(--color-accent)" stopOpacity={0} />
        </radialGradient>
      </defs>
      {/* One thin line: a point for every section, a ring where a group begins. */}
      <line x1={X} x2={X} y1={top} y2={bottom} stroke="url(#line-fade)" strokeWidth={1} />
      {shape.marks.map((m) =>
        m === hit ? null : m.station ? (
          <motion.circle key={m.key} cx={X} initial={false} animate={{ cy: m.y }} transition={spring} r={3} fill="var(--color-bg)" stroke="var(--color-line-strong)" strokeWidth={1.2} />
        ) : (
          <motion.circle key={m.key} cx={X} initial={false} animate={{ cy: m.y }} transition={spring} r={1.6} fill="var(--color-line-strong)" />
        ),
      )}
      {at > 0 && (
        // The drop: it flows along the line to the chosen section and settles, stretching a little as it moves.
        <motion.g initial={false} animate={{ y: at }} transition={spring}>
          <ellipse cx={X} cy={0} rx={9} ry={14} fill="url(#drop-glow)" />
          <motion.rect key={hit?.key} x={X - 2} width={4} rx={2} fill="var(--color-accent)" initial={{ y: -11, height: 22 }} animate={{ y: -8, height: 16 }} transition={still ? { duration: 0 } : { duration: 0.5, ease: [0.22, 1, 0.36, 1] }} />
        </motion.g>
      )}
    </svg>
  );
}
