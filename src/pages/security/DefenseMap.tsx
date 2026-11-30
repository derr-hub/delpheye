import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Globe, Play } from "lucide-react";
import type { ScanReport, Section } from "../../lib/security";

/**
 * The defense map: this computer as a fortress seen from the internet, left to right — network, perimeter,
 * sign-in, execution, core, data. Each layer lists its barriers and how they hold (from the scan), the
 * DelphEye modules that guard it, and where the guard stopped something lately: a red line runs from the
 * internet to that barrier and ends in a stop mark.
 */

type State = "ok" | "weak" | "bad" | "unknown";
interface Barrier {
  id: string;
  state: State;
  section: Section;
  /** A short fact behind the state. */
  note?: string;
}
interface Layer {
  id: "network" | "perimeter" | "signin" | "execution" | "core" | "data";
  barriers: Barrier[];
  modules: string[];
}
interface Stop {
  /** The guard's journal entry; a practice shot has a negative one. */
  id: number;
  barrier: string;
  at: number;
  what: string;
}

/** Motion is for news only: nothing moves for someone who asked Windows for less motion. */
const still = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const COLOR: Record<State, string> = { ok: "var(--color-safe)", weak: "var(--color-warn)", bad: "var(--color-risk)", unknown: "var(--color-muted)" };

/** The layers and their barriers, judged from the scan. */
export function layers(r: ScanReport, canary: boolean | null): Layer[] {
  const test = (id: string, list = r.hardening.tests): State => {
    const t = list.find((x) => x.id === id);
    return !t ? "unknown" : t.outcome === "pass" ? "ok" : t.outcome === "fail" ? "weak" : "unknown";
  };
  const worst = (states: State[]): State => (states.includes("bad") ? "bad" : states.includes("weak") ? "weak" : states.every((s) => s === "unknown") ? "unknown" : "ok");
  const byKinds = (kinds: string[]): State => {
    const f = r.findings.filter((x) => kinds.includes(x.kind) && x.severity !== "info");
    return f.some((x) => x.severity === "high") ? "bad" : f.some((x) => x.severity === "medium") ? "weak" : f.length ? "weak" : "ok";
  };
  const count = (kinds: string[]) => r.findings.filter((x) => kinds.includes(x.kind) && x.severity !== "info").length;
  const ports = r.exposure.open.some((o) => o.risk === "high") ? "bad" : r.exposure.open.some((o) => o.risk === "medium") ? "weak" : "ok";
  const ext = r.extensions.filter((e) => e.enabled !== false);
  const extState: State = ext.some((e) => e.risk === "high") ? "weak" : "ok";
  const PERSIST = ["ifeo-debugger", "silent-exit", "winlogon", "appinit", "appcert", "lsa-package", "wmi-subscription", "task-command", "run-command", "startup-file", "forced-extension", "policy-run", "legacy-load", "boot-execute", "verifier-dll", "service", "service-dll", "com-hijack", "accessibility-swap"];
  const PROC = ["masquerade", "double-extension", "odd-location", "running-command"];
  return [
    {
      id: "network",
      modules: ["watcher", "guard", "reflex"],
      barriers: [
        { id: "net-place", section: "network", state: r.exposure.publicNetworks.length ? "weak" : "ok", note: r.exposure.publicNetworks[0] },
        { id: "router-dns", section: "tamper", state: byKinds(["router-dns", "dns", "dns-policy"]) },
        { id: "proxy", section: "tamper", state: byKinds(["proxy", "winhttp-proxy", "env-proxy", "browser-proxy-policy"]) },
        { id: "hosts", section: "tamper", state: byKinds(["hosts", "root-cert"]) },
      ],
    },
    {
      id: "perimeter",
      modules: ["shield"],
      barriers: [
        { id: "firewall", section: "windows", state: test("firewall") },
        { id: "ports", section: "network", state: ports, note: r.exposure.open.length ? String(r.exposure.open.length) : undefined },
        { id: "rdp", section: "windows", state: test("rdp") },
        { id: "smb1", section: "windows", state: test("smb1") },
      ],
    },
    {
      id: "signin",
      modules: ["shield"],
      barriers: [
        { id: "uac", section: "windows", state: test("uac") },
        { id: "smartscreen", section: "windows", state: test("smartscreen") },
        { id: "autologon", section: "windows", state: test("autologon") },
        { id: "passwords", section: "passwords", state: "unknown" },
      ],
    },
    {
      id: "execution",
      modules: ["guard", "reflex", "eye"],
      barriers: [
        { id: "antivirus", section: "windows", state: worst([test("antivirus"), test("antivirus-updates")]) },
        { id: "autostart", section: "threats", state: byKinds(PERSIST), note: count(PERSIST) ? String(count(PERSIST)) : undefined },
        { id: "processes", section: "threats", state: byKinds(PROC), note: count(PROC) ? String(count(PROC)) : undefined },
        { id: "extensions", section: "browser", state: extState, note: String(ext.length) },
      ],
    },
    {
      id: "core",
      modules: ["shield", "timemachine"],
      barriers: [
        { id: "secure-boot", section: "windows", state: test("secure-boot") },
        { id: "tpm", section: "windows", state: test("tpm") },
        { id: "core-isolation", section: "windows", state: worst([test("core-isolation"), test("lsa-protection")]) },
        { id: "updates", section: "windows", state: worst([test("updates"), byKinds(["updates-off", "defender-off", "defender-exclusion"])]) },
      ],
    },
    {
      id: "data",
      modules: ["canary", "timemachine"],
      barriers: [
        { id: "encryption", section: "windows", state: test("encryption") },
        { id: "copies", section: "backup", state: worst([test("cloud-folders", r.backup.tests), test("file-history", r.backup.tests), test("system-protection", r.backup.tests)]) },
        { id: "controlled-folders", section: "backup", state: test("controlled-folders", r.backup.tests) },
        { id: "canary", section: "backup", state: canary ? "ok" : "unknown" },
      ],
    },
  ];
}

interface GuardAction {
  id: number;
  at: number;
  undone: boolean;
  details: { action: string; name?: string };
}

/** Where the guard (and the canary trap) stopped something in the last day. */
function stopsFrom(actions: GuardAction[]): Stop[] {
  const day = Date.now() / 1000 - 86_400;
  const where: Record<string, string> = { autostart: "autostart", proxy: "proxy", pause: "processes", canary: "canary", block: "processes" };
  return actions.filter((a) => a.at >= day && where[a.details.action]).map((a) => ({ id: a.id, barrier: where[a.details.action], at: a.at, what: a.details.name ?? "" }));
}

export function DefenseMap({ report, onOpen }: { report: ScanReport; onOpen: (s: Section) => void }) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [stops, setStops] = useState<Stop[]>([]);
  const [canary, setCanary] = useState<boolean | null>(null);
  const [lines, setLines] = useState<{ id: number; x1: number; y1: number; x2: number; y2: number; at: number; what: string; fresh: boolean }[]>([]);
  /** Stops already on the map when it opened: drawn still. Only the ones that come after fly in. */
  const known = useRef<Set<number> | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  /** Barriers flashing their shield right now. */
  const [hit, setHit] = useState<Set<string>>(new Set());
  const practice = useRef(-1);
  const arrive = (list: Stop[]) => {
    if (known.current === null) {
      known.current = new Set(list.map((s) => s.id));
      return;
    }
    const added = list.filter((s) => !known.current!.has(s.id));
    if (!added.length) return;
    added.forEach((s) => known.current!.add(s.id));
    if (still()) return;
    setFresh((f) => new Set([...f, ...added.map((s) => s.id)]));
    // The shield lights up as the shot reaches it, and dims again.
    window.setTimeout(() => setHit((h) => new Set([...h, ...added.map((s) => s.barrier)])), 1050);
    window.setTimeout(() => {
      setHit((h) => new Set([...h].filter((b) => !added.some((s) => s.barrier === b))));
      setFresh((f) => new Set([...f].filter((id) => !added.some((s) => s.id === id))));
    }, 2900);
  };
  /** A practice shot: shows how a stopped attack looks; nothing happens to the system. */
  const demo = () => {
    const barriers = ls.flatMap((l) => l.barriers.map((b) => b.id));
    const shot: Stop = { id: practice.current--, barrier: barriers[Math.floor(Math.random() * barriers.length)] ?? "autostart", at: Date.now() / 1000, what: t("security.map.demoWhat") };
    setStops((s) => {
      const next = [...s, shot];
      arrive(next);
      return next;
    });
    window.setTimeout(() => setStops((s) => s.filter((x) => x.id !== shot.id)), 6000);
  };
  useEffect(() => {
    const load = () => {
      invoke<{ recent: GuardAction[] }>("security_guard")
        .then((v) => {
          const list = stopsFrom(v.recent);
          arrive(list);
          // Practice shots still in flight stay.
          setStops((s) => [...list, ...s.filter((x) => x.id < 0)]);
        })
        .catch(() => {});
      invoke<{ on: boolean }>("security_canary").then((c) => setCanary(c.on)).catch(() => setCanary(null));
    };
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
  }, []);
  const ls = layers(report, canary);

  // The attack lines: from the internet node to each barrier where something was stopped.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const src = el.querySelector("[data-node=internet]")?.getBoundingClientRect();
      if (!src) return;
      setLines(
        stops
          .map((s) => {
            const b = el.querySelector(`[data-barrier="${s.barrier}"]`)?.getBoundingClientRect();
            if (!b) return null;
            return { id: s.id, x1: src.right - r.left + el.scrollLeft, y1: src.top + src.height / 2 - r.top, x2: b.left - r.left + el.scrollLeft + 6, y2: b.top + b.height / 2 - r.top, at: s.at, what: s.what, fresh: fresh.has(s.id) };
          })
          .filter((x): x is NonNullable<typeof x> => !!x),
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stops, report, fresh]);

  const time = (s: number) => new Date(s * 1000).toLocaleTimeString(i18n.language.startsWith("en") ? "en-GB" : "uk-UA", { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="rounded-card border border-line bg-surface" data-testid="defense-map">
      <div className="relative overflow-x-auto" ref={box}>
        {/* Attack lines behind the layers: they show in the gaps, as if piercing each layer on the way. */}
        <svg className="pointer-events-none absolute inset-0 h-full" style={{ width: box.current?.scrollWidth ?? "100%" }}>
          {lines.map((l) => {
            const mx = (l.x1 + l.x2) / 2;
            const d = `M${l.x1},${l.y1} C${mx},${l.y1} ${mx},${l.y2} ${l.x2 - 10},${l.y2}`;
            // In the last hour the line still runs towards the barrier; older ones rest.
            const recent = Date.now() / 1000 - l.at < 3600 && !still();
            return (
              <g key={l.id}>
                <path d={d} fill="none" stroke="var(--color-risk)" strokeWidth={1.5} strokeDasharray="5 4" opacity={recent ? 0.85 : 0.45} className={recent ? "siege-flow" : undefined} />
                <circle cx={l.x2 - 6} cy={l.y2} r={6} fill="var(--color-risk)" className={l.fresh ? "siege-mark" : undefined} />
                <path d={`M${l.x2 - 8.5},${l.y2 - 2.5} L${l.x2 - 3.5},${l.y2 + 2.5} M${l.x2 - 3.5},${l.y2 - 2.5} L${l.x2 - 8.5},${l.y2 + 2.5}`} stroke="var(--color-bg)" strokeWidth={1.6} className={l.fresh ? "siege-mark" : undefined} />
                <title>{`${time(l.at)} · ${l.what}`}</title>
              </g>
            );
          })}
        </svg>
        {/* A new stop flies above the layers: a bright head with a tail from the internet to the barrier, then
            a ring where it hits. */}
        <svg className="pointer-events-none absolute inset-0 z-20 h-full" style={{ width: box.current?.scrollWidth ?? "100%" }}>
          {lines
            .filter((l) => l.fresh)
            .map((l) => {
              const mx = (l.x1 + l.x2) / 2;
              const d = `M${l.x1},${l.y1} C${mx},${l.y1} ${mx},${l.y2} ${l.x2 - 10},${l.y2}`;
              return (
                <g key={l.id}>
                  <path d={d} fill="none" stroke="var(--color-risk)" strokeWidth={3} strokeLinecap="round" pathLength={100} strokeDasharray="14 100" className="siege-tail" style={{ filter: "drop-shadow(0 0 4px var(--color-risk))" }} />
                  <circle r={5} fill="var(--color-risk)" className="siege-head" style={{ offsetPath: `path("${d}")`, filter: "drop-shadow(0 0 8px var(--color-risk))" }} />
                  <circle cx={l.x2 - 6} cy={l.y2} r={6} fill="none" stroke="var(--color-risk)" strokeWidth={2} className="siege-ring" />
                </g>
              );
            })}
        </svg>
        <div className="relative z-10 grid min-w-[50rem] grid-cols-[5.25rem_repeat(6,minmax(0,1fr))] gap-2.5 p-4">
          {/* The internet: where every attack comes from. */}
          <div className="flex flex-col items-center justify-center gap-2 text-center">
            <span data-node="internet" className="flex h-14 w-14 items-center justify-center rounded-full border border-info/40 bg-info/10 text-info">
              <Globe size={26} />
            </span>
            <span className="text-[0.75rem] font-medium">{t("security.map.internet")}</span>
            <span className="text-[0.6875rem] leading-snug text-muted">{t("security.map.internetSub")}</span>
          </div>
          {ls.map((layer) => {
            const states = layer.barriers.map((b) => b.state);
            const head: State = states.includes("bad") ? "bad" : states.includes("weak") ? "weak" : states.every((s) => s === "unknown") ? "unknown" : "ok";
            return (
              <div key={layer.id} className="relative flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-raised p-2.5" data-layer={layer.id}>
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: COLOR[head], boxShadow: `0 0 8px ${COLOR[head]}` }} />
                  <span className="truncate text-[0.8125rem] font-semibold">{t(`security.map.layer.${layer.id}`)}</span>
                </div>
                <div className="grid gap-1.5">
                  {layer.barriers.map((b) => {
                    const stopped = stops.some((s) => s.barrier === b.id);
                    return (
                      <button
                        key={b.id}
                        data-barrier={b.id}
                        onClick={() => onOpen(b.section)}
                        title={t(`security.map.why.${b.state}`)}
                        className={`group flex min-h-[2.25rem] min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-[0.6875rem] transition-colors hover:border-accent/40 ${stopped ? "border-risk/60 bg-[color-mix(in_srgb,var(--color-risk)_12%,var(--color-surface))]" : "border-line bg-surface"} ${hit.has(b.id) ? "siege-shield" : ""}`}
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR[b.state] }} />
                        <span className="min-w-0 flex-1 leading-tight [hyphens:auto]" lang={i18n.language}>{t(`security.map.barrier.${b.id}`)}</span>
                        {b.note && <span className="num shrink-0 text-[0.625rem] text-muted">{b.note}</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-auto flex flex-wrap gap-1 pt-1">
                  {layer.modules.map((m) => (
                    <span key={m} className="rounded-full bg-accent/10 px-2 py-0.5 text-[0.625rem] text-accent" title={t(`security.map.moduleWhy.${m}`)}>
                      {t(`security.map.module.${m}`)}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line/60 px-5 py-2.5 text-[0.6875rem] text-muted">
        {(["ok", "weak", "bad", "unknown"] as State[]).map((s) => (
          <span key={s} className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: COLOR[s] }} />
            {t(`security.map.state.${s}`)}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0 w-5 border-t border-dashed border-risk" />
          {t("security.map.stopped")}
        </span>
        <span className="ml-auto">{t("security.map.hint")}</span>
        <button onClick={demo} className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-accent hover:bg-accent/10" title={t("security.map.demoHint")} data-testid="siege-demo">
          <Play size={11} />
          {t("security.map.demo")}
        </button>
      </div>
    </div>
  );
}
