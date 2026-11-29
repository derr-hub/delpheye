import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { useTranslation } from "react-i18next";
import { find, useMonitor } from "../../lib/monitor";
import { useMetrics } from "../../lib/metrics";

/**
 * The computer as a small 3D board: processor, graphics card, memory, drive, battery and fans, each glowing
 * by its temperature or load. It is a way in, not a picture: hover names a part, a click takes you to its
 * card below. It sleeps when it is not on screen, while a game is in front and when Windows asks for less
 * motion; its slow turn stops then too.
 */
type PartId = "cpu" | "gpu" | "ram" | "disk" | "battery" | "fans";
interface Part {
  id: PartId;
  mesh: THREE.Mesh;
  base: THREE.Vector3;
}

const COOL = new THREE.Color("#4bc7b0");
const WARM = new THREE.Color("#f1b45b");
const HOT = new THREE.Color("#e0707a");
const IDLE = new THREE.Color("#3a4a5e");

/** 0 cool … 1 hot, to a colour. */
function heat(k: number): THREE.Color {
  const v = Math.max(0, Math.min(1, k));
  return v < 0.5 ? COOL.clone().lerp(WARM, v * 2) : WARM.clone().lerp(HOT, (v - 0.5) * 2);
}

export function Hardware3D({ onPick }: { onPick: (id: PartId) => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ id: PartId; x: number; y: number } | null>(null);
  const state = useRef<Record<PartId, number>>({ cpu: 0, gpu: 0, ram: 0, disk: 0, battery: 0, fans: 0 });
  const values = useRef<Record<PartId, string>>({ cpu: "—", gpu: "—", ram: "—", disk: "—", battery: "—", fans: "—" });

  // The readings, kept in refs so the scene does not rebuild every second.
  const frame = useMonitor((s) => s.frame);
  const m = useMetrics((s) => s.current);
  useEffect(() => {
    const th = frame?.throttle;
    const gpus = frame?.hardware.filter((h) => h.type.startsWith("Gpu")) ?? [];
    const gpu = gpus.find((h) => h.type === "GpuNvidia" || h.type === "GpuAmd") ?? gpus[0];
    const gt = find(gpu, "Temperature", "GPU Core")?.value ?? null;
    const bat = frame?.hardware.find((h) => h.type === "Battery");
    const level = find(bat, "Level", "Charge Level")?.value ?? null;
    const mem = m ? m.memUsed / Math.max(1, m.memTotal) : 0;
    const disk = m?.disks[0] ? 1 - m.disks[0].available / Math.max(1, m.disks[0].total) : 0;
    const fanRpm = frame?.hardware.flatMap((h) => h.sensors.filter((s) => s.type === "Fan")).map((s) => s.value) ?? [];
    state.current = {
      cpu: th?.temp ? (th.temp - 55) / 40 : (m?.cpuUsage ?? 0) / 100,
      gpu: gt !== null ? (gt - 50) / 40 : 0,
      ram: (mem - 0.6) / 0.35,
      disk: (disk - 0.75) / 0.2,
      battery: level !== null ? (40 - level) / 40 : 0,
      fans: fanRpm.length ? Math.max(...fanRpm) / 6000 : 0,
    };
    values.current = {
      cpu: th?.temp ? `${Math.round(th.temp)} °C · ${Math.round(m?.cpuUsage ?? 0)}%` : `${Math.round(m?.cpuUsage ?? 0)}%`,
      gpu: gt !== null ? `${Math.round(gt)} °C` : "—",
      ram: `${Math.round(mem * 100)}%`,
      disk: `${Math.round(disk * 100)}%`,
      battery: level !== null ? `${Math.round(level)}%` : "—",
      fans: fanRpm.length ? `${Math.round(Math.max(...fanRpm))} rpm` : "—",
    };
  }, [frame, m]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    // Drawn at the screen's pixel density, shown at the card's size.
    Object.assign(renderer.domElement.style, { width: "100%", height: "100%", display: "block" });
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 2, 0.1, 100);
    camera.position.set(0, 7.5, 9.5);
    camera.lookAt(0, 0, 0);
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-4, 8, 5);
    scene.add(sun);

    const root = new THREE.Group();
    scene.add(root);
    // The board.
    const board = new THREE.Mesh(new THREE.BoxGeometry(9, 0.18, 5.6), new THREE.MeshStandardMaterial({ color: "#16202b", roughness: 0.7, metalness: 0.3 }));
    root.add(board);
    const traces = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(8.6, 0.01, 5.2, 8, 1, 5)),
      new THREE.LineBasicMaterial({ color: "#2c3c50", transparent: true, opacity: 0.6 }),
    );
    traces.position.y = 0.1;
    root.add(traces);

    const parts: Part[] = [];
    const add = (id: PartId, geo: THREE.BufferGeometry, x: number, z: number, y = 0.3) => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: IDLE, emissive: IDLE.clone(), emissiveIntensity: 0.35, roughness: 0.45, metalness: 0.5 }));
      mesh.position.set(x, y, z);
      mesh.userData.id = id;
      root.add(mesh);
      parts.push({ id, mesh, base: mesh.position.clone() });
    };
    add("cpu", new THREE.BoxGeometry(1.5, 0.28, 1.5), -0.6, -0.4);
    add("gpu", new THREE.BoxGeometry(2.4, 0.3, 1.2), 2.4, -0.9);
    add("ram", new THREE.BoxGeometry(0.4, 0.5, 2.2), -2.4, -0.3, 0.35);
    add("disk", new THREE.BoxGeometry(1.4, 0.16, 0.9), 2.4, 1.3);
    add("battery", new THREE.BoxGeometry(4.2, 0.22, 1.1), -0.9, 1.8);
    add("fans", new THREE.CylinderGeometry(0.55, 0.55, 0.22, 28), -3.6, -1.7);
    const fan2 = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.22, 28), parts[parts.length - 1].mesh.material);
    fan2.position.set(3.8, 0.3, -1.9);
    fan2.userData.id = "fans";
    root.add(fan2);

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      // The board fills the height; on a wide card it stays in the middle, not stretched past it.
      camera.fov = camera.aspect < 1.6 ? 44 : 32;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hovered: PartId | null = null;
    const pick = (e: PointerEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObjects([...parts.map((p) => p.mesh), fan2])[0];
      return { id: (hit?.object.userData.id as PartId) ?? null, x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const move = (e: PointerEvent) => {
      const p = pick(e);
      hovered = p.id;
      renderer.domElement.style.cursor = p.id ? "pointer" : "default";
      setHover(p.id ? { id: p.id, x: p.x, y: p.y } : null);
    };
    const click = (e: PointerEvent) => {
      const p = pick(e);
      if (p.id) onPick(p.id);
    };
    renderer.domElement.addEventListener("pointermove", move);
    renderer.domElement.addEventListener("pointerleave", () => {
      hovered = null;
      setHover(null);
    });
    renderer.domElement.addEventListener("click", click);

    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(el);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const calm = document.documentElement.classList.contains("calm");
      if (!visible || document.hidden || calm) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!reduced) root.rotation.y = Math.sin(now / 9000) * 0.18;
      for (const p of parts) {
        const k = state.current[p.id];
        const c = k > 0.02 ? heat(k) : IDLE;
        const mat = p.mesh.material as THREE.MeshStandardMaterial;
        mat.color.lerp(c, 0.08);
        mat.emissive.lerp(c, 0.08);
        mat.emissiveIntensity += ((hovered === p.id ? 0.9 : 0.35 + Math.max(0, k) * 0.4) - mat.emissiveIntensity) * 0.15;
        const lift = hovered === p.id ? 0.18 : 0;
        p.mesh.position.y += (p.base.y + lift - p.mesh.position.y) * 0.15;
      }
      if (!reduced) {
        const spin = 2 + state.current.fans * 18;
        parts.find((p) => p.id === "fans")!.mesh.rotation.y += spin * dt;
        fan2.rotation.y -= spin * dt;
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, [onPick]);

  return (
    <div className="relative h-[16rem] w-full overflow-hidden" data-testid="hardware-3d">
      <div ref={box} className="absolute inset-0 overflow-hidden" />
      {hover && (
        <div className="glass-float pointer-events-none absolute z-10 rounded-lg px-2.5 py-1.5 text-[0.75rem]" style={{ left: hover.x + 12, top: hover.y + 8 }}>
          <div className="font-medium">{t(`monitor.part.${hover.id}`)}</div>
          <div className="num text-muted">{values.current[hover.id]}</div>
        </div>
      )}
      <p className="pointer-events-none absolute bottom-1 left-2 text-[0.6875rem] text-muted">{t("monitor.part.hint")}</p>
    </div>
  );
}
