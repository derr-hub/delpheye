import { useEffect, useState, type RefObject } from "react";
import { motion, useReducedMotion } from "motion/react";

/**
 * The line along the menu: a quiet wave, like the sea's surface seen side-on. Every section sits on it as a
 * small particle; the chosen one is an atom in its orbital, and the wave rises into a crest beside it, the way
 * a wave carries energy to one place. It moves only when the section changes.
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
  const X = 9;
  const x = (y: number) => X + 1.6 * Math.sin(y / 11) + 5 * Math.exp(-(((y - at) / 16) ** 2));
  const pts: string[] = [];
  for (let y = shape.ys[0] - 10; y <= shape.ys[shape.ys.length - 1] + 10; y += 3) pts.push(`${x(y).toFixed(2)},${y.toFixed(1)}`);
  const d = `M${pts.join("L")}`;
  return (
    <svg className="pointer-events-none absolute left-0 top-0" width={26} height={shape.h} style={{ overflow: "visible" }} aria-hidden>
      <defs>
        <linearGradient id="wave-fade" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--color-line-strong)" stopOpacity={0} />
          <stop offset="0.08" stopColor="var(--color-line-strong)" stopOpacity={0.9} />
          <stop offset="0.92" stopColor="var(--color-line-strong)" stopOpacity={0.9} />
          <stop offset="1" stopColor="var(--color-line-strong)" stopOpacity={0} />
        </linearGradient>
      </defs>
      <motion.path d={d} fill="none" stroke="url(#wave-fade)" strokeWidth={1.2} initial={false} animate={{ d }} transition={still ? { duration: 0 } : { duration: 0.45, ease: [0.22, 1, 0.36, 1] }} />
      {shape.ys.map((y, i) =>
        i === active ? null : <motion.circle key={i} r={1.7} fill="var(--color-line-strong)" initial={false} animate={{ cx: x(y), cy: y }} transition={still ? { duration: 0 } : { duration: 0.45 }} />,
      )}
      {at > 0 && (
        <motion.g initial={false} animate={{ x: x(at), y: at }} transition={still ? { duration: 0 } : { duration: 0.45, ease: [0.22, 1, 0.36, 1] }}>
          {/* The atom: a nucleus, its orbital, and an electron that goes round once when you arrive. */}
          <circle r={8.5} fill="var(--color-accent)" fillOpacity={0.14} />
          <ellipse rx={8} ry={3.4} fill="none" stroke="var(--color-accent)" strokeOpacity={0.55} strokeWidth={0.8} transform="rotate(-30)" />
          <circle r={3} fill="var(--color-accent)" />
          <motion.g key={active} initial={{ rotate: still ? 0 : -360 }} animate={{ rotate: 0 }} transition={{ duration: still ? 0 : 1.1, ease: [0.22, 1, 0.36, 1] }}>
            <circle cx={6.9} cy={-4} r={1.4} fill="var(--color-accent)" />
          </motion.g>
        </motion.g>
      )}
    </svg>
  );
}
