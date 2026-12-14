import { useState } from "react";
import { groupAct, saveGroups, useHub, type Device, type Group } from "./hub";
import { Icon } from "./icons";
import { L } from "./lang";
import { why } from "./nodes";

const label = (d: Device) => d.name || d.maker || d.ip;

/**
 * The home's groups ("Kids' room", "Cameras"): named sets of the network's devices, kept on the home's centre
 * so every phone of the family sees the same. On a whole group at once: say whose its devices are, watch
 * them, or keep quiet about them (their alerts go to the history without a notification). The Eye knows them.
 */
export function Groups() {
  const s = useHub();
  const h = s.home;
  const groups: Group[] = h?.groups ?? [];
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  if (!h) return null;
  if (h.groups === undefined)
    return (
      <section className="card">
        <h2>{L("Групи пристроїв", "Device groups")}</h2>
        <p className="muted small">{L("Онови DelphEye на ПК до 0.11, щоб збирати пристрої в групи.", "Update DelphEye on the PC to 0.11 to gather devices into groups.")}</p>
      </section>
    );

  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setSaid(null);
    try {
      await f();
      if (done) setSaid({ text: done });
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    }
    setBusy(false);
  };

  const add = () =>
    run(async () => {
      const n = name.trim();
      if (!n) return;
      const list = await saveGroups([...groups, { id: "", name: n, macs: [], quiet: false }]);
      setName("");
      setEditing(list[list.length - 1]?.id ?? null);
    });
  const toggle = (g: Group, mac: string) =>
    run(() =>
      saveGroups(
        groups.map((x) => {
          if (x.id === g.id) return { ...x, macs: x.macs.includes(mac) ? x.macs.filter((m) => m !== mac) : [...x.macs, mac] };
          // A device sits in one group: taken into this one, it leaves the other.
          return { ...x, macs: x.macs.filter((m) => m !== mac) };
        }),
      ),
    );
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = (g: Group) => run(() => saveGroups(groups.filter((x) => x.id !== g.id)), L(`Групу «${g.name}» прибрано (пристрої лишилися).`, `Group "${g.name}" removed (its devices stay).`));

  const devices = h.devices.filter((d) => !d.thisPc);
  return (
    <section className="card" data-testid="groups">
      <div className="card-head">
        <h2>{L("Групи пристроїв", "Device groups")}</h2>
        <Icon name="devices" />
      </div>
      <p className="muted small">{L("Збери пристрої в групи — «Дитяча», «Камери», «Гості» — і роби з групою все разом.", "Gather devices into groups — “Kids' room”, “Cameras”, “Guests” — and act on a group at once.")}</p>
      <div className="grid-gap">
        {groups.map((g) => {
          const members = h.devices.filter((d) => g.macs.includes(d.mac.toUpperCase()) || g.macs.includes(d.mac));
          const open = editing === g.id;
          return (
            <div key={g.id} className="group-card" data-testid={`group-${g.name}`}>
              <div className="head">
                <b>{g.name}</b>
                <small className="muted">
                  {members.length} {L("пристр.", "devices")}
                  {g.quiet ? L(" · без сповіщень", " · kept quiet") : ""}
                </small>
              </div>
              {members.length > 0 && <p className="muted small">{members.map(label).join(", ")}</p>}
              <div className="chips">
                <button onClick={() => setEditing(open ? null : g.id)} className={open ? "on" : ""}>
                  {open ? L("Готово", "Done") : L("Склад", "Devices")}
                </button>
                <button disabled={busy || !members.length} onClick={() => run(() => groupAct(g.id, "trust", { trust: "mine" }), L(`«${g.name}»: усе — твоє.`, `"${g.name}": all yours.`))}>
                  {L("Усе моє", "All mine")}
                </button>
                <button disabled={busy || !members.length} onClick={() => run(() => groupAct(g.id, "trust", { trust: "family" }), L(`«${g.name}»: усе — сім'ї.`, `"${g.name}": all family's.`))}>
                  {L("Сім'ї", "Family")}
                </button>
                <button disabled={busy || !members.length} onClick={() => run(() => groupAct(g.id, "trust", { trust: "guest", days: 3 }), L(`«${g.name}»: гості на 3 дні.`, `"${g.name}": guests for 3 days.`))}>
                  {L("Гості на 3 дні", "Guests, 3 days")}
                </button>
                <button disabled={busy || !members.length} onClick={() => run(() => groupAct(g.id, "watch", { on: true }), L(`Стежу за «${g.name}»: скажу, якщо щось зникне на 3 хв.`, `Watching "${g.name}": I will say if anything is gone for 3 min.`))}>
                  {L("Стежити", "Watch")}
                </button>
                <button
                  className={g.wifiOff ? "on" : ""}
                  disabled={busy || !members.length}
                  onClick={() => run(() => groupAct(g.id, "wifi", { on: !!g.wifiOff }), g.wifiOff ? L(`«${g.name}» знову в Wi-Fi.`, `"${g.name}" is back on Wi-Fi.`) : L(`«${g.name}» відключено від Wi-Fi роутера.`, `"${g.name}" is off the router's Wi-Fi.`))}
                >
                  {g.wifiOff ? L("Повернути Wi-Fi", "Wi-Fi back") : L("Вимкнути Wi-Fi", "Wi-Fi off")}
                </button>
                <button
                  className={g.pause ? "on" : ""}
                  disabled={busy || !members.length}
                  onClick={() => run(() => groupAct(g.id, "pause", g.pause ? {} : { from: "22:00", to: "07:00" }), g.pause ? L("Нічну паузу знято.", "The night pause is off.") : L(`«${g.name}»: без Wi-Fi щодня з 22:00 до 07:00.`, `"${g.name}": no Wi-Fi daily from 22:00 to 07:00.`))}
                >
                  {g.pause ? L(`Пауза ${g.pause.from}–${g.pause.to}`, `Pause ${g.pause.from}–${g.pause.to}`) : L("Пауза на ніч", "Night pause")}
                </button>
                <button className={g.quiet ? "on" : ""} disabled={busy} onClick={() => run(() => groupAct(g.id, "quiet", { on: !g.quiet }))}>
                  {g.quiet ? L("Тиша: увімк.", "Quiet: on") : L("Тиша", "Quiet")}
                </button>
                {removing === g.id ? (
                  <>
                    <button className="danger" disabled={busy} onClick={() => (setRemoving(null), remove(g))}>
                      {L("Так, прибрати", "Yes, remove")}
                    </button>
                    <button disabled={busy} onClick={() => setRemoving(null)}>
                      {L("Ні", "No")}
                    </button>
                  </>
                ) : (
                  <button disabled={busy} onClick={() => setRemoving(g.id)}>
                    {L("Прибрати", "Remove")}
                  </button>
                )}
              </div>
              {open && (
                <div className="chips">
                  {devices.map((d) => {
                    const inside = g.macs.includes(d.mac.toUpperCase()) || g.macs.includes(d.mac);
                    return (
                      <button key={d.mac} className={inside ? "on" : ""} disabled={busy} onClick={() => toggle(g, d.mac.toUpperCase())}>
                        {inside ? "✓ " : ""}
                        {label(d)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="add-row">
        <input value={name} placeholder={L("Нова група, напр. «Камери»", "New group, e.g. “Cameras”")} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <button disabled={busy || !name.trim()} onClick={() => void add()}>
          {L("Додати", "Add")}
        </button>
      </div>
      {said && <p className={`state ${said.bad ? "warn" : "ok"}`}>{said.text}</p>}
    </section>
  );
}
