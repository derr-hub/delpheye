import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import QRCode from "qrcode";
import { AlertTriangle, CheckCircle2, CircleDashed, Compass, Footprints, Radio, RefreshCw, ShieldCheck, Smartphone, Unplug, Wifi, XCircle } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "../../components/ui";
import { HomePeople } from "./HomePeople";
import { live, reachable, refreshPairing, routerBearing, startPairing, stopPairing, usePhone } from "../../lib/phone";

function Qr({ text }: { text: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    QRCode.toString(text, { type: "svg", margin: 1, color: { dark: "#0f1216", light: "#ffffff" } }).then(setSvg);
  }, [text]);
  return <div className="h-[12.5rem] w-[12.5rem] overflow-hidden rounded-xl bg-white p-2 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} data-testid="phone-qr" />;
}

/** The arrow points where the router is, turning as the phone turns. */
function LiveCompass() {
  const { t } = useTranslation();
  const frame = usePhone((s) => s.frame);
  const bearings = usePhone((s) => s.bearings);
  const est = useMemo(() => routerBearing(bearings), [bearings]);
  const heading = frame?.heading ?? null;
  const ready = est && Number.isFinite(est.angle);
  const rel = ready && heading !== null ? (((est!.angle - heading) % 360) + 360) % 360 : null;
  return (
    <div className="rounded-card border border-line bg-surface p-5" data-testid="phone-compass">
      <h3 className="flex items-center gap-2 text-[0.875rem] font-medium">
        <Compass size={16} className="text-accent" />
        {t("phone.compass.title")}
      </h3>
      <div className="mt-4 grid items-center gap-5 md:grid-cols-[15rem_1fr]">
        <svg viewBox="-120 -120 240 240" className="mx-auto w-full max-w-[15rem]">
          <circle r={104} fill="none" stroke="var(--color-line)" strokeWidth={2} />
          {/* coverage of the turn so far */}
          <circle r={112} fill="none" stroke="var(--color-accent)" strokeWidth={4} strokeDasharray={`${(est?.coverage ?? 0) * 2 * Math.PI * 112} 9999`} transform="rotate(-90)" opacity={0.6} />
          {rel !== null ? (
            <motion.g animate={{ rotate: rel }} transition={{ type: "spring", stiffness: 70, damping: 14 }}>
              <path d="M 0 -92 L 18 -40 L 6 -44 L 6 30 L -6 30 L -6 -44 L -18 -40 Z" fill="var(--color-safe)" />
            </motion.g>
          ) : (
            <text textAnchor="middle" y={5} fontSize={13} fill="var(--color-muted)">
              {t("phone.compass.turning")}
            </text>
          )}
          <circle r={5} fill="var(--color-fg)" />
        </svg>
        <div>
          {rel !== null ? (
            <>
              <div className="font-display text-[1.25rem] font-semibold">{t("phone.compass.towards")}</div>
              <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t("phone.compass.how", { spread: est!.spread.toFixed(1) })}</p>
            </>
          ) : (
            <p className="text-[0.8125rem] leading-relaxed text-muted">{t("phone.compass.start", { pct: Math.round((est?.coverage ?? 0) * 100) })}</p>
          )}
          <p className="mt-2 text-[0.6875rem] leading-relaxed text-muted">{t("phone.compass.note")}</p>
        </div>
      </div>
    </div>
  );
}

interface Offer {
  available: boolean;
  mb: number;
  urls: string[];
  /** The page behind the one QR code: download, install, pair. */
  pages: string[];
  code: string;
}

/**
 * One QR code for everything: the phone's camera opens a page served by this PC — download the app, install,
 * and the app finds this PC by itself and asks for the code the page shows. The app's own scanner reads the
 * same code and pairs at once.
 */
function OneQr({ code, link, fingerprint }: { code: string; link: string; fingerprint?: string }) {
  const { t } = useTranslation();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<Offer>("companion_apk")
      .then(setOffer)
      .catch((e) => setError(String(e)));
  }, [code]);
  const url = offer?.pages[0] ?? link;
  return (
    <div className="rounded-card border border-line bg-surface p-5 text-[0.8125rem]" data-testid="phone-one-qr">
      <h3 className="flex items-center gap-2 text-[0.9375rem] font-semibold">
        <Smartphone size={17} className="text-accent" />
        {t("phone.one.title")}
      </h3>
      <p className="mt-1 max-w-[70ch] text-[0.75rem] leading-relaxed text-muted">{t("phone.one.lead")}</p>
      <div className="mt-4 grid items-start gap-5 sm:grid-cols-[auto_1fr]">
        <div className="grid justify-items-center gap-2 text-center">
          <Qr text={url} />
          <div className="num font-display text-[1.75rem] font-semibold tracking-[0.25em]" data-testid="phone-code">
            {code}
          </div>
          {offer?.available && <span className="num text-[0.6875rem] text-muted">{t("phone.one.size", { mb: offer.mb })}</span>}
          {fingerprint && (
            <span className="flex items-center gap-1 text-[0.6875rem] text-muted" title={t("phone.one.keyHint")} data-testid="phone-fingerprint">
              <ShieldCheck size={12} className="text-safe" />
              {t("phone.one.key")} <span className="num">{fingerprint}</span>
            </span>
          )}
        </div>
        <div className="min-w-0">
          <ol className="grid gap-2">
            {[t("phone.one.step1"), t("phone.one.step2"), t("phone.one.step3", { code })].map((x, i) => (
              <li key={i} className="flex gap-2.5">
                <span className="num flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[0.6875rem] font-semibold text-accent">{i + 1}</span>
                <span className="leading-snug">{x}</span>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-[0.75rem] text-muted">{t("phone.one.already")}</p>
          {offer && !offer.available && <p className="mt-2 text-[0.75rem] text-warn">{t("phone.one.noApk")}</p>}
          {error && <p className="mt-2 text-[0.75rem] text-risk">{t("phone.error", { error })}</p>}
          {offer && offer.pages.length > 0 && (
            <>
              <p className="mt-3 text-[0.6875rem] text-muted">{t("phone.one.manual")}</p>
              <div className="num mt-1 grid gap-0.5 text-[0.75rem]">
                {offer.pages.map((u) => (
                  <span key={u} className="select-all break-all">
                    {u}
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface Check {
  listening: boolean;
  addresses: string[];
  port: number;
  firewall: { profile: string; on: boolean | null; allowed: boolean | null; blocked: boolean };
  vpn: boolean;
  /** [unix seconds, address] of the last time a phone reached DelphEye. */
  lastHit: [number, string] | null;
  checkUrls: string[];
}

type Row = { state: "ok" | "warn" | "bad" | "wait"; text: string; act?: { label: string; run: () => void; busy?: boolean }; note?: string };

/** Does the phone see this PC — and if not, what exactly is in the way, with the fix next to it. */
function PhoneCheck() {
  const { t, i18n } = useTranslation();
  const [c, setC] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [allow, setAllow] = useState<{ state: "asking" | "done" | "declined" | "failed"; error?: string } | null>(null);
  const run = () => {
    setBusy(true);
    invoke<Check>("companion_check")
      .then(setC)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    run();
    // The phone opened the page: the check is answered from the phone's side at once.
    const un = listen<string>("phone:reached", ({ payload }) => setC((x) => (x ? { ...x, lastHit: [Math.floor(Date.now() / 1000), payload] } : x)));
    return () => {
      un.then((f) => f());
    };
  }, []);
  const allowFirewall = () => {
    setAllow({ state: "asking" });
    invoke("companion_firewall_allow")
      .then(() => {
        setAllow({ state: "done" });
        run();
      })
      .catch((e) => setAllow(String(e) === "declined" ? { state: "declined" } : { state: "failed", error: String(e) }));
  };
  const time = (s: number) => new Date(s * 1000).toLocaleTimeString(i18n.language.startsWith("en") ? "en-GB" : "uk-UA", { hour: "2-digit", minute: "2-digit" });

  const rows: Row[] = [];
  if (c) {
    const port = c.port;
    rows.push(c.listening ? { state: "ok", text: t("phone.check.listenOk", { port }) } : { state: "bad", text: t("phone.check.listenBad", { port }) });
    rows.push(c.addresses.length ? { state: "ok", text: t("phone.check.netOk", { addr: c.addresses.join(", ") }) } : { state: "bad", text: t("phone.check.netBad") });
    const fw = c.firewall;
    const isPublic = fw.profile === "Public";
    const settings = { label: t("phone.check.publicDo"), run: () => openUrl("ms-settings:network-status").catch(() => {}) };
    rows.push(isPublic ? { state: "bad", text: t("phone.check.public"), act: settings } : fw.profile ? { state: "ok", text: t("phone.check.private") } : { state: "warn", text: t("phone.check.profileUnknown") });
    const allowAct = { label: allow?.state === "asking" ? t("phone.check.allowing") : t("phone.check.allow"), run: allowFirewall, busy: allow?.state === "asking" };
    const allowNote = isPublic ? t("phone.check.publicFirst") : t("phone.check.allowHint", { port });
    if (fw.on === false) rows.push({ state: "ok", text: t("phone.check.fwOff") });
    else if (fw.allowed) rows.push({ state: "ok", text: t("phone.check.fwAllowed") });
    else if (fw.blocked) rows.push({ state: "bad", text: t("phone.check.fwBlocked"), act: allowAct, note: allowNote });
    else if (fw.allowed === false) rows.push({ state: "bad", text: t("phone.check.fwNone"), act: allowAct, note: allowNote });
    else rows.push({ state: "warn", text: t("phone.check.fwUnknown"), act: allowAct, note: allowNote });
    rows.push(c.vpn ? { state: "warn", text: t("phone.check.vpnOn") } : { state: "ok", text: t("phone.check.vpnOff") });
    rows.push(c.lastHit ? { state: "ok", text: t("phone.check.phoneOk", { time: time(c.lastHit[0]), ip: c.lastHit[1] }) } : { state: "wait", text: t("phone.check.phoneWait") });
  }
  const bad = rows.find((r) => r.state === "bad");
  const verdict = !c ? null : bad ? { tone: "risk", text: t("phone.check.blocked", { what: bad.text }) } : c.lastHit ? { tone: "safe", text: t("phone.check.ok") } : { tone: "accent", text: t("phone.check.pcReady"), hint: t("phone.check.pcReadyHint") };
  const ICON = { ok: CheckCircle2, warn: AlertTriangle, bad: XCircle, wait: CircleDashed } as const;
  const COLOR = { ok: "text-safe", warn: "text-warn", bad: "text-risk", wait: "text-muted" } as const;

  return (
    <div className="rounded-card border border-line bg-surface p-5 text-[0.8125rem]" data-testid="phone-check" data-verdict={!c ? "" : bad ? "blocked" : c.lastHit ? "ok" : "pc-ready"}>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="flex min-w-0 flex-1 items-center gap-2 text-[0.9375rem] font-semibold">
          <Radio size={16} className="text-accent" />
          {t("phone.check.title")}
        </h3>
        <Button variant="quiet" icon={<RefreshCw size={13} className={busy ? "animate-spin" : ""} />} onClick={run} disabled={busy} data-testid="phone-check-run">
          {busy ? t("phone.check.checking") : t("phone.check.again")}
        </Button>
      </div>
      {verdict && (
        <div className={`mt-3 rounded-lg px-3 py-2 text-[0.8125rem] font-medium text-${verdict.tone}`} style={{ background: `color-mix(in srgb, var(--color-${verdict.tone}) 10%, transparent)` }}>
          {verdict.text}
          {"hint" in verdict && verdict.hint && <div className="mt-0.5 text-[0.75rem] font-normal text-muted">{verdict.hint}</div>}
        </div>
      )}
      <ul className="mt-3 grid gap-2">
        {rows.map((r, i) => {
          const I = ICON[r.state];
          return (
            <li key={i} className="flex flex-wrap items-start gap-2.5" data-row-state={r.state}>
              <I size={16} className={`mt-0.5 shrink-0 ${COLOR[r.state]}`} />
              <div className="min-w-0 flex-1 leading-snug">
                {r.text}
                {r.note && <div className="mt-0.5 text-[0.6875rem] text-muted">{r.note}</div>}
              </div>
              {r.act && (
                <Button variant={r.state === "bad" ? "primary" : "quiet"} onClick={r.act.run} disabled={r.act.busy} data-testid={r.act.run === allowFirewall ? "phone-firewall-allow" : undefined}>
                  {r.act.label}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {allow && allow.state !== "asking" && (
        <p className={`mt-2 text-[0.75rem] ${allow.state === "done" ? "text-safe" : allow.state === "declined" ? "text-muted" : "text-risk"}`}>
          {allow.state === "done" ? t("phone.check.allowed") : allow.state === "declined" ? t("phone.check.declined") : t("phone.check.allowFailed", { error: allow.error })}
        </p>
      )}
      {c && !bad && <p className="mt-3 text-[0.6875rem] leading-relaxed text-muted">{t("phone.check.isolation")}</p>}
    </div>
  );
}

export function Phone() {
  const { t } = useTranslation();
  const { pairing, frame, error } = usePhone();
  const isLive = usePhone(live);
  const onLine = usePhone(reachable);
  const [, tick] = useState(0);
  const [checking, setChecking] = useState(false);
  const timer = useRef(0);

  useEffect(() => {
    refreshPairing().catch(() => {});
    let n = 0;
    timer.current = window.setInterval(() => {
      tick((x) => x + 1);
      // Whether the phone is still on the line, every 3 s.
      if (++n % 3 === 0) refreshPairing().catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer.current);
  }, []);
  // Measuring > on the line but not measuring > not heard from.
  const state = isLive ? "live" : onLine ? "idle" : "waiting";
  const tone = state === "live" ? "safe" : state === "idle" ? "accent" : "warn";

  if (!pairing || (!pairing.code && !pairing.paired)) {
    return (
      <div className="mx-auto grid max-w-[45rem] gap-4" data-testid="phone-intro">
        <div className="rounded-card border border-line bg-surface p-6">
          <Smartphone size={30} className="text-accent" />
          <h2 className="mt-3 font-display text-[1.1875rem] font-semibold">{t("phone.introTitle")}</h2>
          <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{t("phone.introText")}</p>
          <Button variant="primary" className="mt-5" onClick={startPairing} data-testid="phone-start">
            {t("phone.start")}
          </Button>
          {error && <p className="mt-3 text-[0.75rem] text-risk">{t("phone.error", { error })}</p>}
        </div>
      </div>
    );
  }

  if (!pairing.paired) {
    return (
      <div className="grid gap-4" data-testid="phone-page">
        <OneQr code={pairing.code} link={pairing.link} fingerprint={pairing.fingerprint} />
        <PhoneCheck />
        <Button variant="quiet" className="justify-self-start" icon={<Unplug size={14} />} onClick={stopPairing}>
          {t("phone.stop")}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-4" data-testid="phone-page">
      <HomePeople />
      {/* Measuring Wi-Fi with the phone (compass, steps, signal): a tool for the Wi-Fi map, folded here. */}
      <details className="group rounded-card border border-line bg-surface" open={state === "live" || undefined}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-4 text-[0.875rem] font-semibold">
          <Compass size={16} className="text-accent" />
          {t("phone.measure")}
          <span className="ml-auto text-[0.75rem] font-normal text-muted">{state === "live" ? t("phone.live") : t("phone.measureHint")}</span>
        </summary>
        <div className="grid gap-4 px-5 pb-5">
          <div className="grid gap-4 lg:grid-cols-[auto_1fr]">
            <div className="rounded-card border border-line bg-surface p-5">
              <div className="flex items-center gap-3">
                <span className={`flex h-12 w-12 items-center justify-center rounded-xl ${tone === "safe" ? "bg-safe/15 text-safe" : tone === "accent" ? "bg-accent/15 text-accent" : "bg-warn/15 text-warn"}`}>
                  <Smartphone size={22} />
                </span>
                <div>
                  <div className="font-display text-[1.0625rem] font-semibold">{pairing.device ?? t("phone.phone")}</div>
                  <div className={`text-[0.75rem] ${tone === "safe" ? "text-safe" : tone === "accent" ? "text-accent" : "text-warn"}`} data-testid="phone-state" data-state={state}>
                    {state === "live" ? t("phone.live") : state === "idle" ? t("phone.idle") : t("phone.waiting")}
                  </div>
                </div>
              </div>
              {state === "idle" && <p className="mt-3 max-w-[16rem] text-[0.75rem] leading-relaxed text-muted">{t("phone.idleHow")}</p>}
              <Button variant="quiet" className="mt-4 w-full" icon={<Unplug size={14} />} onClick={stopPairing}>
                {t("phone.stop")}
              </Button>
            </div>
            <div className="rounded-card border border-line bg-surface p-5 text-[0.8125rem] leading-relaxed">
              <div className="grid grid-cols-3 gap-3 text-center">
                {(
                  [
                    [Compass, frame?.heading !== null && frame?.heading !== undefined ? `${Math.round(frame.heading)}°` : "—", t("phone.heading")],
                    [Footprints, frame ? String(frame.steps) : "—", t("phone.steps")],
                    [Wifi, frame?.linkRssi !== null && frame?.linkRssi !== undefined ? `${frame.linkRssi} dBm` : "—", t("phone.signal")],
                  ] as const
                ).map(([Icon, v, l]) => (
                  <div key={l} className="rounded-xl bg-raised/50 p-3">
                    <Icon size={16} className="mx-auto text-accent" />
                    <div className="num mt-1 font-display text-[1.25rem] font-semibold">{v}</div>
                    <div className="text-[0.6875rem] text-muted">{l}</div>
                  </div>
                ))}
                <p className="col-span-3 text-left text-[0.75rem] text-muted">
                  {t("phone.heard", { count: frame?.scan.length ?? 0, age: frame?.scanAt ? Math.max(0, Math.round((Date.now() - frame.scanAt) / 1000)) : "—" })}
                </p>
              </div>
            </div>
          </div>
          <LiveCompass />
        </div>
      </details>
      {state === "waiting" &&
        (checking ? (
          <PhoneCheck />
        ) : (
          <Button variant="quiet" className="justify-self-start" icon={<Radio size={14} />} onClick={() => setChecking(true)} data-testid="phone-check-open">
            {t("phone.check.open")}
          </Button>
        ))}
    </div>
  );
}
