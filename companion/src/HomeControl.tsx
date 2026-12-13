import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { call, why } from "./nodes";
import { can, groupAct, mainPc, saveGroups, useHub, type Group } from "./hub";
import { L } from "./lang";
import { confirmed, haptic, Sheet } from "./ui";
import { Icon } from "./icons";
import { HomeMap } from "./HomeMap";

/**
 * The admin's home controls at the top of the Network tab (2.0): a child's internet (pause now, until
 * morning, a daily schedule), the guest Wi-Fi as a QR, the home's map — each a tile that opens a sheet.
 */
export function HomeControl() {
  const s = useHub();
  const [open, setOpen] = useState<"" | "kid" | "guest" | "map">("");
  if (!can.control(s.role) || !mainPc(s)) return null;
  const kids = (s.home?.groups ?? []).filter((g) => /дит|kid|child|діт|син|доч/i.test(g.name));
  const kidOff = kids.some((g) => g.wifiOff);
  return (
    <>
      <div className="ctl-tiles" data-hscroll>
        <button className={`ctl ${kidOff ? "on" : ""}`} onClick={() => setOpen("kid")} data-testid="ctl-kid">
          <span className="rt-icon">👧</span>
          <b>{L("Дитина", "Child")}</b>
          <small>{!kids.length ? L("налаштувати", "set up") : kidOff ? L("інтернет на паузі", "internet paused") : kids.some((g) => g.pause) ? L(`розклад ${kids.find((g) => g.pause)?.pause?.from}–${kids.find((g) => g.pause)?.pause?.to}`, `schedule ${kids.find((g) => g.pause)?.pause?.from}–${kids.find((g) => g.pause)?.pause?.to}`) : L("інтернет є", "online")}</small>
        </button>
        <button className="ctl" onClick={() => setOpen("guest")} data-testid="ctl-guest">
          <span className="rt-icon">
            <Icon name="network" />
          </span>
          <b>{L("Гостям", "Guests")}</b>
          <small>{L("QR для Wi-Fi", "Wi-Fi QR")}</small>
        </button>
        <button className="ctl" onClick={() => setOpen("map")} data-testid="ctl-map">
          <span className="rt-icon">
            <Icon name="compass" />
          </span>
          <b>{L("Карта", "Map")}</b>
          <small>{L("хто з ким", "who is where")}</small>
        </button>
      </div>
      <Sheet open={open === "kid"} close={() => setOpen("")} title={L("Дитина", "Child")}>
        <Kid groups={kids} />
      </Sheet>
      <Sheet open={open === "guest"} close={() => setOpen("")} title={L("Wi-Fi для гостей", "Wi-Fi for guests")}>
        {open === "guest" && <GuestQr />}
      </Sheet>
      <Sheet open={open === "map"} close={() => setOpen("")} title={L("Карта дому", "The home's map")} tall>
        {open === "map" && <HomeMap />}
      </Sheet>
    </>
  );
}

const until = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function Kid({ groups }: { groups: Group[] }) {
  const s = useHub();
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const devices = s.home?.devices ?? [];
  const run = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setSaid(null);
    try {
      await f();
      haptic(18);
      setSaid(done);
    } catch (e) {
      const m = String(e);
      setSaid(m.includes("no-saved") || m.includes("unsupported") ? L("Пауза йде через роутер: на ПК у «Wi-Fi → Роутер» збережи вхід до роутера (поки що — ASUS).", "The pause goes through the router: on the PC, in Wi-Fi → Router, save the router login (ASUS for now).") : why(e));
    } finally {
      setBusy(false);
    }
  };
  if (!groups.length)
    return (
      <div className="kid">
        <p className="muted">{L("Створи групу «Дитина» й додай туди дитячі пристрої — тоді тут можна буде поставити інтернет на паузу одним дотиком і задати розклад.", "Make a group called “Child” and put the child's devices in it — then you can pause the internet here in one tap and set a schedule.")}</p>
        <button
          className="primary"
          disabled={busy}
          onClick={() => run(() => saveGroups([...(s.home?.groups ?? []), { id: "", name: L("Дитина", "Child"), macs: [], quiet: false }]), L("Групу створено. Додай пристрої: у списку нижче утримуй пристрій → «Дитина».", "The group is made. Add devices: in the list below, hold a device → “Child”."))}
        >
          {L("Створити групу «Дитина»", "Make the “Child” group")}
        </button>
        {said && <p className="muted small">{said}</p>}
      </div>
    );
  return (
    <div className="kid">
      {groups.map((g) => (
        <KidGroup key={g.id} g={g} names={devices.filter((d) => g.macs.includes(d.mac.toUpperCase())).map((d) => d.name || d.ip)} busy={busy} run={run} />
      ))}
      {said && <p className="muted small">{said}</p>}
    </div>
  );
}

function KidGroup({ g, names, busy, run }: { g: Group; names: string[]; busy: boolean; run: (f: () => Promise<unknown>, done: string) => void }) {
  const [from, setFrom] = useState(g.pause?.from ?? "22:00");
  const [to, setTo] = useState(g.pause?.to ?? "07:00");
  const morning = () => {
    const d = new Date();
    d.setHours(7, 0, 0, 0);
    if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
    return Math.round((d.getTime() - Date.now()) / 60000);
  };
  const pause = async (minutes: number, label: string) => {
    if (!(await confirmed(L(`Пауза інтернету: ${g.name}`, `Pause the internet: ${g.name}`), label))) return;
    run(() => groupAct(g.id, "wifi", { on: false, minutes }), L(`Інтернет на паузі — ${label}.`, `The internet is paused — ${label}.`));
  };
  return (
    <section className="kid-group">
      <div className={`kid-state ${g.wifiOff ? "off" : "on"}`}>
        <b>{g.wifiOff ? L("Інтернет на паузі", "Internet paused") : L("Інтернет є", "Online")}</b>
        <small>{g.wifiOff && g.offUntil ? L(`до ${until(g.offUntil)}`, `until ${until(g.offUntil)}`) : names.length ? names.join(", ") : L("у групі ще немає пристроїв", "no devices in the group yet")}</small>
      </div>
      {g.wifiOff ? (
        <button className="primary" disabled={busy} onClick={() => run(() => groupAct(g.id, "wifi", { on: true }), L("Інтернет повернено.", "The internet is back."))}>
          {L("Повернути інтернет", "Bring the internet back")}
        </button>
      ) : (
        <div className="kid-pause">
          <button disabled={busy || !names.length} onClick={() => void pause(60, L("на годину", "for an hour"))}>
            {L("На годину", "For an hour")}
          </button>
          <button disabled={busy || !names.length} onClick={() => void pause(morning(), L("до ранку (07:00)", "until morning (07:00)"))}>
            {L("До ранку", "Until morning")}
          </button>
        </div>
      )}
      <p className="row-title">{L("Щоденний розклад: без інтернету", "Daily schedule: no internet")}</p>
      <div className="kid-sched">
        <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span>—</span>
        <input type="time" value={to} onChange={(e) => setTo(e.target.value)} />
        <button disabled={busy} onClick={() => run(() => groupAct(g.id, "pause", { from, to }), L(`Щодня з ${from} до ${to} — без інтернету.`, `Every day from ${from} to ${to} — no internet.`))}>
          {L("Зберегти", "Save")}
        </button>
      </div>
      {g.pause && (
        <button className="ghost" disabled={busy} onClick={() => run(() => groupAct(g.id, "pause", {}), L("Розклад прибрано.", "The schedule is removed."))}>
          {L("Прибрати розклад", "Remove the schedule")}
        </button>
      )}
    </section>
  );
}

function GuestQr() {
  const [list, setList] = useState<{ ssid: string; password: string; band: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [img, setImg] = useState<string>("");
  const [show, setShow] = useState(false);
  useEffect(() => {
    const pc = mainPc();
    if (!pc) return;
    call<{ guests: { ssid: string; password: string; band: string }[] }>(pc, "/home/guest", {}, 20_000)
      .then((r) => setList(r.guests))
      .catch((e) => setErr(String(e).includes("no-saved") || String(e).includes("unsupported") ? L("Гостьову мережу читаю з роутера: на ПК у «Wi-Fi → Роутер» збережи вхід до роутера (поки що — ASUS).", "I read the guest network from the router: on the PC, in Wi-Fi → Router, save the router login (ASUS for now).") : why(e)));
  }, []);
  const g = list?.[0];
  useEffect(() => {
    if (!g) return;
    const esc = (v: string) => v.replace(/([\;,:"])/g, "\\$1");
    QRCode.toDataURL(`WIFI:T:${g.password ? "WPA" : "nopass"};S:${esc(g.ssid)};P:${esc(g.password)};;`, { margin: 1, width: 560 }).then(setImg);
  }, [g?.ssid, g?.password]);
  if (err) return <p className="muted">{err}</p>;
  if (!list) return <div className="skeleton-row" />;
  if (!g) return <p className="muted">{L("У роутері немає увімкненої гостьової мережі. Увімкни її на ПК: «Wi-Fi → Роутер → Гостьова мережа».", "The router has no guest network on. Turn it on on the PC: Wi-Fi → Router → Guest network.")}</p>;
  return (
    <div className="guest-qr">
      {img && <img src={img} alt="" />}
      <b>{g.ssid}</b>
      <small className="muted">{L("Гість наводить камеру телефона — і під'єднується без пароля.", "The guest points their phone's camera — and joins without typing the password.")}</small>
      {g.password && (
        <button className="ghost" onClick={() => setShow(!show)}>
          {show ? g.password : L("Показати пароль", "Show the password")}
        </button>
      )}
    </div>
  );
}
