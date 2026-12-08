import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Crown, Eye, Layers, RefreshCw, Server, ShieldCheck, Smartphone, VolumeX } from "lucide-react";
import { Button, Switch } from "../components/ui";
import { go } from "../lib/app";
import { useFmt } from "../lib/format";
import type { Pairing } from "../lib/phone";
import type { HomeRole } from "../bindings/HomeRole";
import type { HomeGroup } from "../bindings/HomeGroup";

export interface HomeDevice {
  mac: string;
  ip: string;
  name: string;
  nameFrom: string;
  maker: string | null;
  kind: string;
  ports: number[];
  firstSeen: number;
  lastSeen: number;
  online: boolean;
  trusted: boolean;
  watched: boolean;
  randomMac: boolean;
  thisPc: boolean;
  gateway: boolean;
  /** The paired phone with the DelphEye app at this address (it can get messages). */
  app?: string | null;
  /** This PC's other addresses. */
  also?: string[];
  /** What it is to this home: "" (not sorted), "mine", "family", "guest", "stranger". */
  trust?: string;
  guestUntil?: number;
}

export interface HomeView {
  devices: HomeDevice[];
  nets: { own: string; gateway: string; adapter: string; dns: string[] }[];
  lastScan: number;
  scanning: boolean;
  upnp: { protocol: string; external: number; client: string; internal: number; description: string }[] | null;
  canary: boolean;
  canaryPorts: number[];
  signins: boolean;
  forecast: { id: string; level: "info" | "warn" | "risk"; titleUk: string; textUk: string; titleEn: string; textEn: string }[];
  learnedAt: number;
  /** This PC's place in the home and the home's groups (0.11; older cores send neither). */
  role?: HomeRole;
  groups?: HomeGroup[];
}

const KIND_ICON: Record<string, string> = { router: "📶", pc: "💻", phone: "📱", tv: "📺", printer: "🖨️", camera: "📷", nas: "🗄️", server: "🖥️", iot: "💡", console: "🎮", speaker: "🔊", delpheye: "👁️", agent: "🖥️", unknown: "❔" };

/**
 * Home: the network around this PC as one place — who is on it, what the guard watches for, what is coming,
 * the phones that see it all, and the servers that join with the DelphEye agent.
 */
export function HomeNet() {
  const { t, i18n } = useTranslation();
  const fmt = useFmt();
  const uk = i18n.language !== "en";
  const [view, setView] = useState<HomeView | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [scanning, setScanning] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const now = Date.now() / 1000;

  const load = () => {
    invoke<HomeView>("home_view").then(setView).catch(() => {});
    invoke<Pairing>("companion_state").then(setPairing).catch(() => {});
  };
  useEffect(() => {
    load();
    const id = window.setInterval(load, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const scan = async () => {
    setScanning(true);
    try {
      setView(await invoke<HomeView>("home_scan"));
    } finally {
      setScanning(false);
    }
  };
  const mark = async (d: HomeDevice, p: { watched?: boolean; trusted?: boolean; name?: string }) => setView(await invoke<HomeView>("home_set", { mac: d.mac, ...p }));
  const trust = async (d: HomeDevice, tr: string) => setView(await invoke<HomeView>("home_trust", { mac: d.mac, trust: d.trust === tr ? "" : tr, days: tr === "guest" ? 3 : null }));
  const [text, setText] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const send = async (d: HomeDevice) => {
    setSent(null);
    try {
      const to = await invoke<string>("home_message", { mac: d.mac, text });
      setText("");
      setSent(t("home.msg.sent", { to }));
    } catch (e) {
      setSent(String(e).includes("no-app") ? t("home.msg.noAppShort") : String(e));
    }
  };
  const canary = async (on: boolean) => {
    await invoke("settings_set", { key: "home_canary", value: on ? "1" : "0" });
    load();
  };
  const ask = async (q: string) => {
    if (!q.trim()) return;
    setAsking(true);
    setAnswer(null);
    try {
      setAnswer((await invoke<{ text: string }>("home_ask", { question: q })).text);
    } catch (e) {
      setAnswer(String(e));
    } finally {
      setAsking(false);
    }
  };
  const forget = async (device: string) => setPairing(await invoke<Pairing>("companion_forget_phone", { device }));

  const devices = view?.devices ?? [];
  const isNew = (d: HomeDevice) => !d.thisPc && d.firstSeen > now - 86_400 && d.firstSeen > (view?.learnedAt ?? 0) + 60;
  const online = devices.filter((d) => d.online).length;
  const coming = (view?.forecast ?? []).filter((f) => f.level !== "info");
  const pc = view?.nets[0];

  return (
    <div className="grid gap-4" data-testid="home-page">
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <section className="rounded-card border border-line bg-surface p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[1.0625rem] font-semibold">{t("home.devices.title")}</h2>
              <p className="mt-0.5 text-[0.75rem] text-muted">{view ? t("home.devices.lead", { online, total: devices.length, when: view.lastScan ? fmt.dateTime(view.lastScan) : "—" }) : t("home.loading")}</p>
            </div>
            <Button variant="quiet" icon={<RefreshCw size={14} className={scanning ? "animate-spin" : ""} />} onClick={scan} disabled={scanning} data-testid="home-scan">
              {scanning ? t("home.scanning") : t("home.scan")}
            </Button>
          </div>
          <ul className="mt-3 grid gap-1.5" data-testid="home-devices">
            {devices.map((d) => {
              const open = picked === d.mac;
              return (
                <li key={d.mac} data-device={d.mac} className={`rounded-xl border ${open ? "border-line" : "border-transparent"} ${d.online ? "" : "opacity-55"}`}>
                  <button
                    className="grid w-full grid-cols-[auto_1fr_auto_auto] items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-raised/50"
                    onClick={() => {
                      setPicked(open ? null : d.mac);
                      setName(d.name);
                    }}
                  >
                    <span className="text-[1.25rem]">{KIND_ICON[d.kind] ?? KIND_ICON.unknown}</span>
                    <span className="min-w-0">
                      <span className="block truncate text-[0.8125rem] font-medium">{d.name || d.maker || t(`home.kind.${d.kind}`, { defaultValue: t("home.kind.unknown") })}</span>
                      <span className="block truncate text-[0.6875rem] text-muted">
                        {d.thisPc ? t("home.thisPc") : t(`home.kind.${d.kind}`, { defaultValue: t("home.kind.unknown") })} · {[d.ip, ...(d.also ?? [])].join(" · ")}
                        {d.app ? ` · ${t("home.withApp")}` : ""}
                        {d.watched ? ` · ${t("home.watchedShort")}` : ""}
                      </span>
                    </span>
                    {isNew(d) ? <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[0.6875rem] text-warn">{t("home.new")}</span> : <span />}
                    <i className={`h-2 w-2 rounded-full ${d.online ? "bg-safe" : "bg-line"}`} />
                  </button>
                  {open && (
                    <div className="grid gap-2 px-3 pb-3">
                      <p className="text-[0.6875rem] leading-relaxed text-muted">
                        {d.mac}
                        {d.randomMac ? ` · ${t("home.private")}` : ""}
                        {d.maker ? ` · ${t("home.maker", { maker: d.maker })}` : ""} · {t("home.first", { when: fmt.dateTime(d.firstSeen) })}
                        {d.ports.length ? ` · ${t("home.ports", { ports: d.ports.join(", ") })}` : ""}
                      </p>
                      {!d.thisPc && !d.gateway && (
                        <div data-testid="home-trust">
                          <div className="segmented flex flex-wrap gap-1 rounded-xl bg-raised/60 p-1">
                            {(["mine", "family", "guest", "stranger"] as const).map((tr) => (
                              <button
                                key={tr}
                                onClick={() => trust(d, tr)}
                                aria-pressed={d.trust === tr}
                                className={`flex-1 rounded-lg px-2.5 py-1.5 text-[0.75rem] ${d.trust === tr ? `is-on bg-surface font-medium ${tr === "stranger" ? "text-risk" : tr === "guest" ? "text-warn" : "text-safe"}` : "text-muted hover:text-fg"}`}
                              >
                                {t(`home.trust.${tr}`)}
                              </button>
                            ))}
                          </div>
                          <p className="mt-1 text-[0.6875rem] leading-relaxed text-muted">{d.trust ? t(`home.trust.does.${d.trust}`) : t("home.trust.unsorted")}</p>
                        </div>
                      )}
                      {!d.thisPc && (
                        <div className="flex flex-wrap items-center gap-3">
                          <Switch on={d.watched} onChange={() => mark(d, { watched: !d.watched })} label={t("home.watch")} />
                          <span className="text-[0.75rem]">{t("home.watch")}</span>
                          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("home.ownName")} className="min-w-[10rem] flex-1 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[0.8125rem]" />
                          <Button variant="quiet" onClick={() => mark(d, { name })}>
                            {t("home.rename")}
                          </Button>
                        </div>
                      )}
                      {!d.thisPc && !d.gateway && (
                        <div className="rounded-xl bg-raised/40 p-3" data-testid="home-message">
                          <div className="text-[0.75rem] font-medium">{t("home.msg.title")}</div>
                          {d.app ? (
                            <form
                              className="mt-1.5 flex gap-2"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void send(d);
                              }}
                            >
                              <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("home.msg.placeholder")} className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[0.8125rem]" />
                              <Button variant="primary" disabled={!text.trim()}>
                                {t("home.msg.send")}
                              </Button>
                            </form>
                          ) : (
                            <p className="mt-1 text-[0.6875rem] leading-relaxed text-muted">
                              {t("home.msg.noApp")} <b className="select-all text-fg">{pc ? `http://${pc.own}:47811/me` : "—"}</b>
                            </p>
                          )}
                          {sent && <p className="mt-1 text-[0.6875rem] text-muted">{sent}</p>}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <div className="grid content-start gap-4">
          <section className="rounded-card border border-line bg-surface p-5" data-testid="home-guard">
            <h2 className="flex items-center gap-2 font-display text-[0.9375rem] font-semibold">
              <ShieldCheck size={16} className="text-safe" />
              {t("home.guard.title")}
            </h2>
            <ul className="mt-2 grid gap-1.5 text-[0.75rem] leading-relaxed">
              <li>✓ {t("home.guard.spoof")}</li>
              <li>✓ {t("home.guard.net")}</li>
              <li className={view?.upnp?.length ? "text-warn" : ""}>{view?.upnp === null ? `✓ ${t("home.guard.upnpOff")}` : view?.upnp?.length ? `! ${t("home.guard.upnp", { count: view.upnp.length })}` : `✓ ${t("home.guard.upnpNone")}`}</li>
              <li className={view?.signins ? "" : "text-muted"}>{view?.signins ? `✓ ${t("home.guard.signins")}` : `○ ${t("home.guard.signinsAdmin")}`}</li>
            </ul>
            <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-raised/50 p-3">
              <div>
                <div className="text-[0.8125rem] font-medium">{t("home.guard.canary")}</div>
                <div className="text-[0.6875rem] leading-relaxed text-muted">{view?.canaryPorts.length ? t("home.guard.canaryOn", { ports: view.canaryPorts.join(", ") }) : t("home.guard.canaryBusy")}</div>
              </div>
              <Switch on={!!view?.canary} onChange={() => canary(!view?.canary)} label={t("home.guard.canary")} />
            </div>
          </section>

          {coming.length > 0 && (
            <section className="rounded-card border border-line bg-surface p-5">
              <h2 className="font-display text-[0.9375rem] font-semibold">{t("home.coming")}</h2>
              {coming.map((f) => (
                <div key={f.id} className={`mt-2 rounded-xl border-l-[3px] bg-raised/40 p-3 ${f.level === "risk" ? "border-risk" : "border-warn"}`}>
                  <div className="text-[0.8125rem] font-medium">{uk ? f.titleUk : f.titleEn}</div>
                  <div className="mt-0.5 text-[0.75rem] leading-relaxed text-muted">{uk ? f.textUk : f.textEn}</div>
                </div>
              ))}
            </section>
          )}

          <section className="rounded-card border border-line bg-surface p-5">
            <h2 className="flex items-center gap-2 font-display text-[0.9375rem] font-semibold">
              <Eye size={16} className="text-accent" />
              {t("home.eye.title")}
            </h2>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(["now", "night", "future", "network"] as const).map((k) => (
                <button key={k} className="rounded-full border border-line px-2.5 py-1 text-[0.6875rem] hover:bg-raised" disabled={asking} onClick={() => ask(t(`home.eye.q.${k}`))}>
                  {t(`home.eye.q.${k}`)}
                </button>
              ))}
            </div>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void ask(question);
              }}
            >
              <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={t("home.eye.placeholder")} className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[0.8125rem]" />
              <Button variant="primary" disabled={asking || !question.trim()}>
                {t("home.eye.ask")}
              </Button>
            </form>
            {(asking || answer) && <p className="mt-2 text-[0.75rem] leading-relaxed" data-testid="home-answer">{asking ? t("home.eye.thinking") : answer}</p>}
          </section>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-5" data-testid="home-phones">
          <h2 className="flex items-center gap-2 font-display text-[0.9375rem] font-semibold">
            <Smartphone size={16} className="text-accent" />
            {t("home.phones.title")}
          </h2>
          {pairing?.phones?.length ? (
            <ul className="mt-2 grid gap-1.5">
              {pairing.phones.map((p) => (
                <li key={p} className="flex items-center justify-between rounded-xl bg-raised/40 px-3 py-2 text-[0.8125rem]">
                  {p}
                  <Button variant="quiet" onClick={() => forget(p)}>
                    {t("home.phones.forget")}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t("home.phones.none")}</p>
          )}
          <Button variant="quiet" className="mt-2" onClick={() => go("phone")}>
            {t("home.phones.add")}
          </Button>
        </section>

        <section className="rounded-card border border-line bg-surface p-5" data-testid="home-centre">
          <h2 className="flex items-center gap-2 font-display text-[0.9375rem] font-semibold">
            <Crown size={16} className="text-accent" />
            {t("home.centre.title")}
          </h2>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">
            {!view?.role || view.role.at === 0
              ? t("home.centre.unset")
              : view.role.role === "centre"
                ? t("home.centre.isCentre")
                : t("home.centre.isMember", { centre: view.role.centre })}
          </p>
          <p className="mt-1 text-[0.6875rem] leading-relaxed text-muted">{t("home.centre.how")}</p>
          {(view?.groups?.length ?? 0) > 0 && (
            <ul className="mt-3 grid gap-1.5">
              {view!.groups!.map((g) => (
                <li key={g.id} className="flex items-center gap-2 text-[0.75rem]">
                  <Layers size={13} className="text-muted" />
                  <span className="font-medium">{g.name}</span>
                  <span className="text-muted">· {t("home.centre.devices", { count: g.macs.length })}</span>
                  {g.quiet && <VolumeX size={12} className="text-muted" aria-label={t("home.centre.quiet")} />}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-card border border-line bg-surface p-5" data-testid="home-agent">
          <h2 className="flex items-center gap-2 font-display text-[0.9375rem] font-semibold">
            <Server size={16} className="text-accent" />
            {t("home.agent.title")}
          </h2>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t("home.agent.lead")}</p>
          <pre className="mt-2 select-all overflow-x-auto rounded-lg border border-line bg-raised px-3 py-2 text-[0.75rem]">{pc ? `curl -fsSL http://${pc.own}:47811/agent/install.sh | sudo sh` : "—"}</pre>
          <p className="mt-1.5 text-[0.6875rem] leading-relaxed text-muted">{t("home.agent.after")}</p>
          {pairing && !pairing.paired && !pairing.code && (
            <Button
              variant="quiet"
              className="mt-2"
              onClick={() =>
                invoke<Pairing>("companion_start")
                  .then(setPairing)
                  .catch(() => {})
              }
            >
              {t("home.agent.open")}
            </Button>
          )}
        </section>
      </div>
    </div>
  );
}
