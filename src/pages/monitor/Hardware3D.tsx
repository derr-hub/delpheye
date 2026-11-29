import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { useTranslation } from "react-i18next";
import { find, useMonitor } from "../../lib/monitor";
import { useMetrics } from "../../lib/metrics";

/**
 * The computer as a laptop's main board, modelled in detail: the processor and graphics dies on their
 * packages with memory chips around the graphics, heat pipes running to fin stacks and two fans, memory
 * sticks with their chips and gold contacts, the M.2 drive, the battery cells, and the small parts that
 * cover a real board. Each part glows by its own temperature or load. It is a way in: hover names a part
 * and shows its reading, a click goes to its card, dragging turns the board. It sleeps when not on screen,
 * while a game is in front and when Windows asks for less motion.
 */
type PartId = "cpu" | "gpu" | "ram" | "disk" | "battery" | "fans";

const COOL = new THREE.Color("#4bc7b0");
const WARM = new THREE.Color("#f1b45b");
const HOT = new THREE.Color("#e0606a");
const heat = (k: number) => {
  const v = Math.max(0, Math.min(1, k));
  return v < 0.5 ? COOL.clone().lerp(WARM, v * 2) : WARM.clone().lerp(HOT, (v - 0.5) * 2);
};

/** A mesh of many equal boxes, placed by a list of [x, y, z, sx, sy, sz, rotY]. */
function boxes(list: number[][], mat: THREE.Material, round = 0) {
  const geo = round ? new RoundedBoxGeometry(1, 1, 1, 2, round) : new THREE.BoxGeometry(1, 1, 1);
  const m = new THREE.InstancedMesh(geo, mat, list.length);
  const o = new THREE.Object3D();
  list.forEach(([x, y, z, sx, sy, sz, ry = 0], i) => {
    o.position.set(x, y, z);
    o.scale.set(sx, sy, sz);
    o.rotation.set(0, ry, 0);
    o.updateMatrix();
    m.setMatrixAt(i, o.matrix);
  });
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** A fan: housing ring, floor, hub and curved tilted blades; returns the part that turns. */
function fan(r: number, mat: { housing: THREE.Material; blade: THREE.Material; hub: THREE.Material }) {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.06, 0.07, 10, 48), mat.housing);
  ring.rotation.x = Math.PI / 2;
  g.add(ring);
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.12, r + 0.12, 0.04, 48), mat.housing);
  floor.position.y = -0.09;
  g.add(floor);
  const rotor = new THREE.Group();
  rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.32, r * 0.34, 0.14, 32), mat.hub));
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.quadraticCurveTo(r * 0.35, r * 0.12, r * 0.66, r * 0.02);
  s.lineTo(r * 0.64, -r * 0.08);
  s.quadraticCurveTo(r * 0.32, -r * 0.02, 0, -r * 0.09);
  const bladeGeo = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: false });
  const n = 13;
  for (let i = 0; i < n; i++) {
    const b = new THREE.Mesh(bladeGeo, mat.blade);
    b.rotation.x = -Math.PI / 2 + 0.35;
    b.position.set(r * 0.3, 0, 0);
    const arm = new THREE.Group();
    arm.rotation.y = -(i / n) * Math.PI * 2;
    arm.add(b);
    rotor.add(arm);
  }
  g.add(rotor);
  return { group: g, rotor };
}

export function Hardware3D({ onPick }: { onPick: (id: PartId) => void }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ id: PartId; x: number; y: number } | null>(null);
  const state = useRef<Record<PartId, number>>({ cpu: 0, gpu: 0, ram: 0, disk: 0, battery: 0, fans: 0 });
  const values = useRef<Record<PartId, string>>({ cpu: "—", gpu: "—", ram: "—", disk: "—", battery: "—", fans: "—" });
  const pick = useRef(onPick);
  pick.current = onPick;

  const frame = useMonitor((s) => s.frame);
  const m = useMetrics((s) => s.current);
  useEffect(() => {
    const th = frame?.throttle;
    const gpus = frame?.hardware.filter((h) => h.type.startsWith("Gpu")) ?? [];
    const gpu = gpus.find((h) => h.type === "GpuNvidia" || h.type === "GpuAmd") ?? gpus[0];
    const gt = find(gpu, "Temperature", "GPU Core")?.value ?? null;
    const gl = find(gpu, "Load", "GPU Core", "D3D 3D")?.value ?? null;
    const bat = frame?.hardware.find((h) => h.type === "Battery");
    const level = find(bat, "Level", "Charge Level")?.value ?? null;
    const mem = m ? m.memUsed / Math.max(1, m.memTotal) : 0;
    const d0 = m?.disks[0];
    const disk = d0 ? 1 - d0.available / Math.max(1, d0.total) : 0;
    const rpm = frame?.hardware.flatMap((h) => h.sensors.filter((s) => s.type === "Fan")).map((s) => s.value) ?? [];
    state.current = {
      cpu: th?.temp ? (th.temp - 55) / 40 : (m?.cpuUsage ?? 0) / 100,
      gpu: gt !== null ? (gt - 50) / 40 : 0,
      ram: (mem - 0.6) / 0.35,
      disk: (disk - 0.75) / 0.2,
      battery: level !== null ? (35 - level) / 35 : 0,
      // Without a fan sensor the fans follow the processor's heat, as they do.
      fans: rpm.length ? Math.max(...rpm) / 6000 : Math.max(0.15, th?.temp ? (th.temp - 45) / 50 : 0.2),
    };
    values.current = {
      cpu: th?.temp ? `${Math.round(th.temp)} °C · ${Math.round(m?.cpuUsage ?? 0)}%` : `${Math.round(m?.cpuUsage ?? 0)}%`,
      gpu: gt !== null ? `${Math.round(gt)} °C${gl !== null ? ` · ${Math.round(gl)}%` : ""}` : "—",
      ram: `${Math.round(mem * 100)}%`,
      disk: d0 ? `${Math.round(disk * 100)}%` : "—",
      battery: level !== null ? `${Math.round(level)}%` : "—",
      fans: rpm.length ? `${Math.round(Math.max(...rpm))} rpm` : t("monitor.part.fansNoSensor"),
    };
  }, [frame, m, t]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    Object.assign(renderer.domElement.style, { width: "100%", height: "100%", display: "block" });
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    const camera = new THREE.PerspectiveCamera(30, 2, 0.1, 100);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-5, 9, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -7, right: 7, top: 5, bottom: -5 });
    scene.add(key, new THREE.HemisphereLight(0xbfd8ff, 0x0a0f16, 0.45));

    // A real board is dark solder mask, copper, silicon, aluminium and gold.
    const M = {
      pcb: new THREE.MeshStandardMaterial({ color: "#0e1a17", roughness: 0.55, metalness: 0.15 }),
      trace: new THREE.MeshStandardMaterial({ color: "#2f5a4c", roughness: 0.4, metalness: 0.6 }),
      substrate: new THREE.MeshStandardMaterial({ color: "#1c3b2c", roughness: 0.5, metalness: 0.2 }),
      die: new THREE.MeshStandardMaterial({ color: "#9aa6b2", roughness: 0.18, metalness: 0.95 }),
      chip: new THREE.MeshStandardMaterial({ color: "#121417", roughness: 0.6, metalness: 0.2 }),
      copper: new THREE.MeshStandardMaterial({ color: "#c27a4a", roughness: 0.3, metalness: 1 }),
      alu: new THREE.MeshStandardMaterial({ color: "#a9b3bd", roughness: 0.32, metalness: 1 }),
      gold: new THREE.MeshStandardMaterial({ color: "#d6a842", roughness: 0.25, metalness: 1 }),
      housing: new THREE.MeshStandardMaterial({ color: "#1a1f26", roughness: 0.45, metalness: 0.3 }),
      blade: new THREE.MeshStandardMaterial({ color: "#20262e", roughness: 0.5, metalness: 0.1, side: THREE.DoubleSide }),
      hub: new THREE.MeshStandardMaterial({ color: "#2b323b", roughness: 0.35, metalness: 0.5 }),
      cap: new THREE.MeshStandardMaterial({ color: "#7d8791", roughness: 0.3, metalness: 0.9 }),
      inductor: new THREE.MeshStandardMaterial({ color: "#2a2d31", roughness: 0.7, metalness: 0.3 }),
      cell: new THREE.MeshStandardMaterial({ color: "#1d2b3d", roughness: 0.4, metalness: 0.25 }),
      label: new THREE.MeshStandardMaterial({ color: "#d9dde2", roughness: 0.8, metalness: 0 }),
    };

    const root = new THREE.Group();
    scene.add(root);
    const parts: Record<PartId, THREE.Group> = { cpu: new THREE.Group(), gpu: new THREE.Group(), ram: new THREE.Group(), disk: new THREE.Group(), battery: new THREE.Group(), fans: new THREE.Group() };
    for (const [id, g] of Object.entries(parts)) {
      g.userData.id = id;
      root.add(g);
    }

    // The board: rounded corners and the screw holes real boards have.
    const W = 10.4;
    const D = 6.2;
    const shape = new THREE.Shape();
    const rr = 0.35;
    shape.moveTo(-W / 2 + rr, -D / 2);
    shape.lineTo(W / 2 - rr, -D / 2);
    shape.quadraticCurveTo(W / 2, -D / 2, W / 2, -D / 2 + rr);
    shape.lineTo(W / 2, D / 2 - rr);
    shape.quadraticCurveTo(W / 2, D / 2, W / 2 - rr, D / 2);
    shape.lineTo(-W / 2 + rr, D / 2);
    shape.quadraticCurveTo(-W / 2, D / 2, -W / 2, D / 2 - rr);
    shape.lineTo(-W / 2, -D / 2 + rr);
    shape.quadraticCurveTo(-W / 2, -D / 2, -W / 2 + rr, -D / 2);
    for (const [x, z] of [[-4.8, -2.7], [4.8, -2.7], [-4.8, 2.7], [4.8, 2.7]]) {
      const h = new THREE.Path();
      h.absarc(x, z, 0.13, 0, Math.PI * 2, true);
      shape.holes.push(h);
    }
    const pcb = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 }), M.pcb);
    pcb.rotation.x = Math.PI / 2;
    pcb.position.y = 0.06;
    pcb.receiveShadow = true;
    root.add(pcb);
    const top = 0.09;
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const traces: number[][] = [];
    for (let i = 0; i < 140; i++) {
      // Kept inside the board's edge, with a margin.
      const len = 0.4 + rnd() * 2.2;
      const horiz = rnd() > 0.5;
      const x = horiz ? -W / 2 + 0.3 + len / 2 + rnd() * (W - 0.6 - len) : -W / 2 + 0.4 + rnd() * (W - 0.8);
      const z = horiz ? -D / 2 + 0.4 + rnd() * (D - 0.8) : -D / 2 + 0.3 + len / 2 + rnd() * Math.max(0, D - 0.6 - len);
      traces.push(horiz ? [x, top, z, len, 0.004, 0.025] : [x, top, z, 0.025, 0.004, Math.min(len, D - 0.6)]);
    }
    root.add(boxes(traces, M.trace));

    // Processor: substrate, the die and its capacitors.
    const cpuAt = { x: -1.1, z: -0.6 };
    const cpuSub = new THREE.Mesh(new RoundedBoxGeometry(1.6, 0.08, 1.15, 2, 0.02), M.substrate);
    cpuSub.position.set(cpuAt.x, top + 0.04, cpuAt.z);
    const cpuDie = new THREE.Mesh(new RoundedBoxGeometry(0.95, 0.06, 0.62, 2, 0.01), M.die.clone());
    cpuDie.position.set(cpuAt.x - 0.1, top + 0.11, cpuAt.z);
    parts.cpu.add(cpuSub, cpuDie, boxes([[cpuAt.x + 0.6, top + 0.1, cpuAt.z - 0.3, 0.18, 0.04, 0.12], [cpuAt.x + 0.6, top + 0.1, cpuAt.z + 0.3, 0.18, 0.04, 0.12], [cpuAt.x + 0.6, top + 0.1, cpuAt.z, 0.18, 0.04, 0.12]], M.chip));
    // Graphics: a larger package with six memory chips around it.
    const gpuAt = { x: 1.9, z: -0.7 };
    const gpuSub = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.08, 1.5, 2, 0.02), M.substrate);
    gpuSub.position.set(gpuAt.x, top + 0.04, gpuAt.z);
    const gpuDie = new THREE.Mesh(new RoundedBoxGeometry(0.85, 0.06, 0.85, 2, 0.01), M.die.clone());
    gpuDie.position.set(gpuAt.x, top + 0.11, gpuAt.z);
    const vram: number[][] = [];
    for (const [dx, dz] of [[-1.15, -0.45], [-1.15, 0.45], [1.15, -0.45], [1.15, 0.45], [0, -1.2], [0, 1.2]]) vram.push([gpuAt.x + dx, top + 0.05, gpuAt.z + dz, dx ? 0.5 : 0.62, 0.08, dx ? 0.62 : 0.5]);
    parts.gpu.add(gpuSub, gpuDie, boxes(vram, M.chip, 0.015));
    // Power stages: inductors in rows with capacitors beside them.
    const vrm: number[][] = [];
    const caps: number[][] = [];
    for (let i = 0; i < 7; i++) {
      vrm.push([-2.2 + i * 0.32, top + 0.1, -2.0, 0.26, 0.2, 0.26]);
      caps.push([-2.2 + i * 0.32, top + 0.07, -2.42, 0.12, 0.14, 0.12]);
    }
    for (let i = 0; i < 5; i++) {
      vrm.push([0.9 + i * 0.32, top + 0.1, -2.15, 0.26, 0.2, 0.26]);
      caps.push([0.9 + i * 0.32, top + 0.07, -2.55, 0.12, 0.14, 0.12]);
    }
    root.add(boxes(vrm, M.inductor, 0.03), boxes(caps, M.cap, 0.03));
    // Tiny parts scattered over the board.
    const smd: number[][] = [];
    for (let i = 0; i < 220; i++) {
      const x = -W / 2 + 0.5 + rnd() * (W - 1);
      const z = -D / 2 + 0.5 + rnd() * (D - 1);
      if (Math.abs(x - cpuAt.x) < 1.2 && Math.abs(z - cpuAt.z) < 1) continue;
      if (Math.abs(x - gpuAt.x) < 1.7 && Math.abs(z - gpuAt.z) < 1.7) continue;
      smd.push([x, top + 0.015, z, 0.06 + rnd() * 0.06, 0.03, 0.03 + rnd() * 0.04, rnd() > 0.5 ? Math.PI / 2 : 0]);
    }
    root.add(boxes(smd, M.chip));

    // Memory: two SO-DIMM sticks in their slots, chips on top and gold fingers at the edge.
    for (const [k, z] of [[0, 0.75], [1, 1.55]] as const) {
      const y = top + 0.32 + k * 0.08;
      const stick = new THREE.Mesh(new RoundedBoxGeometry(2.7, 0.05, 0.7, 2, 0.02), M.pcb);
      stick.position.set(-3.1, y, z);
      const chips: number[][] = [];
      for (let i = 0; i < 4; i++) chips.push([-4.0 + i * 0.6, y + 0.06, z - 0.05, 0.42, 0.05, 0.38]);
      const fingers: number[][] = [];
      for (let i = 0; i < 26; i++) fingers.push([-4.35 + i * 0.1, y + 0.03, z + 0.3, 0.06, 0.01, 0.1]);
      const slot = new THREE.Mesh(new RoundedBoxGeometry(2.8, 0.26, 0.24, 2, 0.04), M.housing);
      slot.position.set(-3.1, top + 0.13, z + 0.32);
      parts.ram.add(stick, boxes(chips, M.chip, 0.01), boxes(fingers, M.gold), slot);
    }

    // The M.2 drive: controller, memory and its label.
    const ssd = new THREE.Mesh(new RoundedBoxGeometry(2.2, 0.04, 0.55, 2, 0.02), M.pcb);
    ssd.position.set(2.6, top + 0.06, 1.55);
    const label = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.005, 0.42), M.label);
    label.position.set(2.75, top + 0.135, 1.55);
    parts.disk.add(ssd, boxes([[1.85, top + 0.1, 1.55, 0.36, 0.05, 0.36], [2.45, top + 0.1, 1.55, 0.5, 0.06, 0.44], [3.05, top + 0.1, 1.55, 0.5, 0.06, 0.44]], M.chip, 0.01), label);

    // The battery: three cells in their wrap along the front edge.
    const cellMat = M.cell.clone();
    for (let i = 0; i < 3; i++) {
      const cell = new THREE.Mesh(new RoundedBoxGeometry(2.1, 0.34, 1.0, 3, 0.1), cellMat);
      cell.position.set(-2.6 + i * 2.2, top + 0.17, 2.6);
      cell.castShadow = true;
      parts.battery.add(cell);
    }

    // Cooling: heat pipes from the dies to two fin stacks, each in front of a fan.
    const pipeMat = M.copper.clone();
    const pipe = (pts: number[][]) => {
      const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
      const p = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, 0.075, 12, false), pipeMat);
      p.castShadow = true;
      parts.fans.add(p);
    };
    pipe([[-4.3, 0.42, -1.6], [-3.2, 0.36, -1.0], [-1.6, 0.27, -0.6], [0.6, 0.27, -0.7], [2.4, 0.27, -0.75], [4.2, 0.42, -1.6]]);
    pipe([[-4.3, 0.42, -1.85], [-2.8, 0.34, -1.3], [-1.0, 0.27, -0.45], [1.4, 0.27, -0.5], [3.2, 0.34, -1.2], [4.3, 0.42, -1.85]]);
    pipe([[-0.6, 0.27, -0.75], [1.0, 0.27, -0.95], [2.6, 0.27, -0.95], [4.25, 0.42, -2.05]]);
    parts.fans.add(boxes([[cpuAt.x - 0.1, top + 0.17, cpuAt.z, 1.05, 0.04, 0.72], [gpuAt.x, top + 0.17, gpuAt.z, 0.95, 0.04, 0.95]], pipeMat, 0.01));
    for (const x of [-4.75, 4.75]) {
      const fins: number[][] = [];
      for (let i = 0; i < 34; i++) fins.push([x, 0.42, -2.6 + i * 0.045, 0.32, 0.5, 0.018]);
      parts.fans.add(boxes(fins, M.alu));
    }
    const fanL = fan(0.95, M);
    fanL.group.position.set(-3.75, 0.32, -1.65);
    const fanR = fan(0.95, M);
    fanR.group.position.set(3.75, 0.32, -1.65);
    parts.fans.add(fanL.group, fanR.group);

    // A soft glow under each part, the colour of its state.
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
    const glows = {} as Record<PartId, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>;
    const glowAt: Record<PartId, number[]> = { cpu: [cpuAt.x, cpuAt.z, 2.4, 2], gpu: [gpuAt.x, gpuAt.z, 3, 3], ram: [-3.1, 1.15, 3.4, 2], disk: [2.6, 1.55, 2.8, 1.2], battery: [0, 2.6, 7, 1.6], fans: [0, -1.7, 10, 1.6] };
    for (const [id, [x, z, w, d]] of Object.entries(glowAt) as [PartId, number[]][]) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x, top + 0.02, z);
      root.add(mesh);
      glows[id] = mesh;
    }

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      // Far enough that the whole board fits, whatever the card's shape.
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const fit = Math.max(5.7 / tan / camera.aspect, 3.5 / tan);
      camera.position.set(0, fit * 0.72, fit * 0.7);
      camera.lookAt(0, 0, 0.15);
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    // Hover, click, and a gentle drag to turn the board.
    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hovered: PartId | null = null;
    let yaw = 0;
    let dragging: { x: number; yaw: number; moved: boolean } | null = null;
    const partOf = (o: THREE.Object3D | null): PartId | null => {
      for (let x = o; x; x = x.parent) if (x.userData.id) return x.userData.id as PartId;
      return null;
    };
    const cnv = renderer.domElement;
    const at = (e: PointerEvent) => {
      const r = cnv.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObjects(Object.values(parts), true)[0];
      return { id: partOf(hit?.object ?? null), x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => (dragging = { x: e.clientX, yaw, moved: false });
    const move = (e: PointerEvent) => {
      if (dragging) {
        const dx = e.clientX - dragging.x;
        if (Math.abs(dx) > 3) dragging.moved = true;
        yaw = Math.max(-0.7, Math.min(0.7, dragging.yaw + dx * 0.006));
      }
      const p = at(e);
      hovered = p.id;
      cnv.style.cursor = dragging?.moved ? "grabbing" : p.id ? "pointer" : "grab";
      setHover(p.id && !dragging?.moved ? { id: p.id, x: p.x, y: p.y } : null);
    };
    const up = (e: PointerEvent) => {
      const was = dragging;
      dragging = null;
      if (was && !was.moved && e.target === cnv) {
        const p = at(e);
        if (p.id) pick.current(p.id);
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
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const calm = document.documentElement.classList.contains("calm");
      if (!visible || document.hidden || calm) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const turn = (reduced ? 0 : Math.sin(now / 11000) * 0.12) + yaw;
      root.rotation.y += (turn - root.rotation.y) * 0.08;
      const s = state.current;
      const k = (id: PartId) => Math.max(0, Math.min(1, s[id]));
      for (const id of Object.keys(parts) as PartId[]) {
        const lit = hovered === id;
        const g = glows[id].material;
        g.color.lerp(heat(k(id)), 0.08);
        const want = (lit ? 0.55 : 0) + (id === "fans" ? 0 : 0.12 + k(id) * 0.6);
        g.opacity += (want - g.opacity) * 0.1;
        parts[id].position.y += ((lit ? 0.12 : 0) - parts[id].position.y) * 0.15;
      }
      // Dies, pipes and cells glow with heat, the way hot metal would in a thermal camera.
      (cpuDie.material as THREE.MeshStandardMaterial).emissive.lerp(heat(k("cpu")).multiplyScalar(0.05 + k("cpu") * 0.8), 0.08);
      (gpuDie.material as THREE.MeshStandardMaterial).emissive.lerp(heat(k("gpu")).multiplyScalar(0.05 + k("gpu") * 0.8), 0.08);
      pipeMat.emissive.lerp(heat(Math.max(k("cpu"), k("gpu"))).multiplyScalar(Math.max(k("cpu"), k("gpu")) * 0.35), 0.05);
      cellMat.emissive.lerp(heat(k("battery")).multiplyScalar(k("battery") * 0.4), 0.08);
      if (!reduced) {
        const spin = (3 + k("fans") * 30) * dt;
        fanL.rotor.rotation.y += spin;
        fanR.rotor.rotation.y -= spin;
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointerup", up);
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      Object.values(M).forEach((x) => x.dispose());
      glowTex.dispose();
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      el.removeChild(cnv);
    };
  }, []);

  return (
    <div className="relative h-[20rem] w-full overflow-hidden rounded-xl" data-testid="hardware-3d">
      <div ref={box} className="absolute inset-0" />
      {hover && (
        <div className="glass-float pointer-events-none absolute z-10 rounded-lg px-2.5 py-1.5 text-[0.75rem]" style={{ left: hover.x + 14, top: hover.y + 10 }}>
          <div className="font-medium">{t(`monitor.part.${hover.id}`)}</div>
          <div className="num text-muted">{values.current[hover.id]}</div>
        </div>
      )}
      <p className="pointer-events-none absolute bottom-1 left-2 text-[0.6875rem] text-muted">{t("monitor.part.hint")}</p>
    </div>
  );
}
