/**
 * Development only: lets the phone app's screens run in a desktop browser against a real DelphEye on the
 * home network. Requests go straight to the PC (as plain-text bodies, so the browser needs no preflight);
 * Android's own parts (Wi-Fi scans, the camera, the background watch) answer with nothing. Never part of
 * the app's build: main.tsx loads it only under `vite dev` outside Tauri.
 */
const pc = localStorage.getItem("stub.pc") ?? "192.168.50.181";

/**
 * `localStorage["stub.fake"] = "1"`: a made-up home (a PC, a laptop, a server, devices on the network) answers
 * instead of a real PC — to look at screens that need the secure link, which only the app's Rust core speaks.
 */
const FAKE = localStorage.getItem("stub.fake") === "1";
const fake = {
  roles: { "10.0.0.2:47811": { role: "centre", centre: "Home-PC", at: 0 }, "10.0.0.3:47811": { role: "centre", centre: "", at: 0 }, "10.0.0.4:47812": { role: "centre", centre: "", at: 0 } } as Record<string, any>,
  groups: [] as any[],
  devices: [
    { mac: "AA:00:00:00:00:01", ip: "10.0.0.1", name: "Router", kind: "router", gateway: true, online: true, firstSeen: 1, trust: "", ports: [] },
    { mac: "AA:00:00:00:00:02", ip: "10.0.0.2", name: "Home-PC", kind: "pc", thisPc: true, online: true, firstSeen: 1, trust: "mine", ports: [] },
    { mac: "AA:00:00:00:00:10", ip: "10.0.0.10", name: "Kid tablet", kind: "phone", online: true, firstSeen: 1, trust: "", ports: [] },
    { mac: "AA:00:00:00:00:11", ip: "10.0.0.11", name: "Hall camera", kind: "camera", online: true, firstSeen: 1, trust: "", ports: [554] },
    { mac: "AA:00:00:00:00:12", ip: "10.0.0.12", name: "Yard camera", kind: "camera", online: false, firstSeen: 1, trust: "", ports: [554] },
    { mac: "AA:00:00:00:00:13", ip: "10.0.0.13", name: "TV", kind: "tv", online: true, firstSeen: 1, trust: "family", ports: [] },
  ] as any[],
};
function fakeAnswer(url: string, body: any): unknown {
  const at = url.replace("http://", "").split("/")[0];
  const path = "/" + url.replace("http://", "").split("/").slice(1).join("/");
  const name = at.startsWith("10.0.0.2") ? "Home-PC" : at.startsWith("10.0.0.3") ? "Laptop" : "nas-server";
  const view = () => ({ devices: fake.devices, nets: [], lastScan: Date.now() / 1000, upnp: null, canary: true, canaryPorts: [23], signins: true, forecast: [], learnedAt: 0, role: fake.roles[at], groups: fake.groups });
  switch (path) {
    case "/ask":
      return {
        via: "model",
        text: "**Удома все спокійно** — 3 пристрої на зв'язку, загроз немає.\n\n## Пристрої\n| Пристрій | Стан | Навантаження |\n|---|---|--:|\n| Home-PC | працює | 14% |\n| Laptop | спить | — |\n| nas-server | працює | 3% |\n\n## Що було вночі\n- О 02:14 з'явився **новий пристрій** — схоже, телефон гостя\n- Диск `C:` заповнений на *71%*\n  - за тиждень +2 ГБ\n\n```chart\n{\"type\":\"bar\",\"title\":\"Навантаження ЦП\",\"unit\":\"%\",\"labels\":[\"Home-PC\",\"nas-server\"],\"values\":[14,3]}\n```\n\n> Нічого робити не треба. Якщо пристрій о 02:14 не ваш — відкрий «Пристрої».",
      };
    case "/hello":
      return { app: at.endsWith("47812") ? "delpheye-agent" : "delpheye", name, link: [1] };
    case "/status":
      return { name, cpu: 12, ram: 40, cpuTemp: 51, diskFree: 2e11, diskTotal: 5e11, uptime: 3600, on: Date.now() / 1000 - 3600, role: fake.roles[at], protection: { off: [] }, addresses: [at.split(":")[0]] };
    case "/alerts":
      return { alerts: [] };
    case "/home":
      return { home: view(), alerts: [] };
    case "/role/set":
      fake.roles[at] = { role: body.role, centre: body.centre, at: Math.floor(Date.now() / 1000) };
      return { role: fake.roles[at] };
    case "/home/groups":
      if (body.groups) fake.groups = body.groups.map((g: any, i: number) => ({ ...g, id: g.id || `g${Date.now()}${i}` }));
      return { groups: fake.groups };
    case "/home/group/act": {
      const g = fake.groups.find((x) => x.id === body.id);
      if (g && body.action === "quiet") g.quiet = !!body.on;
      if (g && body.action === "trust") for (const d of fake.devices) if (g.macs.includes(d.mac)) d.trust = body.trust;
      return { groups: fake.groups, home: view() };
    }
    default:
      return {};
  }
}

async function invoke(cmd: string, args: Record<string, any> = {}): Promise<unknown> {
  if (FAKE && cmd === "call") return fakeAnswer(args.url, args.body ?? {});
  if (FAKE && cmd === "link_keys") return { private: "stub", public: "stub", version: 1 };
  if (FAKE && cmd === "link_fingerprint") return "FAKE-0000-0000";
  switch (cmd) {
    case "call": {
      const r = await fetch(args.url, { method: args.body ? "POST" : "GET", body: args.body ? JSON.stringify(args.body) : undefined, headers: { "Content-Type": "text/plain" } });
      const v = await r.json().catch(() => null);
      if (!r.ok) throw new Error(v?.error ?? `status ${r.status}`);
      return v;
    }
    case "find_pc":
      return { found: [{ host: pc, port: 47811 }], hosts: [pc], device: "Browser test" };
    case "wifi_permission":
      return { nearby: "granted", location: "granted" };
    case "wifi_scan":
      return { results: [], started: false };
    case "watch":
      return { running: false };
    case "watch_state":
      return { running: false, on: false };
    case "plugin:notification|is_permission_granted":
      return true;
    case "plugin:notification|request_permission":
      return "granted";
    default:
      if (cmd.startsWith("plugin:notification")) return null;
      throw new Error(`not in the browser: ${cmd}`);
  }
}

export {};

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ ={ invoke, transformCallback: () => 0, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } };
