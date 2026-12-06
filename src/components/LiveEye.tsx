import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useFmt } from "../lib/format";
import { useMetrics } from "../lib/metrics";
import { useMonitor } from "../lib/monitor";
import { useSecurity } from "../lib/security";

/**
 * The Living Eye: the computer as an iris. Five sectors (processor, memory, disk, network, protection), each
 * made of fibres of the programs and things that live in it; a fibre's share is its share of the sector. The
 * pupil widens with load, warm colours creep in where something is wrong and the gaze turns there. When all
 * is well it barely moves; it blinks now and then, sleeps when not seen and stops while a game is in front.
 */
export interface EyeData {
  cpu: number;
  ram: number;
  /** Space taken on the fullest drive, 0..1. */
  full: number;
  /** How busy the network is, 0..1. */
  net: number;
  /** Processor temperature as 0 (≤40 °C) … 1 (≥96 °C). */
  temp: number;
  threat: number;
  /** The things in each sector, with their weight. */
  parts: Record<SectorId, { name: string; w: number; bad?: number }[]>;
  labels: Record<SectorId, string>;
}
type SectorId = "cpu" | "ram" | "disk" | "net" | "guard";
const SECTORS: { id: SectorId; rgb: [number, number, number] }[] = [
  { id: "cpu", rgb: [100, 185, 245] },
  { id: "ram", rgb: [124, 143, 255] },
  { id: "disk", rgb: [84, 210, 190] },
  { id: "net", rgb: [150, 200, 228] },
  { id: "guard", rgb: [116, 214, 156] },
];
const WARN = [241, 180, 91];
const RISK = [224, 96, 104];
const TAU = Math.PI * 2;
const START = -Math.PI / 2 - TAU / 10;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** What DelphEye already measures, as the Eye sees it. */
export function useEyeData(): EyeData {
  const { t, i18n } = useTranslation();
  const fmt = useFmt();
  const m = useMetrics((s) => s.current);
  const temp = useMonitor((s) => s.frame?.throttle?.temp ?? null);
  const thermal = useMonitor((s) => s.frame?.throttle?.state === "thermal");
  const sec = useSecurity((s) => s.report);
  const top = m?.topProcesses ?? [];
  const name = (n: string) => n.replace(/\.exe$/i, "");
  const disk = m ? [...m.disks].sort((a, b) => a.available / Math.max(1, a.total) - b.available / Math.max(1, b.total))[0] : null;
  const full = disk ? 1 - disk.available / Math.max(1, disk.total) : 0;
  const memPct = m ? m.memUsed / Math.max(1, m.memTotal) : 0;
  const netBytes = (m?.netRx ?? 0) + (m?.netTx ?? 0);
  const net = clamp(Math.log10(1 + netBytes / 1024) / 5);
  const high = sec?.findings.filter((f) => f.severity === "high").length ?? 0;
  const tempK = temp === null ? 0.3 : clamp((temp - 40) / 56);
  type Item = { name: string; w: number; bad?: number };
  const cpuParts: Item[] = [...top].sort((a, b) => b.cpu - a.cpu).slice(0, 5).map((p) => ({ name: name(p.name), w: 0.3 + p.cpu }));
  cpuParts.push({ name: "Windows", w: 1.2 + (m?.cpuUsage ?? 0) * 0.04 });
  if (thermal || tempK > 0.85) cpuParts.push({ name: t("eye.live.heat"), w: 3 + tempK * 4, bad: 1 });
  const ramParts: Item[] = [...top].sort((a, b) => b.memory - a.memory).slice(0, 5).map((p, i) => ({ name: name(p.name), w: p.memory / 1_073_741_824 + 0.2, bad: i === 0 && memPct > 0.88 ? 1 : 0 }));
  ramParts.push({ name: t("eye.live.free"), w: Math.max(0.2, ((m?.memTotal ?? 0) - (m?.memUsed ?? 0)) / 1_073_741_824 / 2) });
  const diskParts = (m?.disks ?? []).slice(0, 3).flatMap((d) => [
    { name: `${d.mount.replace(/\\$/, "")} ${t("eye.live.used")}`, w: (d.total - d.available) / 1_073_741_824 / 60 + 0.3, bad: d.available / Math.max(1, d.total) < 0.08 ? 1 : 0 },
    { name: `${d.mount.replace(/\\$/, "")} ${t("eye.live.free")}`, w: d.available / 1_073_741_824 / 60 + 0.15 },
  ]);
  const netParts = [
    { name: t("eye.live.down"), w: 0.5 + (m?.netRx ?? 0) / 200_000 },
    { name: t("eye.live.up"), w: 0.4 + (m?.netTx ?? 0) / 200_000 },
  ];
  const guardParts = sec
    ? [{ name: t("eye.live.hardening"), w: 2 }, ...sec.findings.slice(0, 4).map((f) => ({ name: f.title || f.id, w: 0.8, bad: f.severity === "high" ? 1 : f.severity === "medium" ? 0.5 : 0 }))]
    : [{ name: "Windows Defender", w: 1.6 }, { name: t("eye.live.firewall"), w: 1.2 }];
  return {
    cpu: (m?.cpuUsage ?? 0) / 100,
    ram: memPct,
    full,
    net,
    temp: tempK,
    threat: high ? 1 : 0,
    parts: { cpu: cpuParts, ram: ramParts, disk: diskParts, net: netParts, guard: guardParts },
    labels: {
      cpu: `${Math.round(m?.cpuUsage ?? 0)} %${temp ? ` · ${Math.round(temp)} °C` : ""}`,
      ram: `${Math.round(memPct * 100)} %`,
      disk: t("eye.live.taken", { pct: Math.round(full * 100) }),
      // Units follow the interface language (it used to be Ukrainian everywhere).
      net: `${fmt.bytes(netBytes)}/${i18n.language.startsWith("uk") ? "с" : "s"}`,
      guard: sec ? (high ? t("eye.live.threat") : t("eye.live.ok")) : t("eye.live.notChecked"),
    },
  };
}

interface Fibre {
  u: number;
  len: number;
  bend: number;
  ph: number;
  sp: number;
}
interface Live {
  sec: number;
  name: string;
  w: number;
  sev: number;
  a0: number;
  a1: number;
  f: Fibre[];
}

export function LiveEye({ data, mini = false, names, onSector, className = "" }: { data: EyeData; mini?: boolean; names?: Record<SectorId, string>; onSector?: (id: SectorId) => void; className?: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const live = useRef(data);
  live.current = data;
  const hoverRef = useRef<number | null>(null);

  useEffect(() => {
    const el = cv.current;
    if (!el) return;
    const g = el.getContext("2d")!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let W = 0;
    let H = 0;
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const fibres = () => Array.from({ length: mini ? 10 : 30 }, () => ({ u: rnd(), len: rnd(), bend: rnd() * 2 - 1, ph: rnd() * TAU, sp: 0.6 + rnd() * 1.8 }));
    // Each sector keeps its things by name, so a program keeps its fibres as it grows and shrinks.
    const parts = new Map<string, Live>();
    const cur = { cpu: 0, ram: 0, full: 0, net: 0, temp: 0, threat: 0 };
    const gaze = { x: 0, y: 0 };
    let lid = 0;
    let blinkAt = 3;
    let geo = { cx: 0, cy: 0, R: 1 };
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const d = Math.min(window.devicePixelRatio || 1, 1.75);
      W = r.width;
      H = r.height;
      el.width = Math.max(1, W * d);
      el.height = Math.max(1, H * d);
    });
    ro.observe(el);
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(el);

    const tint = (p: Live) => {
      const base = SECTORS[p.sec].rgb;
      const v = p.sev;
      const c = v < 0.5 ? base.map((b, i) => mix(b, WARN[i], v * 2)) : WARN.map((b, i) => mix(b, RISK[i], (v - 0.5) * 2));
      return c.map(Math.round).join(",");
    };

    const layout = (k: number) => {
      const d = live.current;
      const seen = new Set<string>();
      SECTORS.forEach((s, i) => {
        for (const p of d.parts[s.id]) {
          const key = `${s.id}:${p.name}`;
          seen.add(key);
          let x = parts.get(key);
          if (!x) parts.set(key, (x = { sec: i, name: p.name, w: 0, sev: 0, a0: 0, a1: 0, f: fibres() }));
          x.w = mix(x.w, Math.max(0.02, p.w), k);
          x.sev = mix(x.sev, p.bad ?? 0, k);
        }
      });
      for (const [key, x] of parts) if (!seen.has(key)) {
        x.w = mix(x.w, 0, k);
        if (x.w < 0.01) parts.delete(key);
      }
      SECTORS.forEach((_, i) => {
        const mine = [...parts.values()].filter((p) => p.sec === i);
        const gap = 0.07;
        const room = TAU / 5 - gap;
        const sum = mine.reduce((a, p) => a + p.w, 0) || 1;
        let a = START + (i * TAU) / 5 + gap / 2;
        for (const p of mine) {
          p.a0 = a;
          a += (p.w / sum) * room;
          p.a1 = a;
        }
      });
    };
    const at = (a: number, r: number) => [geo.cx + Math.cos(a) * r, geo.cy + Math.sin(a) * r] as const;

    const draw = (now: number) => {
      const t = reduced ? 0 : now / 1000;
      const d = live.current;
      const dpr = el.width / Math.max(1, W);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const R = mini ? Math.min(W, H) * 0.46 : names ? Math.min(W * 0.24, H * 0.32) : Math.min(W, H) * 0.44;
      geo = { cx: W / 2, cy: H / 2, R };
      const { cx, cy } = geo;
      const load = clamp(cur.cpu * 0.6 + cur.ram * 0.25 + cur.net * 0.15);
      const pr = R * (0.17 + 0.2 * load) * (1 + (reduced ? 0 : Math.sin(t * 1.3) * 0.012));
      const gx = gaze.x * R;
      const gy = gaze.y * R;
      const px = cx + gx * 1.5;
      const py = cy + gy * 1.5;
      const open = clamp(1 - lid);
      g.save();
      g.beginPath();
      g.ellipse(cx, cy, R * 1.32, Math.max(0.5, R * 1.5 * open), 0, 0, TAU);
      g.clip();
      const bg = g.createRadialGradient(cx, cy, pr * 0.5, cx, cy, R * 1.02);
      bg.addColorStop(0, "#02060a");
      bg.addColorStop(0.55, "#071521");
      bg.addColorStop(0.93, "#0b1e2d");
      bg.addColorStop(1, "#04090e");
      g.fillStyle = bg;
      g.beginPath();
      g.arc(cx, cy, R, 0, TAU);
      g.fill();
      const list = [...parts.values()];
      // Trouble glows past the edge of its own place.
      if (!mini)
        for (const p of list)
          if (p.sev > 0.15 && p.a1 - p.a0 > 0.01) {
            const [hx, hy] = at((p.a0 + p.a1) / 2, R * 0.86);
            const hr = R * Math.min(0.4, 0.22 + (p.a1 - p.a0) * 0.3);
            const hg = g.createRadialGradient(hx, hy, 0, hx, hy, hr);
            hg.addColorStop(0, `rgba(${tint(p)},${0.3 * p.sev})`);
            hg.addColorStop(1, `rgba(${tint(p)},0)`);
            g.fillStyle = hg;
            g.fillRect(hx - hr, hy - hr, hr * 2, hr * 2);
          }
      g.globalCompositeOperation = "lighter";
      g.lineCap = "round";
      const step = R < 22 ? 2 : 1;
      const hov = hoverRef.current;
      for (const p of list) {
        const span = p.a1 - p.a0;
        if (span < 0.004) continue;
        const dim = hov !== null && hov !== p.sec ? 0.45 : 1;
        const rgb = tint(p);
        const sid = SECTORS[p.sec].id;
        const shake = (sid === "cpu" ? cur.cpu * 0.5 + cur.temp * 0.4 : sid === "net" ? cur.net * 0.6 : p.sev) * 0.013 + 0.0025;
        for (let layer = 0; layer < 2; layer++) {
          g.beginPath();
          for (let i = layer; i < p.f.length; i += 2 * step) {
            const f = p.f[i];
            const a = p.a0 + span * (0.04 + f.u * 0.92) + (reduced ? 0 : Math.sin(t * f.sp * (2 + p.sev * 5) + f.ph) * shake);
            const r1 = R * (layer ? 0.93 - f.len * 0.1 : 0.86 - f.len * 0.36);
            const rm = mix(pr, r1, 0.5);
            const b = f.bend * Math.min(0.05, span * 0.25);
            g.moveTo(px + Math.cos(a) * pr * 1.04, py + Math.sin(a) * pr * 1.04);
            g.quadraticCurveTo(cx + gx * 0.8 + Math.cos(a + b) * rm, cy + gy * 0.8 + Math.sin(a + b) * rm, cx + Math.cos(a + b * 0.4) * r1, cy + Math.sin(a + b * 0.4) * r1);
          }
          g.strokeStyle = `rgba(${rgb},${(layer ? 0.3 : 0.5) * dim})`;
          g.lineWidth = Math.max(0.5, (R / 330) * (layer ? 0.9 : 1.5) * (0.8 + Math.min(1.4, p.w * 0.16)) * (mini ? 1.8 : 1));
          g.stroke();
        }
        // Data moving through the network.
        if (!reduced && !mini && R > 90 && sid === "net") {
          g.fillStyle = `rgba(${rgb},${0.9 * dim})`;
          for (let i = 0; i < Math.round(1 + cur.net * 9); i++) {
            const f = p.f[i];
            const k = (t * (0.12 + cur.net * 0.35) * f.sp * 0.6 + f.ph) % 1;
            const [x, y] = at(p.a0 + span * (0.05 + f.u * 0.9), mix(R * 0.9, pr * 1.1, k));
            g.beginPath();
            g.arc(x, y, Math.max(0.8, R / 240), 0, TAU);
            g.fill();
          }
        }
      }
      g.globalCompositeOperation = "source-over";
      // Each sector's level on the ring.
      const lv: Record<SectorId, number> = { cpu: cur.cpu, ram: cur.ram, disk: cur.full, net: cur.net, guard: 1 - cur.threat * 0.6 };
      SECTORS.forEach((s, i) => {
        const a = START + (i * TAU) / 5 + 0.05;
        const b = a + TAU / 5 - 0.1;
        const worst = list.filter((p) => p.sec === i).reduce<Live | null>((x, p) => (!x || p.sev > x.sev ? p : x), null);
        g.lineWidth = Math.max(1, R * 0.018);
        g.strokeStyle = "rgba(255,255,255,.08)";
        g.beginPath();
        g.arc(cx, cy, R * 1.04, a, b);
        g.stroke();
        g.strokeStyle = worst ? `rgba(${tint(worst)},.95)` : `rgba(${s.rgb.join(",")},.95)`;
        g.beginPath();
        g.arc(cx, cy, R * 1.04, a, mix(a, b, clamp(lv[s.id], 0.02)));
        g.stroke();
      });
      const pg = g.createRadialGradient(px, py, 0, px, py, pr);
      pg.addColorStop(0, "#000");
      pg.addColorStop(0.85, "#010305");
      pg.addColorStop(1, "rgba(1,4,7,.75)");
      g.fillStyle = pg;
      g.beginPath();
      g.arc(px, py, pr, 0, TAU);
      g.fill();
      g.fillStyle = "rgba(235,247,255,.8)";
      g.beginPath();
      g.ellipse(px - pr * 0.34 - gx * 0.4, py - pr * 0.42 - gy * 0.4, pr * 0.17, pr * 0.11, -0.6, 0, TAU);
      g.fill();
      g.restore();
      // Names around it, when there is room.
      if (names && R > 56 && open > 0.5) {
        g.font = `500 ${clamp(R / 8, 11, 13)}px "Segoe UI Variable Text", "Segoe UI", sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        const fg = getComputedStyle(el).getPropertyValue("--color-fg") || "#e8edf3";
        const mu = getComputedStyle(el).getPropertyValue("--color-muted") || "#94a0b0";
        SECTORS.forEach((s, i) => {
          const a = START + ((i + 0.5) * TAU) / 5;
          const [x0, y0] = at(a, R * 1.24 + Math.abs(Math.cos(a)) * R * 0.32);
          // Names stand outside the ring: those on the left end at it, those on the right start at it.
          const side = Math.cos(a);
          g.textAlign = side < -0.3 ? "right" : side > 0.3 ? "left" : "center";
          // Kept inside the canvas whatever the text's length.
          const tw = Math.max(g.measureText(names[s.id]).width, g.measureText(d.labels[s.id]).width);
          const x = side < -0.3 ? Math.max(tw + 4, x0) : side > 0.3 ? Math.min(W - tw - 4, x0) : clamp(x0, tw / 2 + 4, W - tw / 2 - 4);
          g.fillStyle = fg;
          g.fillText(names[s.id], x, y0 - 8);
          g.fillStyle = mu;
          g.fillText(d.labels[s.id], x, y0 + 9);
        });
      }
    };

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const calm = document.documentElement.classList.contains("calm");
      if (!visible || document.hidden || W < 2) return;
      // In a game the Eye goes still; small ones also only redraw a few times a second.
      if (calm && now - last < 2000) return;
      if (mini && now - last < 66) return;
      const dt = clamp((now - last) / 1000, 0.001, 0.1);
      last = now;
      const d = live.current;
      const k = reduced ? 1 : 1 - Math.exp(-dt * 3.4);
      cur.cpu = mix(cur.cpu, d.cpu, k);
      cur.ram = mix(cur.ram, d.ram, k);
      cur.full = mix(cur.full, d.full, k);
      cur.net = mix(cur.net, d.net, k);
      cur.temp = mix(cur.temp, d.temp, k);
      cur.threat = mix(cur.threat, d.threat, k);
      layout(k);
      // The gaze goes to the worst thing, or rests in the middle.
      const bad = [...parts.values()].reduce<Live | null>((x, p) => (p.sev > 0.3 && (!x || p.sev > x.sev) ? p : x), null);
      const ga = bad ? (bad.a0 + bad.a1) / 2 : 0;
      const gk = reduced ? 1 : 1 - Math.exp(-dt * 5);
      gaze.x = mix(gaze.x, bad ? Math.cos(ga) * 0.075 : 0, gk);
      gaze.y = mix(gaze.y, bad ? Math.sin(ga) * 0.075 : 0, gk);
      blinkAt -= dt;
      let want = 0;
      if (!reduced && !calm && blinkAt < 0) {
        want = 1;
        if (blinkAt < -0.11) blinkAt = 5 + Math.random() * 6;
      }
      lid = reduced ? 0 : mix(lid, want, 1 - Math.exp(-dt * 26));
      draw(now);
    };
    raf = requestAnimationFrame(loop);

    const sector = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const dx = e.clientX - r.left - geo.cx;
      const dy = e.clientY - r.top - geo.cy;
      const d = Math.hypot(dx, dy);
      if (d > geo.R * 1.1 || d < geo.R * 0.15) return null;
      let a = Math.atan2(dy, dx);
      while (a < START) a += TAU;
      return Math.floor((a - START) / (TAU / 5)) % 5;
    };
    const move = (e: PointerEvent) => {
      if (!onSector) return;
      hoverRef.current = sector(e);
      el.style.cursor = hoverRef.current !== null ? "pointer" : "default";
    };
    const leave = () => (hoverRef.current = null);
    const click = (e: PointerEvent) => {
      const s = sector(e);
      if (s !== null && onSector) onSector(SECTORS[s].id);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("click", click);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("click", click);
    };
  }, [mini, names, onSector]);

  return <canvas ref={cv} className={`block ${className}`} role="img" aria-label="DelphEye" data-testid={mini ? "live-eye-mini" : "live-eye"} />;
}
