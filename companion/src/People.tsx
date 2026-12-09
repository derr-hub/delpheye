import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { invite, people, setRole, type Person, type Role } from "./hub";
import { Icon } from "./icons";
import { L } from "./lang";
import { why } from "./nodes";
import { ago } from "./words";

const roleWords = (r: Role) =>
  ({ admin: L("Адміністратор", "Admin"), family: L("Сім'я", "Family"), child: L("Дитина", "Child"), guest: L("Гість", "Guest") })[r];

const roleHint = (r: Role) =>
  ({
    admin: L("Змінює все в домі: ролі, групи, роутер, керує ПК.", "Changes everything: roles, groups, the router, controls the PCs."),
    family: L("Бачить дім і тривоги, пише й питає Око. Нічого не змінює.", "Sees the home and alarms, writes and asks the Eye. Changes nothing."),
    child: L("Розмови й Око. Тривоги дому не бачить.", "Conversations and the Eye. Does not see the home's alarms."),
    guest: L("Лише «я тут» на час гостювання.", "Only “I am here” while visiting."),
  })[r];

/**
 * The home's people (admin only): every phone with its role, and an invite for a new one — its QR code
 * downloads the app from the home's PC and brings the new phone in with the role chosen here.
 */
export function People() {
  const [list, setList] = useState<Person[] | null>(null);
  const [role, setNewRole] = useState<Role>("family");
  const [name, setName] = useState("");
  const [qr, setQr] = useState<{ svg: string; url: string; until: number } | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    people().then(setList).catch(() => setList([]));
  }, []);

  const change = async (p: Person, r: Role) => {
    setSaid(null);
    try {
      setList(await setRole(p.device, r));
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    }
  };

  const make = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const r = await invite(role, name);
      const url = r.pages[0] ?? r.link;
      const svg = await QRCode.toString(url, { type: "svg", margin: 1, color: { dark: "#0f1216", light: "#ffffff" } });
      setQr({ svg, url, until: r.invite.until });
      setName("");
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    }
    setBusy(false);
  };

  return (
    <section className="card" data-testid="people">
      <div className="card-head">
        <h2>{L("Люди вдома", "People at home")}</h2>
        <Icon name="phone" />
      </div>
      <p className="muted small">{L("Хто з якими правами. Роль перевіряє ПК дому за ключем телефона — підробити її не можна.", "Who has which rights. The home's PC checks the role by the phone's key — it cannot be faked.")}</p>
      <ul className="people">
        {(list ?? []).map((p) => (
          <li key={p.device}>
            <div className="who">
              <b>{p.device}</b>
              <small className="muted">
                {roleWords(p.role)} · {p.seen ? ago(p.seen) : L("ще не був", "not yet seen")}
                {p.secure ? " · 🔒" : ""}
              </small>
            </div>
            <select value={p.role} onChange={(e) => void change(p, e.target.value as Role)} aria-label={L("Роль", "Role")}>
              {(["admin", "family", "child", "guest"] as Role[]).map((r) => (
                <option key={r} value={r}>
                  {roleWords(r)}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>

      <p className="group-title">{L("Запросити телефон", "Invite a phone")}</p>
      <div className="seg">
        {(["family", "child", "guest", "admin"] as Role[]).map((r) => (
          <button key={r} className={role === r ? "on" : ""} onClick={() => setNewRole(r)}>
            {roleWords(r)}
          </button>
        ))}
      </div>
      <p className="muted small">{roleHint(role)}</p>
      <div className="add-row">
        <input value={name} placeholder={L("Ім'я, напр. «Мама»", "A name, e.g. “Mum”")} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={busy} onClick={() => void make()}>
          {L("Створити QR", "Make a QR")}
        </button>
      </div>
      {qr && (
        <div className="invite" data-testid="invite-qr">
          <div className="qr" dangerouslySetInnerHTML={{ __html: qr.svg }} />
          <p className="small">{L("Наведи камеру нового телефона: він завантажить DelphEye з ПК дому. Після встановлення в застосунку — «Сканувати QR» і цей самий код. Діє одноразово, 24 години.", "Point the new phone's camera here: it downloads DelphEye from the home's PC. After installing, in the app: “Scan the QR” and this same code. Works once, for 24 hours.")}</p>
        </div>
      )}
      {said && <p className={`state ${said.bad ? "warn" : "ok"}`}>{said.text}</p>}
    </section>
  );
}
