import { roleOf, useHub, verdict } from "./hub";
import { L } from "./lang";

/**
 * The home's pulse: one ring, one arc for each PC and server (and one for the network), coloured by how it is
 * — calm, something to check, alarm, asleep or out of touch. The middle says it in words. It breathes while
 * all is calm and beats faster when something needs you.
 */
export function PulseRing() {
  const s = useHub();
  const v = verdict(s);
  const now = Date.now() / 1000;
  const parts = s.nodes.map((n) => {
    const l = s.live[n.id];
    const power = l?.status?.power as string | undefined;
    const hot = (l?.alerts ?? []).filter((a) => now - a.at < 3600 && a.event !== "forecast");
    const state = !l ? "wait" : l.lost ? (power === "asleep" ? "asleep" : power === "off" ? "off" : "lost") : hot.some((a) => a.level === "risk") ? "risk" : hot.some((a) => a.level === "warn") ? "warn" : "ok";
    return { id: n.id, name: n.name, state, centre: roleOf(n.id) === "centre" };
  });
  if (s.home) {
    const strangers = s.home.devices.filter((d) => d.trust === "stranger" && d.online).length;
    const homeHot = s.homeAlerts.filter((a) => now - a.at < 3600 && a.event !== "forecast");
    parts.push({ id: "net", name: L("Мережа", "Network"), state: strangers || homeHot.some((a) => a.level === "risk") ? "risk" : homeHot.some((a) => a.level === "warn") ? "warn" : "ok", centre: false });
  }
  // The words and the ring agree: "something to check" (a new device, an older alert) is never an all-green ring.
  if ((v.level === "check" || v.level === "alarm") && !parts.some((p) => p.state === "warn" || p.state === "risk")) {
    const tone = v.level === "alarm" ? "risk" : "warn";
    const net = parts.find((p) => p.id === "net");
    for (const p of net ? [net] : parts.filter((x) => x.state === "ok")) p.state = tone;
  }
  const online = s.nodes.filter((n) => s.live[n.id] && !s.live[n.id].lost).length;
  const R = 52;
  const C = 2 * Math.PI * R;
  const gap = parts.length > 1 ? 6 : 0;
  const seg = parts.length ? C / parts.length : C;

  return (
    <div className={`pulse ${v.level}`} data-testid="pulse-ring" aria-label={L("Пульс дому", "The home's pulse")}>
      <svg viewBox="0 0 128 128" className="pulse-svg">
        <circle cx="64" cy="64" r={R} className="pulse-track" />
        {parts.map((p, i) => (
          <circle
            key={p.id}
            cx="64"
            cy="64"
            r={R}
            className={`pulse-arc ${p.state}`}
            strokeDasharray={`${Math.max(2, seg - gap)} ${C}`}
            strokeDashoffset={-i * seg}
            transform="rotate(-90 64 64)"
          >
            <title>{`${p.name}${p.centre ? L(" · центр", " · centre") : ""}`}</title>
          </circle>
        ))}
      </svg>
      <div className="pulse-mid">
        <b>{v.level === "alarm" ? L("Тривога", "Alarm") : v.level === "check" ? L("Увага", "Check") : L("Спокійно", "Calm")}</b>
        <small>
          {online}/{s.nodes.length} {L("на зв'язку", "online")}
        </small>
      </div>
    </div>
  );
}

/** The legend under the ring: which arc is which. */
export function PulseLegend() {
  const s = useHub();
  return (
    <div className="pulse-legend">
      {s.nodes.map((n) => {
        const l = s.live[n.id];
        const power = l?.status?.power as string | undefined;
        const word = !l ? "…" : !l.lost ? L("активний", "active") : power === "asleep" ? L("спить", "asleep") : power === "off" ? L("вимкнений", "off") : L("не відповідає", "not answering");
        return (
          <span key={n.id} className={!l ? "" : !l.lost ? "ok" : power === "asleep" ? "asleep" : power === "off" ? "off" : "lost"}>
            <i />
            {n.name} · {word}
          </span>
        );
      })}
    </div>
  );
}
