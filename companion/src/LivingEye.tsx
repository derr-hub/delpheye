import { useEffect, useRef } from "react";

/**
 * The Living Eye on the phone (2.0): not a drawn icon but an iris — fine fibres of light from the pupil out,
 * in the brand's blue and violet, breathing, glancing about, blinking now and then. Its colour is the home's:
 * calm, something to check (amber), alarm (red). The same eye is the header's mark, the Eye's button and the
 * launch.
 */
export type Mood = "calm" | "check" | "alarm" | "think";

const TAU = Math.PI * 2;
const COLOURS: Record<Mood, [number, number, number][]> = {
  calm: [[100, 185, 245], [138, 124, 255], [75, 199, 176]],
  check: [[241, 180, 91], [138, 124, 255], [100, 185, 245]],
  alarm: [[224, 112, 122], [241, 120, 90], [138, 124, 255]],
  think: [[138, 124, 255], [100, 185, 245], [190, 150, 255]],
};

export function LivingEye({ size = 40, mood = "calm", still = false, className = "" }: { size?: number; mood?: Mood; still?: boolean; className?: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const moodRef = useRef(mood);
  moodRef.current = mood;
  useEffect(() => {
    const el = cv.current;
    if (!el) return;
    const g = el.getContext("2d")!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    el.width = size * dpr;
    el.height = size * dpr;
    const big = size >= 90;
    // Fibres: where around the pupil, how long, how they bend and shimmer.
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const fibres = Array.from({ length: big ? 220 : size >= 50 ? 120 : 70 }, () => ({ a: rnd() * TAU, len: 0.55 + rnd() * 0.45, bend: (rnd() - 0.5) * 0.5, ph: rnd() * TAU, sp: 0.5 + rnd() * 1.5, c: Math.floor(rnd() * 3) }));
    const cur = COLOURS[moodRef.current].map((c) => [...c]);
    const gaze = { x: 0, y: 0, tx: 0, ty: 0 };
    let blinkAt = 2 + Math.random() * 3;
    let lid = 0;
    let raf = 0;
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(el);

    // About 24 frames a second (30 in a blink): the Eye moves slowly, and at 60 three of them on screen kept
    // the app's thread busy enough to make screen changes and the settings drawer stutter.
    let lastDraw = -1e9;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (!visible || document.hidden) return;
      if (now - lastDraw < (lid > 0 ? 30 : 41)) return;
      lastDraw = now;
      const t = still ? 0 : now / 1000;
      // Colours ease towards the mood.
      const want = COLOURS[moodRef.current];
      cur.forEach((c, i) => c.forEach((v, k) => (c[k] = v + (want[i][k] - v) * 0.05)));
      // A glance somewhere now and then.
      if (!still && Math.random() < 0.006) {
        gaze.tx = (Math.random() - 0.5) * 0.22;
        gaze.ty = (Math.random() - 0.5) * 0.16;
      }
      gaze.x += (gaze.tx - gaze.x) * 0.06;
      gaze.y += (gaze.ty - gaze.y) * 0.06;
      // A blink: down and up in a fifth of a second.
      if (!still && t > blinkAt) {
        const k = (t - blinkAt) / 0.22;
        lid = k < 0.5 ? k * 2 : Math.max(0, 2 - k * 2);
        if (k >= 1) {
          lid = 0;
          blinkAt = t + 2.5 + Math.random() * 4;
        }
      }
      const S = size;
      const cx = S / 2;
      const cy = S / 2;
      const R = S * 0.46;
      const pulse = moodRef.current === "alarm" ? 1.6 : moodRef.current === "think" ? 1.2 : 0.8;
      const pr = R * (0.3 + Math.sin(t * pulse) * 0.025);
      const px = cx + gaze.x * R;
      const py = cy + gaze.y * R;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, S, S);
      g.save();
      // The lids: an almond that closes for a blink.
      const open = 1 - lid;
      g.beginPath();
      g.ellipse(cx, cy, R * 1.0, Math.max(0.6, R * open), 0, 0, TAU);
      g.clip();
      // The dark of the eye, with a glow of its colour.
      const bg = g.createRadialGradient(px, py, pr * 0.4, cx, cy, R);
      bg.addColorStop(0, "#03060b");
      bg.addColorStop(0.6, `rgba(${cur[1].map(Math.round).join(",")},0.18)`);
      bg.addColorStop(1, "#05080d");
      g.fillStyle = bg;
      g.fillRect(0, 0, S, S);
      // Fibres of light from the pupil out.
      g.globalCompositeOperation = "lighter";
      g.lineCap = "round";
      g.lineWidth = Math.max(0.5, S / (big ? 260 : 90));
      // The fibres in six batches (colour × bright or dim): six strokes a frame instead of one per fibre.
      const paths: Path2D[] = [];
      for (const f of fibres) {
        const a = f.a + (still ? 0 : Math.sin(t * f.sp + f.ph) * 0.025);
        const r0 = pr * 1.02;
        const r1 = R * (0.62 + f.len * 0.36);
        const rm = (r0 + r1) / 2;
        const key = f.c * 2 + (f.len > 0.78 ? 1 : 0);
        const p = (paths[key] ??= new Path2D());
        p.moveTo(px + Math.cos(a) * r0, py + Math.sin(a) * r0);
        p.quadraticCurveTo(cx + gaze.x * R * 0.5 + Math.cos(a + f.bend * 0.3) * rm, cy + gaze.y * R * 0.5 + Math.sin(a + f.bend * 0.3) * rm, cx + Math.cos(a + f.bend * 0.12) * r1, cy + Math.sin(a + f.bend * 0.12) * r1);
      }
      paths.forEach((p, key) => {
        if (!p) return;
        const c = cur[key >> 1].map(Math.round).join(",");
        g.strokeStyle = `rgba(${c},${key & 1 ? 0.56 : 0.43})`;
        g.stroke(p);
      });
      // The limbal ring: a soft edge of the iris.
      g.globalCompositeOperation = "source-over";
      const ring = g.createRadialGradient(cx, cy, R * 0.86, cx, cy, R * 1.02);
      ring.addColorStop(0, "rgba(0,0,0,0)");
      ring.addColorStop(1, "rgba(2,4,8,0.85)");
      g.fillStyle = ring;
      g.fillRect(0, 0, S, S);
      // The pupil and the light on it.
      const pg = g.createRadialGradient(px, py, 0, px, py, pr);
      pg.addColorStop(0, "#000");
      pg.addColorStop(0.85, "#010204");
      pg.addColorStop(1, "rgba(1,3,6,0.7)");
      g.fillStyle = pg;
      g.beginPath();
      g.arc(px, py, pr, 0, TAU);
      g.fill();
      g.fillStyle = "rgba(240,248,255,0.85)";
      g.beginPath();
      g.ellipse(px - pr * 0.36, py - pr * 0.4, pr * 0.2, pr * 0.13, -0.6, 0, TAU);
      g.fill();
      g.restore();
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
    };
  }, [size, still]);
  return <canvas ref={cv} className={`living-eye ${className}`} style={{ width: size, height: size }} aria-hidden />;
}
