import { useEffect, useState, type RefObject } from "react";
import { motion, useReducedMotion } from "motion/react";

/**
 * The line along the menu: one thin line with a point for every section, and a drop of light that flows
 * along it to the chosen one, stretching as it moves and settling into a short bar. It moves only when the
 * section changes.
 */
export function Wave({ list, active }: { list: RefObject<HTMLUListElement | null>; active: number }) {
  const still = useReducedMotion();
  const [shape, setShape] = useState<{ ys: number[]; h: number } | null>(null);
  // The list's ref is set after this component's own layout pass, so it is measured a frame later.
  useEffect(() => {
    let ro: ResizeObserver | null = null;
    const id = requestAnimationFrame(() => {
      const ul = list.current;
      if (!ul) return;
      const measure = () => setShape({ ys: [...ul.querySelectorAll<HTMLElement>(":scope > li")].map((li) => li.offsetTop + li.offsetHeight / 2), h: ul.scrollHeight });
      measure();
      ro = new ResizeObserver(measure);
      ro.observe(ul);
    });
    return () => {
      cancelAnimationFrame(id);
      ro?.disconnect();
    };
  }, [list]);
  if (!shape) return null;
  const at = shape.ys[active] ?? -999;
  const X = 8;
  const top = shape.ys[0] - 12;
  const bottom = shape.ys[shape.ys.length - 1] + 12;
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
      {/* One thin line, a point on it for every section. */}
      <line x1={X} x2={X} y1={top} y2={bottom} stroke="url(#line-fade)" strokeWidth={1} />
      {shape.ys.map((y, i) => (i === active ? null : <circle key={i} cx={X} cy={y} r={1.6} fill="var(--color-line-strong)" />))}
      {at > 0 && (
        // The drop: it flows along the line to the chosen section and settles, stretching a little as it moves.
        <motion.g initial={false} animate={{ y: at }} transition={spring}>
          <ellipse cx={X} cy={0} rx={9} ry={14} fill="url(#drop-glow)" />
          <motion.rect key={active} x={X - 2} width={4} rx={2} fill="var(--color-accent)" initial={{ y: -11, height: 22 }} animate={{ y: -8, height: 16 }} transition={still ? { duration: 0 } : { duration: 0.5, ease: [0.22, 1, 0.36, 1] }} />
        </motion.g>
      )}
    </svg>
  );
}
