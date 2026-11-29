import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { useTranslation } from "react-i18next";
import type { NetApp, Snapshot } from "../../lib/network";

/**
 * Who this computer talks to, as a space: the computer in the middle, the programs that use the network on
 * an orbit around it, the router above, and the internet as a sphere of points where each address the
 * programs reach has its place (the same address always lands in the same spot). Arcs run from a program
 * through the router to the address, with packets moving along them as fast as the traffic goes. Programs
 * with concerns are warm-coloured; open ports stand as small towers on the computer, red when reachable from
 * outside. Hover names a node, a click opens the program in the list below, dragging turns the space.
 */
const SAFE = new THREE.Color("#64b9f5");
const WARN = new THREE.Color("#f1b45b");
const RISK = new THREE.Color("#e0606a");
const OK = new THREE.Color("#4bc7b0");

/** A stable place on a sphere for a name: the same host is always in the same spot. */
function spot(name: string, r: number) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  const u = ((h >>> 0) % 10007) / 10007;
  const v = ((Math.imul(h, 2654435761) >>> 0) % 10009) / 10009;
  const theta = u * Math.PI * 2;
  // The upper part of the sphere only: the internet is "out there", beyond the router.
  const phi = 0.25 + v * 1.0;
  return new THREE.Vector3(Math.sin(phi) * Math.cos(theta) * r, Math.cos(phi) * r * 0.75 + 1.2, Math.sin(phi) * Math.sin(theta) * r);
}

type Hover = { kind: "app" | "host" | "router" | "pc" | "port"; title: string; sub: string; x: number; y: number };

export function NetMap3D({ snapshot, onApp }: { snapshot: Snapshot; onApp: (pid: number) => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const data = useRef(snapshot);
  data.current = snapshot;
  const pickRef = useRef(onApp);
  pickRef.current = onApp;
  const [hover, setHover] = useState<Hover | null>(null);
  const tr = useRef(t);
  tr.current = t;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    Object.assign(renderer.domElement.style, { width: "100%", height: "100%", display: "block" });
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    const camera = new THREE.PerspectiveCamera(36, 2, 0.1, 200);
    scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x05080c, 0.7));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(-4, 8, 6);
    scene.add(keyLight);

    const root = new THREE.Group();
    scene.add(root);

    // The internet: a sphere of faint points.
    const R = 7.5;
    const dots: number[] = [];
    for (let i = 0; i < 900; i++) {
      const y = 1 - (i / 899) * 2;
      const r = Math.sqrt(1 - y * y);
      const th = i * 2.399963;
      if (y < -0.15) continue;
      dots.push(Math.cos(th) * r * R, y * R * 0.75 + 1.2, Math.sin(th) * r * R);
    }
    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute("position", new THREE.Float32BufferAttribute(dots, 3));
    const dotMat = new THREE.PointsMaterial({ color: 0x3a5872, size: 0.05, transparent: true, opacity: 0.8 });
    root.add(new THREE.Points(dotGeo, dotMat));

    // The computer: a small rounded block with a lit top, standing on a soft disc of light.
    const pcMat = new THREE.MeshStandardMaterial({ color: "#1c2533", roughness: 0.35, metalness: 0.6 });
    const pc = new THREE.Mesh(new RoundedBoxGeometry(1.6, 0.36, 1.1, 3, 0.08), pcMat);
    pc.userData = { kind: "pc" };
    root.add(pc);
    const screen = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.95, 0.06, 3, 0.03), new THREE.MeshStandardMaterial({ color: "#0d1520", emissive: new THREE.Color("#2c6c9c"), emissiveIntensity: 0.6, roughness: 0.2, metalness: 0.3 }));
    screen.position.set(0, 0.65, -0.52);
    screen.rotation.x = -0.18;
    screen.userData = { kind: "pc" };
    root.add(screen);
    const glowTex = (() => {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const g = c.getContext("2d")!;
      const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grd.addColorStop(0, "rgba(255,255,255,1)");
      grd.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grd;
      g.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(c);
    })();
    const disc = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshBasicMaterial({ map: glowTex, color: SAFE, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false }));
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -0.2;
    root.add(disc);
    // The orbit the programs sit on.
    const orbit = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.008, 6, 128), new THREE.MeshBasicMaterial({ color: 0x2b4560, transparent: true, opacity: 0.7 }));
    orbit.rotation.x = Math.PI / 2;
    root.add(orbit);
    // The router above, the door to the internet.
    const router = new THREE.Group();
    const rBody = new THREE.Mesh(new RoundedBoxGeometry(1.0, 0.2, 0.6, 3, 0.06), new THREE.MeshStandardMaterial({ color: "#222a35", roughness: 0.4, metalness: 0.5 }));
    router.add(rBody);
    for (const x of [-0.35, 0, 0.35]) {
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.55, 8), rBody.material);
      ant.position.set(x, 0.35, -0.22);
      router.add(ant);
    }
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), new THREE.MeshBasicMaterial({ color: OK }));
    led.position.set(0.38, 0.05, 0.31);
    router.add(led);
    router.position.set(0, 3.3, -1.2);
    router.traverse((o) => (o.userData = { kind: "router" }));
    root.add(router);
    const uplink = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.3, -0.3), new THREE.Vector3(0, 1.8, -0.9), router.position.clone()]), 24, 0.025, 6),
      new THREE.MeshBasicMaterial({ color: SAFE, transparent: true, opacity: 0.55 }),
    );
    root.add(uplink);

    // Rebuilt when the snapshot changes: program nodes, host points, arcs, ports.
    const live = new THREE.Group();
    root.add(live);
    const packetGeo = new THREE.SphereGeometry(0.045, 8, 8);
    interface Arc {
      curve: THREE.CatmullRomCurve3;
      packets: THREE.Mesh[];
      speed: number;
    }
    let arcs: Arc[] = [];
    let picks: THREE.Object3D[] = [];
    let sig = "";
    const build = () => {
      const s = data.current;
      const apps = [...s.apps].filter((a) => a.connections.length).sort((a, b) => b.connections.length - a.connections.length).slice(0, 18);
      const key = apps.map((a) => `${a.pid}:${a.connections.length}:${a.concerns.length}`).join("|") + s.listeners.length;
      if (key === sig) return;
      sig = key;
      live.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry && m.geometry !== packetGeo) m.geometry.dispose();
      });
      live.clear();
      arcs = [];
      picks = [];
      const hosts = new Map<string, { pos: THREE.Vector3; n: number; label: string; apps: string[] }>();
      apps.forEach((a: NetApp, i) => {
        const ang = (i / apps.length) * Math.PI * 2 + 0.3;
        const pos = new THREE.Vector3(Math.cos(ang) * 3.2, 0.1, Math.sin(ang) * 3.2);
        const color = a.concerns.length ? (a.concerns.length > 1 ? RISK : WARN) : SAFE;
        const size = 0.12 + Math.min(0.22, a.connections.length * 0.02);
        const node = new THREE.Mesh(new THREE.SphereGeometry(size, 24, 16), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.22, roughness: 0.35, metalness: 0.3 }));
        node.position.copy(pos);
        node.userData = { kind: "app", app: a };
        live.add(node);
        picks.push(node);
        const halo = new THREE.Mesh(new THREE.PlaneGeometry(size * 7, size * 7), new THREE.MeshBasicMaterial({ map: glowTex, color, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }));
        halo.position.copy(pos);
        halo.userData.billboard = true;
        live.add(halo);
        // A thin spoke to the computer.
        const spoke = new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0.1, 0), pos), 1, 0.008, 4), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.25 }));
        live.add(spoke);
        const seen = new Set<string>();
        for (const c of a.connections.slice(0, 8)) {
          const host = c.host || c.ip;
          if (seen.has(host)) continue;
          seen.add(host);
          let h = hosts.get(host);
          if (!h) hosts.set(host, (h = { pos: spot(host, R), n: 0, label: c.host ? `${c.host}` : c.ip, apps: [] }));
          h.n++;
          if (!h.apps.includes(a.name)) h.apps.push(a.name);
          const mid = pos.clone().lerp(router.position, 0.55).add(new THREE.Vector3(0, 0.6, 0));
          const curve = new THREE.CatmullRomCurve3([pos.clone(), mid, router.position.clone(), h.pos.clone().lerp(router.position, 0.4).add(new THREE.Vector3(0, 1.2, 0)), h.pos.clone()]);
          const line = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.01, 4), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }));
          live.add(line);
          const traffic = (c.rx ?? 0) + (c.tx ?? 0);
          const packets: THREE.Mesh[] = [];
          const count = traffic > 0 ? Math.min(4, 1 + Math.floor(Math.log10(1 + traffic / 1024))) : 1;
          for (let k = 0; k < count; k++) {
            const p = new THREE.Mesh(packetGeo, new THREE.MeshBasicMaterial({ color: color.clone().lerp(new THREE.Color("#ffffff"), 0.4) }));
            p.userData.offset = k / count;
            live.add(p);
            packets.push(p);
          }
          arcs.push({ curve, packets, speed: traffic > 0 ? 0.12 + Math.min(0.5, Math.log10(1 + traffic / 1024) * 0.1) : 0.05 });
        }
      });
      for (const [, h] of hosts) {
        const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.09 + Math.min(0.12, h.n * 0.03)), new THREE.MeshStandardMaterial({ color: "#7c8fff", emissive: new THREE.Color("#3d4fb0"), emissiveIntensity: 0.35, roughness: 0.3, metalness: 0.5 }));
        m.position.copy(h.pos);
        m.userData = { kind: "host", label: h.label, apps: h.apps };
        live.add(m);
        picks.push(m);
      }
      // Open ports as towers on the computer: red when reachable from outside.
      s.listeners.slice(0, 12).forEach((l, i) => {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.35 + (l.exposed ? 0.25 : 0), 8), new THREE.MeshStandardMaterial({ color: l.exposed ? RISK : OK, emissive: l.exposed ? RISK : OK, emissiveIntensity: 0.7 }));
        tower.position.set(-0.65 + (i % 6) * 0.26, 0.35, 0.3 + Math.floor(i / 6) * 0.22);
        tower.userData = { kind: "port", listener: l };
        live.add(tower);
        picks.push(tower);
      });
      picks.push(pc, screen, ...router.children);
    };
    build();

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const fit = Math.max(8.2 / tan / camera.aspect, 6.2 / tan);
      camera.position.set(0, fit * 0.45, fit * 0.85);
      camera.lookAt(0, 2.0, 0);
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hovered: THREE.Object3D | null = null;
    let yaw = 0;
    let dragging: { x: number; yaw: number; moved: boolean } | null = null;
    const cnv = renderer.domElement;
    const at = (e: PointerEvent) => {
      const r = cnv.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObjects(picks, false)[0]?.object ?? null;
      return { hit, x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const describe = (o: THREE.Object3D, x: number, y: number): Hover | null => {
      const u = o.userData;
      const t = tr.current;
      if (u.kind === "app") {
        const a = u.app as NetApp;
        return { kind: "app", title: a.description || a.name, sub: t("network.map.appSub", { n: a.connections.length, concerns: a.concerns.length ? ` · ${t("network.map.concerns", { n: a.concerns.length })}` : "" }), x, y };
      }
      if (u.kind === "host") return { kind: "host", title: u.label, sub: (u.apps as string[]).slice(0, 3).join(", "), x, y };
      if (u.kind === "port") return { kind: "port", title: t("network.map.port", { port: u.listener.port }), sub: `${u.listener.name}${u.listener.exposed ? ` · ${t("network.map.exposed")}` : ""}`, x, y };
      if (u.kind === "router") return { kind: "router", title: t("network.map.router"), sub: data.current.adapters.find((a) => a.up && a.gateways.length)?.gateways[0] ?? "", x, y };
      if (u.kind === "pc") return { kind: "pc", title: t("network.map.pc"), sub: data.current.wifi[0]?.ssid ?? data.current.adapters.find((a) => a.up)?.name ?? "", x, y };
      return null;
    };
    const down = (e: PointerEvent) => (dragging = { x: e.clientX, yaw, moved: false });
    const move = (e: PointerEvent) => {
      if (dragging) {
        const dx = e.clientX - dragging.x;
        if (Math.abs(dx) > 3) dragging.moved = true;
        yaw = dragging.yaw + dx * 0.006;
      }
      const p = at(e);
      hovered = p.hit;
      cnv.style.cursor = dragging?.moved ? "grabbing" : p.hit?.userData.kind === "app" ? "pointer" : "grab";
      setHover(p.hit && !dragging?.moved ? describe(p.hit, p.x, p.y) : null);
    };
    const up = (e: PointerEvent) => {
      const was = dragging;
      dragging = null;
      if (was && !was.moved && e.target === cnv) {
        const p = at(e);
        if (p.hit?.userData.kind === "app") pickRef.current((p.hit.userData.app as NetApp).pid);
      }
    };
    const leave = () => {
      hovered = null;
      setHover(null);
    };
    cnv.addEventListener("pointerdown", down);
    cnv.addEventListener("pointermove", move);
    cnv.addEventListener("pointerleave", leave);
    window.addEventListener("pointerup", up);

    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(el);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = performance.now();
    let rebuilt = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden || document.documentElement.classList.contains("calm")) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (now - rebuilt > 2000) {
        build();
        rebuilt = now;
      }
      const turn = yaw + (reduced ? 0 : now / 60000);
      root.rotation.y += (turn - root.rotation.y) * 0.08;
      if (!reduced)
        for (const a of arcs)
          for (const p of a.packets) {
            p.userData.offset = (p.userData.offset + a.speed * dt) % 1;
            p.position.copy(a.curve.getPointAt(p.userData.offset));
          }
      live.children.forEach((o) => {
        if (o.userData.billboard) o.quaternion.copy(camera.quaternion);
        if (o.userData.kind === "app") o.scale.setScalar(o === hovered ? 1.35 : 1);
      });
      led.visible = reduced || Math.sin(now / 180) > -0.3;
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointerup", up);
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      glowTex.dispose();
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      el.removeChild(cnv);
    };
  }, []);

  return (
    <div className="relative h-[24rem] w-full overflow-hidden rounded-xl" data-testid="net-map">
      <div ref={box} className="absolute inset-0" />
      {hover && (
        <div className="glass-float pointer-events-none absolute z-10 max-w-[18rem] rounded-lg px-2.5 py-1.5 text-[0.75rem]" style={{ left: hover.x + 14, top: hover.y + 10 }}>
          <div className="truncate font-medium">{hover.title}</div>
          {hover.sub && <div className="truncate text-muted">{hover.sub}</div>}
        </div>
      )}
      <p className="pointer-events-none absolute bottom-1 left-2 text-[0.6875rem] text-muted">{t("network.map.hint")}</p>
    </div>
  );
}
