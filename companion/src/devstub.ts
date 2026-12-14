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
// "?demo" in the address: the made-up home at once, with its three devices (to show the app in a browser).
if (new URLSearchParams(location.search).has("demo")) {
  localStorage.setItem("stub.fake", "1");
  if (!localStorage.getItem("companion.nodes"))
    localStorage.setItem("companion.nodes", JSON.stringify([
      { id: "10.0.0.2:47811", host: "10.0.0.2", port: 47811, token: "t1", kind: "pc", name: "Home-PC" },
      { id: "10.0.0.3:47811", host: "10.0.0.3", port: 47811, token: "t2", kind: "pc", name: "Laptop" },
      { id: "10.0.0.4:47812", host: "10.0.0.4", port: 47812, token: "t3", kind: "linux", name: "nas-server" },
    ]));
}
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
      if (/закрий|close/i.test(body.question ?? ""))
        return { via: "rules", text: "Ось що я зроблю — підтвердь у картці нижче.", plans: [{ kind: "core-plan", skill: "close_app", args: { pids: [4120, 4188], name: "steam" }, title: "Закрити steam.exe, steamwebhelper.exe", lines: ["Процесів: 2. Вікна отримають «закрити» — програма ще може спитати про збереження."], warn: null }] };
      return {
        via: "model",
        text: "**Удома все спокійно** — 3 пристрої на зв'язку, загроз немає.\n\n## Пристрої\n| Пристрій | Стан | Навантаження |\n|---|---|--:|\n| Home-PC | працює | 14% |\n| Laptop | спить | — |\n| nas-server | працює | 3% |\n\n## Що було вночі\n- О 02:14 з'явився **новий пристрій** — схоже, телефон гостя\n- Диск `C:` заповнений на *71%*\n  - за тиждень +2 ГБ\n\n```chart\n{\"type\":\"bar\",\"title\":\"Навантаження ЦП\",\"unit\":\"%\",\"labels\":[\"Home-PC\",\"nas-server\"],\"values\":[14,3]}\n```\n\n> Нічого робити не треба. Якщо пристрій о 02:14 не ваш — відкрий «Пристрої».",
      };
    case "/hello":
      return { app: at.endsWith("47812") ? "delpheye-agent" : "delpheye", name, link: [1] };
    case "/status": {
      // Numbers that live, so the lines move; the main PC is in a game.
      const t = Date.now() / 1000;
      const main = at.startsWith("10.0.0.2");
      const wave = (k: number, a: number, b: number) => Math.round(a + (b - a) * (0.5 + 0.5 * Math.sin(t / k)) + Math.random() * 6);
      return {
        name, cpu: main ? wave(7, 35, 70) : wave(11, 4, 18), ram: main ? 58 : 34, gpu: main ? wave(5, 80, 97) : null, cpuTemp: main ? wave(9, 62, 74) : 47, gpuTemp: main ? wave(8, 66, 76) : null,
        fps: main ? wave(4, 128, 150) : null, game: main ? { name: "Cyber Racer", minutes: 47 } : null, gameMode: main, gameModeAllowed: true,
        wake: [{ mac: "AA:BB:CC:DD:EE:01", ip: at.split(":")[0], kind: "ethernet" }], diskFree: 2e11, diskTotal: 5e11, uptime: 3600 * 5, on: t - 3600 * 5, role: fake.roles[at], protection: { off: [], hit: null }, addresses: [at.split(":")[0]],
        busy: [{ name: main ? "CyberRacer.exe" : "chrome.exe", cpu: 22, memory: 2.1e9 }, { name: "Discord.exe", cpu: 3, memory: 4e8 }], lastAlert: null,
      };
    }
    case "/disk": {
      const drives = [{ mount: "C:\\", name: "System", total: 5e11, available: 7.3e10, removable: false }, { mount: "D:\\", name: "Games", total: 2e12, available: 9e11, removable: false }];
      if (!body.drive) return { drives, busy: false, folder: null, error: null };
      if (body.drive.startsWith("D")) return { drives, busy: false, folder: null, error: "no-index" };
      const kids: Record<number, [string, number, boolean][]> = {
        0: [["Users", 2.1e11, true], ["Program Files", 9e10, true], ["Windows", 3.2e10, true], ["pagefile.sys", 1.6e10, false], ["ProgramData", 8e9, true]],
        1: [["Danii", 2e11, true], ["Public", 1e10, true]],
        11: [["Videos", 9e10, true], ["Downloads", 6e10, true], ["AppData", 4e10, true], ["Desktop", 1e10, true]],
      };
      const id = body.id ?? 0;
      const list = kids[id] ?? [["big-file.mkv", 8e9, false], ["photos", 2e9, true]];
      return { drives, busy: false, error: null, folder: { trail: [{ id: 0, name: "C:" }, ...(id ? [{ id, name: "…" }] : [])], item: { id, name: "C:", path: id ? "C:\\Users" : "C:\\", isDir: true, size: list.reduce((a, b) => a + b[1], 0), files: 0 }, children: list.map(([n, sz, d], i) => ({ id: id * 10 + i + 1, name: n, path: n, isDir: d, size: sz, files: 1 })), moreCount: 120, moreBytes: 3e9 } };
    }
    case "/games": {
      const d = Math.floor(Date.now() / 1000);
      return { sessions: [
        { name: "Cyber Racer", start: d - 7200, end: d - 3600, minutes: 62, fpsAvg: 141, fpsLow: 88, cpuTempMax: 78, gpuTempMax: 74, hotSeconds: 0, stutters: 3, drops: [{ t: d - 5000, from: 140, to: 61, seconds: 4, cause: "background", who: "MsMpEng.exe" }], text: "**Гралося рівно**: у середньому 141 FPS. Одне помітне просідання — до 61 FPS на 4 с: у цей час антивірус Windows перевіряв диск." },
        { name: "Space Miner", start: d - 90000, end: d - 86000, minutes: 71, fpsAvg: 96, fpsLow: 41, cpuTempMax: 91, gpuTempMax: 83, hotSeconds: 140, stutters: 12, drops: [{ t: d - 88000, from: 110, to: 41, seconds: 18, cause: "heat", who: null }], text: "Процесор **перегрівся** (91°) і 140 с сам себе пригальмовував — звідси просідання до 41 FPS. Варто почистити кулер від пилу." },
      ] };
    }
    case "/home/guest":
      return { guests: [{ ssid: "Home-Guest", password: "welcome-2026", band: "2.4" }] };
    case "/clean":
      return body.run ? { freed: 4.1e9, files: 18234, skipped: 12 } : { bytes: 4.1e9, files: 18234, parts: [{ id: "user_temp", bytes: 1.9e9 }, { id: "shader_cache", bytes: 1.2e9 }, { id: "browser_chrome", title: "Google Chrome", bytes: 6e8 }, { id: "error_reports", bytes: 4e8 }] };
    case "/disk/index":
      return { started: true };
    case "/alerts":
      // The Eye writes first (on the main PC only).
      return at.startsWith("10.0.0.2")
        ? { alerts: [{ id: 901, at: Date.now() / 1000 - 120, kind: "message", level: "info", title: "", body: "👀 **У мережі новий пристрій** уже 4 хв: **Galaxy-S23** (Samsung, 192.168.50.77).\n\nЦе твоє, гостя чи чуже?", eye: true, choices: [{ label: "Моє", route: "/home/set", body: { mac: "aa", trust: "mine" } }, { label: "Гість (на день)", route: "/home/set", body: { mac: "aa", trust: "guest", days: 1 } }, { label: "Чуже", route: "/home/set", body: { mac: "aa", trust: "stranger" } }] }] }
        : { alerts: [] };
    case "/look":
      return { via: "model", text: "**Що це:** синій екран Windows — система аварійно зупинилась.\n\n**Що означає:** драйвер Wi-Fi адаптера Realtek (`rtwlane.sys`) звернувся до пам'яті, до якої не мав права.\n\n**Що робити:**\n1. Онови драйвер Wi-Fi з сайту виробника ноутбука чи Realtek.\n2. Якщо повториться — вимкни енергозбереження адаптера в Диспетчері пристроїв." };
    case "/eye/do":
      return { done: { closed: 2, of: 2 } };
    case "/stories": {
      const now = Math.floor(Date.now() / 1000);
      return {
        cards: [
          { kind: "night", title: "Як спав ПК", big: "10 год 37 хв", from: now - 12 * 3600, to: now, periods: [{ from: now - 11 * 3600, to: now - 25 * 60, state: "hibernate", words: "глибокий сон (гібернація)" }] },
          { kind: "events", title: "Що сталося", big: 3, risky: 0, items: [{ title: "Новий пристрій: Galaxy-S23", level: "warn", at: now - 7200 }, { title: "Оновлено Discord", level: "info", at: now - 5000 }, { title: "Нова служба: GoogleUpdater", level: "info", at: now - 3000 }] },
          { kind: "crash", title: "Збій", app: "SilverPalaceLauncherGlobal", times: 2, cause: "Падає в драйвері відеокарти Intel (igd10umt64xe.DLL, версія 32.0.101.9175).", certainty: "exact", advice: ["Онови драйвер відеокарти з сайту виробника."] },
          { kind: "watch", title: "Дім без нагляду", big: "10 год 37 хв", text: "Мережу ніхто не стеріг, поки ПК не працював." },
          { kind: "todo", title: "Варто зробити", items: [{ text: "Диск C: майже повний (73 ГБ вільно)", choice: { label: "Що видалити?", ask: "Що видалити, щоб звільнити місце?" } }] },
        ],
      };
    }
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
      if (g && body.action === "wifi") Object.assign(g, { wifiOff: !body.on, offUntil: !body.on && body.minutes ? Math.floor(Date.now() / 1000) + body.minutes * 60 : null });
      if (g && body.action === "pause") (g as any).pause = body.from ? { from: body.from, to: body.to } : null;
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
  if (FAKE && cmd === "confirm_identity") return { ok: true };
  if (FAKE && cmd === "photo") {
    // A tiny blue "blue screen" for the demo.
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 200;
    const g = c.getContext("2d")!;
    g.fillStyle = "#0a5cc5";
    g.fillRect(0, 0, 320, 200);
    g.fillStyle = "#fff";
    g.font = "28px sans-serif";
    g.fillText(":(", 20, 50);
    g.font = "13px sans-serif";
    g.fillText("Stop code: DRIVER_IRQL_NOT_LESS_OR_EQUAL", 20, 110);
    g.fillText("What failed: rtwlane.sys", 20, 135);
    return { image: c.toDataURL("image/jpeg", 0.8).split(",")[1], text: "Stop code: DRIVER_IRQL_NOT_LESS_OR_EQUAL\nWhat failed: rtwlane.sys" };
  }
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
