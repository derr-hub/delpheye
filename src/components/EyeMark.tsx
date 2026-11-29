import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";

/**
 * The Eye itself: an almond outline, an iris in the colour of the system's state, a pupil that looks where
 * something happens. It is still unless something changes: then it blinks once and turns its gaze.
 */
export function EyeMark({
  size = 22,
  color = "var(--color-accent)",
  look = { x: 0, y: 0 },
  wide = 0.5,
  pulse = 0,
}: {
  size?: number;
  color?: string;
  /** Where it looks, -1..1 on each axis. */
  look?: { x: number; y: number };
  /** How open the pupil is, 0..1: wide when the system is busy, narrow when it is hot. */
  wide?: number;
  /** Changes to this make it blink once. */
  pulse?: number | string;
}) {
  const still = useReducedMotion();
  const [blink, setBlink] = useState(false);
  useEffect(() => {
    if (still || pulse === 0) return;
    setBlink(true);
    const id = window.setTimeout(() => setBlink(false), 140);
    return () => window.clearTimeout(id);
  }, [pulse, still]);
  const px = Math.max(-1, Math.min(1, look.x)) * 3.2;
  const py = Math.max(-1, Math.min(1, look.y)) * 1.6;
  const pupil = 1.5 + Math.max(0, Math.min(1, wide)) * 1.4;
  const spring = still ? { duration: 0 } : { type: "spring" as const, stiffness: 260, damping: 22 };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden data-testid="eye-mark">
      <defs>
        <clipPath id="eye-almond">
          <path d="M2 12C5 6.6 8.4 4.8 12 4.8s7 1.8 10 7.2c-3 5.4-6.4 7.2-10 7.2S5 17.4 2 12z" />
        </clipPath>
      </defs>
      <motion.g animate={{ scaleY: blink ? 0.08 : 1 }} transition={{ duration: 0.07 }} style={{ transformOrigin: "12px 12px" }}>
        <path d="M2 12C5 6.6 8.4 4.8 12 4.8s7 1.8 10 7.2c-3 5.4-6.4 7.2-10 7.2S5 17.4 2 12z" fill="currentColor" fillOpacity={0.06} stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
        <g clipPath="url(#eye-almond)">
          <motion.g initial={false} animate={{ x: px, y: py }} transition={spring}>
            <circle cx={12} cy={12} r={4.6} fill={color} fillOpacity={0.22} />
            <circle cx={12} cy={12} r={4.6} fill="none" stroke={color} strokeWidth={1.4} />
            <motion.circle cx={12} cy={12} fill={color} initial={false} animate={{ r: pupil }} transition={spring} />
            <circle cx={13.4} cy={10.6} r={0.8} fill="#fff" fillOpacity={0.75} />
          </motion.g>
        </g>
      </motion.g>
    </svg>
  );
}
