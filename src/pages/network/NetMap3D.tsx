import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { useTranslation } from "react-i18next";
import { Minus, Plus, RotateCcw, X } from "lucide-react";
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

type Kind = "app" | "host" | "router" | "pc" | "port";
type Hover = { kind: Kind; title: string; sub: string; x: number; y: number };
/** What a click on a node opens: what it is, the facts about it now, and why it is on the map. */
type Info = { kind: Kind; title: string; lines: string[]; about: string; tone?: "warn" | "risk"; pid?: number };

export function NetMap3D({ snapshot, onApp }: { snapshot: Snapshot; onApp: (pid: number) => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const data = useRef(snapshot);
  data.current = snapshot;
  const [hover, setHover] = useState<Hover | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const zoomBy = useRef<(f: number | null) => void>(() => {});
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
          // A counter that was reset reads negative for a moment: no traffic then, not a NaN speed.
          const raw = (c.rx ?? 0) + (c.tx ?? 0);
          const traffic = Number.isFinite(raw) && raw > 0 ? raw : 0;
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

    // The camera looks at the middle of the space from a distance that fits it; the wheel and the buttons
    // bring it closer or further, a vertical drag tilts it.
    const target = new THREE.Vector3(0, 2.0, 0);
    let dist = 20;
    let ele0 = 0.3;
    let zoom = 1;
    let zoomTo = 1;
    let pitch = 0;
    let yaw = 0;
    const place = () => {
      const ele = Math.min(1.3, Math.max(0.02, ele0 + pitch));
      const d = dist * zoom;
      camera.position.set(0, target.y + Math.sin(ele) * d, Math.cos(ele) * d);
      camera.lookAt(target);
    };
    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const fit = Math.max(8.2 / tan / camera.aspect, 6.2 / tan);
      const off = new THREE.Vector3(0, fit * 0.45 - target.y, fit * 0.85);
      dist = off.length();
      ele0 = Math.atan2(off.y, off.z);
      place();
      camera.updateProjectionMatrix();
    };
    zoomBy.current = (f) => {
      if (f === null) {
        zoomTo = 1;
        pitch = 0;
        yaw = 0;
      } else zoomTo = Math.min(1.8, Math.max(0.35, zoomTo * f));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hovered: THREE.Object3D | null = null;
    let chosen: THREE.Object3D | null = null;
    let dragging: { x: number; y: number; yaw: number; pitch: number; moved: boolean } | null = null;
    const cnv = renderer.domElement;
    const at = (e: PointerEvent) => {
      const r = cnv.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      let hit = ray.intersectObjects(picks, false)[0]?.object ?? null;
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      // Small things are hard to hit: the nearest node within a finger's width counts too.
      if (!hit) {
        let best = 22;
        const w = new THREE.Vector3();
        for (const o of picks) {
          o.getWorldPosition(w).project(camera);
          const d = Math.hypot(((w.x + 1) / 2) * r.width - x, ((1 - w.y) / 2) * r.height - y);
          if (w.z < 1 && d < best) {
            best = d;
            hit = o;
          }
        }
      }
      return { hit, x, y };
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
    const explain = (o: THREE.Object3D): Info | null => {
      const u = o.userData;
      const t = tr.current;
      const s = data.current;
      const about = (k: string) => t(`network.map.about.${k}`);
      if (u.kind === "app") {
        // The newest reading of the same program, not the one the node was built from.
        const a = s.apps.find((x) => x.pid === (u.app as NetApp).pid) ?? (u.app as NetApp);
        const hosts = [...new Set(a.connections.map((c) => c.host ?? c.ip))];
        return {
          kind: "app",
          title: a.description || a.name,
          lines: [
            t("network.map.appSub", { n: a.connections.length, concerns: "" }),
            ...(hosts.length ? [t("network.map.talksTo"), ...hosts.slice(0, 5).map((h) => `· ${h}`), ...(hosts.length > 5 ? [`· +${hosts.length - 5}`] : [])] : []),
            ...a.concerns.map((c) => t(`network.concern.${c}`)),
          ],
          about: about(a.concerns.length ? "appWarn" : "app"),
          tone: a.concerns.length > 1 ? "risk" : a.concerns.length ? "warn" : undefined,
          pid: a.pid,
        };
      }
      if (u.kind === "host") return { kind: "host", title: u.label, lines: [`${t("network.map.usedBy")} ${(u.apps as string[]).join(", ")}`], about: about("host") };
      if (u.kind === "port") {
        const l = u.listener;
        return { kind: "port", title: t("network.map.port", { port: l.port }), lines: [`${t("network.map.listens")} ${l.name}`], about: about(l.exposed ? "portOpen" : "port"), tone: l.exposed ? "risk" : undefined };
      }
      if (u.kind === "router") {
        const gw = s.adapters.find((a) => a.up && a.gateways.length)?.gateways[0];
        return { kind: "router", title: t("network.map.router"), lines: gw ? [`${t("network.map.gateway")} ${gw}`] : [], about: about("router") };
      }
      if (u.kind === "pc") {
        const net = s.wifi[0]?.ssid ?? s.adapters.find((a) => a.up)?.name;
        return {
          kind: "pc",
          title: t("network.map.pc"),
          lines: [...(net ? [`${t("network.map.network")} ${net}`] : []), t("network.map.counts", { apps: s.apps.filter((a) => a.connections.length).length, ports: s.listeners.length })],
          about: about("pc"),
        };
      }
      return null;
    };
    const down = (e: PointerEvent) => {
      dragging = { x: e.clientX, y: e.clientY, yaw, pitch, moved: false };
      cnv.setPointerCapture?.(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (dragging) {
        const dx = e.clientX - dragging.x;
        const dy = e.clientY - dragging.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) dragging.moved = true;
        yaw = dragging.yaw + dx * 0.006;
        pitch = Math.min(0.7, Math.max(-0.4, dragging.pitch + dy * 0.004));
      }
      const p = at(e);
      hovered = p.hit;
      cnv.style.cursor = dragging?.moved ? "grabbing" : p.hit ? "pointer" : "grab";
      setHover(p.hit && !dragging?.moved ? describe(p.hit, p.x, p.y) : null);
    };
    const up = (e: PointerEvent) => {
      const was = dragging;
      dragging = null;
      if (was && !was.moved && e.target === cnv) {
        const p = at(e);
        // A part tells what it is; the empty space closes the card.
        chosen = p.hit && p.hit.userData.kind === "router" ? router.children[0] : p.hit;
        setInfo(p.hit ? explain(p.hit) : null);
      }
    };
    const leave = () => {
      hovered = null;
      setHover(null);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo = Math.min(1.8, Math.max(0.35, zoomTo * Math.exp(e.deltaY * 0.0012)));
    };
    cnv.addEventListener("pointerdown", down);
    cnv.addEventListener("pointermove", move);
    cnv.addEventListener("pointerleave", leave);
    cnv.addEventListener("wheel", wheel, { passive: false });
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
      if (Math.abs(zoomTo - zoom) > 0.0005 || dragging) {
        zoom += (zoomTo - zoom) * 0.15;
        place();
      }
      if (!reduced)
        for (const a of arcs)
          for (const p of a.packets) {
            const next = (p.userData.offset + a.speed * dt) % 1;
            p.userData.offset = Number.isFinite(next) && next >= 0 ? next : 0;
            p.position.copy(a.curve.getPointAt(p.userData.offset));
          }
      live.children.forEach((o) => {
        if (o.userData.billboard) o.quaternion.copy(camera.quaternion);
        if (o.userData.kind === "app" || o.userData.kind === "host") o.scale.setScalar(o === chosen ? 1.5 : o === hovered ? 1.3 : 1);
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
      cnv.removeEventListener("wheel", wheel);
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      glowTex.dispose();
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      el.removeChild(cnv);
    };
  }, []);

  return (
    <div className="relative h-[clamp(20rem,56vh,40rem)] w-full overflow-hidden rounded-xl" data-testid="net-map">
      <div ref={box} className="absolute inset-0 touch-none" />
      {info && (
        <div className="absolute right-2 top-2 z-20 max-h-[calc(100%-1rem)] w-[19rem] max-w-[calc(100%-1rem)] overflow-y-auto rounded-xl border border-white/10 bg-[rgb(16_20_26/0.96)] p-3.5 text-[0.75rem] text-[#e6e9ee] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.7)]" data-testid="net-map-info">
          <div className="flex items-start gap-2">
            <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: info.tone === "risk" ? "#e0707a" : info.tone === "warn" ? "#f1b45b" : info.kind === "host" ? "#7c8fff" : info.kind === "port" ? "#4bc7b0" : "#64b9f5" }} />
            <div className="min-w-0 flex-1">
              {t(`network.map.kind.${info.kind}`) !== info.title && <div className="text-[0.6875rem] uppercase tracking-wide text-white/50">{t(`network.map.kind.${info.kind}`)}</div>}
              <div className="break-words text-[0.8125rem] font-semibold">{info.title}</div>
            </div>
            <button onClick={() => setInfo(null)} className="rounded p-0.5 text-white/50 hover:text-white" aria-label={t("network.map.close")}>
              <X size={14} />
            </button>
          </div>
          {info.lines.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-white/85">
              {info.lines.map((l, i) => (
                <li key={i} className={l.startsWith("· ") ? "truncate pl-1 text-white/60" : "break-words"} title={l}>
                  {l}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 leading-relaxed text-white/65">{info.about}</p>
          {info.pid !== undefined && (
            <button onClick={() => onApp(info.pid!)} className="mt-2.5 rounded-lg bg-white/10 px-2.5 py-1 text-[0.75rem] hover:bg-white/15">
              {t("network.map.openList")}
            </button>
          )}
        </div>
      )}
      <div className="absolute bottom-2 right-2 z-10 flex flex-col gap-1">
        {[
          { f: 0.8 as number | null, icon: Plus, label: "zoomIn" },
          { f: 1.25, icon: Minus, label: "zoomOut" },
          { f: null, icon: RotateCcw, label: "reset" },
        ].map(({ f, icon: I, label }) => (
          <button key={label} onClick={() => zoomBy.current(f)} className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[rgb(16_20_26/0.9)] text-white/70 hover:bg-[rgb(32_40_51/0.95)] hover:text-white" title={t(`network.map.${label}`)} aria-label={t(`network.map.${label}`)} data-testid={`net-map-${label}`}>
            <I size={15} />
          </button>
        ))}
      </div>
      {hover && !info && (
        <div className="pointer-events-none absolute z-10 max-w-[18rem] rounded-lg border border-white/10 bg-[rgb(16_20_26/0.94)] px-2.5 py-1.5 text-[0.75rem] text-[#e6e9ee]" style={{ left: hover.x + 14, top: hover.y + 10 }}>
          <div className="truncate font-medium">{hover.title}</div>
          {hover.sub && <div className="truncate text-white/55">{hover.sub}</div>}
        </div>
      )}
      <p className="pointer-events-none absolute bottom-1 left-2 right-12 text-[0.6875rem] text-muted">{t("network.map.hint")}</p>
    </div>
  );
}
