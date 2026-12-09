import { useRef, useState } from "react";
import { clearCentre, roleOf, setCentre, useHub } from "./hub";
import { Icon } from "./icons";
import { L } from "./lang";
import { why, type Node } from "./nodes";

/**
 * The Home map: the home's centre in the middle, every other PC and server around it, this phone (the
 * remote) below. Drag a device into the middle — or tap it and choose "Make it the centre" — and the map
 * says what will change before anything does; only "Yes" tells the devices.
 */
export function HomeMap() {
  const s = useHub();
  const stage = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; over: boolean } | null>(null);
  const [asking, setAsking] = useState<Node | null>(null);
  const [clearing, setClearing] = useState(false);
  const [picked, setPicked] = useState<Node | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);

  const centre = s.nodes.find((n) => roleOf(n.id) === "centre" && s.live[n.id]?.status?.role?.at > 0) ?? null;
  const ring = s.nodes.filter((n) => n.id !== centre?.id);
  const at = (i: number) => {
    // Around the middle, from the top, clockwise; the bottom is the phone's.
    // One on top; two up left and right; more spread over the upper two thirds.
    const span = ring.length <= 1 ? 0 : ring.length === 2 ? 140 : 240;
    const a = ((-90 - span / 2 + (ring.length <= 1 ? 0 : (span / (ring.length - 1)) * i)) * Math.PI) / 180;
    return { left: 50 + 34 * Math.cos(a), top: 50 + 33 * Math.sin(a) };
  };

  const inMiddle = (x: number, y: number) => {
    const r = stage.current?.getBoundingClientRect();
    if (!r) return false;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height * 0.5;
    return Math.hypot(x - cx, y - cy) < r.width * 0.17;
  };

  const down = (n: Node) => (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const start = { x: e.clientX, y: e.clientY };
    setDrag({ id: n.id, dx: 0, dy: 0, over: false });
    const el = e.currentTarget as HTMLElement;
    const move = (ev: PointerEvent) => setDrag({ id: n.id, dx: ev.clientX - start.x, dy: ev.clientY - start.y, over: inMiddle(ev.clientX, ev.clientY) });
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      setDrag(null);
      const moved = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
      if (moved < 8) setPicked((p) => (p?.id === n.id ? null : n));
      // The centre dragged out of the middle: the home is left without a chosen centre (asked first).
      else if (n.id === centre?.id) {
        if (!inMiddle(ev.clientX, ev.clientY)) setClearing(true);
      } else if (inMiddle(ev.clientX, ev.clientY)) setAsking(n);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const confirm = async () => {
    if (!asking) return;
    setBusy(true);
    setSaid(null);
    const failed = await setCentre(asking.id);
    setBusy(false);
    setAsking(null);
    setPicked(null);
    setSaid(
      failed.length
        ? { text: L(`${asking.name} — центр дому. Не вдалося сказати: ${failed.map((f) => `${f.name} (${why(f.why)})`).join("; ")}`, `${asking.name} is the home's centre. Could not tell: ${failed.map((f) => `${f.name} (${why(f.why)})`).join("; ")}`), bad: true }
        : { text: L(`${asking.name} — тепер центр дому.`, `${asking.name} is now the home's centre.`) },
    );
  };

  const chip = (n: Node, style: React.CSSProperties, middle = false) => {
    const l = s.live[n.id];
    const d = drag?.id === n.id ? drag : null;
    const role = roleOf(n.id);
    return (
      <button
        key={n.id}
        className={`map-node ${middle ? "middle" : ""} ${l && !l.lost ? "on" : "off"} ${d ? "dragging" : ""} ${picked?.id === n.id ? "picked" : ""}`}
        style={{ ...style, transform: `translate(-50%, -50%) translate(${d?.dx ?? 0}px, ${d?.dy ?? 0}px) scale(${d ? 1.08 : 1})` }}
        onPointerDown={down(n)}
        data-testid={`map-${n.id}`}
      >
        <span className="map-icon">
          <Icon name={n.kind === "linux" ? "server" : "pc"} />
        </span>
        <b>{n.name}</b>
        <small>{middle ? L("центр", "centre") : role === "member" ? L("учасник", "member") : n.kind === "linux" ? L("агент", "agent") : L("сам собі центр", "own centre")}</small>
      </button>
    );
  };

  return (
    <section className="card" data-testid="home-map">
      <div className="card-head">
        <h2>{L("Карта дому", "Home map")}</h2>
        <Icon name="compass" />
      </div>
      <p className="muted small">{L("Перетягни пристрій у центр — він стежитиме за мережею за весь дім. Інший на його місце — так само; центр, витягнутий назовні, знімається.", "Drag a device into the middle — it will watch the network for the whole home. Drag another in to replace it; drag the centre out to clear it.")}</p>
      <div className="map-stage" ref={stage}>
        {/* Live lines from the centre: flowing while a device is in touch, red and broken when it went quiet,
            dim and dotted while it sleeps. */}
        <svg className="map-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {ring.map((n, i) => {
            const p = at(i);
            const l = s.live[n.id];
            const power = l?.status?.power as string | undefined;
            const cls = !l ? "wait" : !l.lost ? "live" : power === "asleep" ? "asleep" : power === "off" ? "off" : "lost";
            return <line key={n.id} x1="50" y1="50" x2={p.left} y2={p.top} className={`map-line ${cls}`} vectorEffect="non-scaling-stroke" />;
          })}
          <line x1="50" y1="50" x2="50" y2="93" className="map-line live phone-line" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className={`map-centre ${drag?.over ? "hot" : ""}`}>{!centre && <span>{L("Перетягни сюди", "Drag here")}</span>}</div>
        {centre && chip(centre, { left: "50%", top: "50%" }, true)}
        {ring.map((n, i) => {
          const p = at(i);
          return chip(n, { left: `${p.left}%`, top: `${p.top}%` });
        })}
        <div className="map-node phone" style={{ left: "50%", top: "93%", transform: "translate(-50%, -50%)" }}>
          <span className="map-icon">
            <Icon name="phone" />
          </span>
          <b>{L("Цей телефон", "This phone")}</b>
          <small>{L("пульт", "remote")}</small>
        </div>
      </div>

      {picked && !asking && (
        <div className="confirm">
          <p>
            <b>{picked.name}</b> ·{" "}
            {roleOf(picked.id) === "centre" && s.live[picked.id]?.status?.role?.at > 0
              ? L("центр дому: стежить за мережею за всіх і тримає групи пристроїв.", "the home's centre: watches the network for everyone and keeps the device groups.")
              : roleOf(picked.id) === "member"
                ? L("учасник: свої тривоги лишає, про мережу повідомляє центр.", "a member: keeps its own alerts; the centre tells about the network.")
                : L("поки сам собі центр (центр дому не вибрано).", "its own centre for now (no home centre chosen).")}
          </p>
          {!(roleOf(picked.id) === "centre" && s.live[picked.id]?.status?.role?.at > 0) && (
            <div className="actions">
              <button className="primary" onClick={() => setAsking(picked)}>
                {L("Зробити центром", "Make it the centre")}
              </button>
            </div>
          )}
        </div>
      )}

      {asking && (
        <div className="confirm" data-testid="map-confirm">
          <p>
            <b>{L("Що зміниться", "What will change")}</b>
          </p>
          <ul className="changes">
            <li>{L(`${asking.name} стане центром дому: стежитиме за мережею за всіх (роутер, DNS, інтернет, нові й чужі пристрої, гості) і триматиме групи.`, `${asking.name} becomes the home's centre: it watches the network for everyone (router, DNS, internet, new and strange devices, guests) and keeps the groups.`)}</li>
            {asking.kind === "linux" && <li>{L("Сервер працює цілодобово — мережа під наглядом, навіть коли всі ПК вимкнені.", "A server runs day and night — the network stays watched even when every PC is off.")}</li>}
            {s.nodes
              .filter((n) => n.id !== asking.id)
              .map((n) => (
                <li key={n.id}>
                  {L(`${n.name} стане учасником: свої тривоги (диск, перегрів, вхід) лишить, а про мережу мовчатиме.`, `${n.name} becomes a member: keeps its own alerts (disk, heat, sign-ins), stays quiet about the network.`)}
                  {s.live[n.id]?.lost ? L(" Зараз не на зв'язку — скажу, щойно з'явиться.", " Out of touch now — it will be told as soon as it is back.") : ""}
                </li>
              ))}
            <li>{L("Цей телефон лишається пультом: бачить усе й керує всім.", "This phone stays the remote: it sees everything and controls everything.")}</li>
          </ul>
          <div className="actions">
            <button className="primary" disabled={busy} onClick={confirm}>
              {busy ? L("Кажу пристроям…", "Telling the devices…") : L("Так, зробити", "Yes, do it")}
            </button>
            <button onClick={() => setAsking(null)} disabled={busy}>
              {L("Ні", "No")}
            </button>
          </div>
        </div>
      )}
      {clearing && centre && (
        <div className="confirm" data-testid="map-clear">
          <p>
            <b>{L(`Зняти ${centre.name} з центру?`, `Take ${centre.name} out of the centre?`)}</b>
          </p>
          <p className="muted small">{L("Кожен пристрій знову стежитиме за мережею сам, і тривоги про мережу можуть повторюватися з кількох ПК. Щоб поставити інший центр, просто перетягни його в середину.", "Each device watches the network on its own again, and network alerts may repeat from several PCs. To put another centre, just drag it into the middle.")}</p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const failed = await clearCentre();
                setBusy(false);
                setClearing(false);
                setPicked(null);
                setSaid(failed.length ? { text: L(`Центр знято. Не вдалося сказати: ${failed.map((f) => f.name).join(", ")}`, `The centre is cleared. Could not tell: ${failed.map((f) => f.name).join(", ")}`), bad: true } : { text: L("Центр знято: кожен пристрій сам собі.", "The centre is cleared: each device on its own.") });
              }}
            >
              {L("Так, зняти", "Yes, clear it")}
            </button>
            <button onClick={() => setClearing(false)} disabled={busy}>
              {L("Ні", "No")}
            </button>
          </div>
        </div>
      )}
      {said && <p className={`state ${said.bad ? "warn" : "ok"}`}>{said.text}</p>}
    </section>
  );
}
