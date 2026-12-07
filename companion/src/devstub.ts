/**
 * Development only: lets the phone app's screens run in a desktop browser against a real DelphEye on the
 * home network. Requests go straight to the PC (as plain-text bodies, so the browser needs no preflight);
 * Android's own parts (Wi-Fi scans, the camera, the background watch) answer with nothing. Never part of
 * the app's build: main.tsx loads it only under `vite dev` outside Tauri.
 */
const pc = localStorage.getItem("stub.pc") ?? "192.168.50.181";

async function invoke(cmd: string, args: Record<string, any> = {}): Promise<unknown> {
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
