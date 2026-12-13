import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import QRCode from "qrcode";
import { BatteryMedium, BellRing, Fingerprint, Lock, MessageSquare, Send, Smartphone, Trash2, UserPlus } from "lucide-react";
import { Button } from "../../components/ui";

type Role = "admin" | "family" | "child" | "guest";
interface Person {
  device: string;
  role: Role;
  seen: number;
  secure: boolean;
  presence: boolean;
  paired?: number;
  ip?: string | null;
  app?: string | null;
  battery?: number | null;
  fingerprint?: string | null;
}

function useWords() {
  const { i18n } = useTranslation();
  const uk = i18n.language.startsWith("uk");
  return (u: string, e: string) => (uk ? u : e);
}

/**
 * The home's phones on the PC (1.0): who they are to the home (a role the PC itself checks), when each was
 * last in touch, whether the link is secure — and, for each: write to it, or make it ring ("find my phone").
 * Below, an invite for a new phone with its role chosen now.
 */
export function HomePeople() {
  const w = useWords();
  const [list, setList] = useState<Person[] | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [role, setRole] = useState<Role>("family");
  const [name, setName] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [forgetting, setForgetting] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  // Where the Eye sends what it found for the person at this PC ("find the cause and tell me on the phone").
  const [mine, setMine] = useState("");
  useEffect(() => {
    invoke<{ key: string; value: string }[]>("settings_all")
      .then((l) => setMine(l.find((x) => x.key === "my_phone")?.value ?? ""))
      .catch(() => {});
  }, []);
  const chooseMine = (device: string) => invoke("settings_set", { key: "my_phone", value: device }).then(() => setMine(device));
  useEffect(() => {
    void import("@tauri-apps/api/app").then((m) => m.getVersion()).then(setVersion).catch(() => {});
  }, []);

  const load = () => invoke<Person[]>("companion_people").then(setList).catch(() => setList([]));
  useEffect(() => {
    void load();
  }, []);

  const words: Record<Role, string> = { admin: w("Адміністратор", "Admin"), family: w("Сім'я", "Family"), child: w("Дитина", "Child"), guest: w("Гість", "Guest") };
  const fail = (e: unknown) => {
    const s = String(e);
    setSaid({ text: s.includes("last-admin") ? w("Це останній адміністратор — спершу признач іншого.", "This is the last admin — make someone else admin first.") : s, bad: true });
  };
  const ago = (t: number) => {
    if (!t) return w("ще не був на зв'язку", "not in touch yet");
    const m = Math.round((Date.now() / 1000 - t) / 60);
    return m < 2 ? w("щойно", "just now") : m < 60 ? w(`${m} хв тому`, `${m} min ago`) : m < 1440 ? w(`${Math.round(m / 60)} год тому`, `${Math.round(m / 60)} h ago`) : w(`${Math.round(m / 1440)} дн тому`, `${Math.round(m / 1440)} d ago`);
  };

  return (
    <section className="rounded-card border border-line bg-surface p-5" data-testid="home-people">
      <h3 className="flex items-center gap-2 text-[0.9375rem] font-semibold">
        <Smartphone size={17} className="text-accent" />
        {w("Телефони дому", "The home's phones")}
      </h3>
      <p className="mt-1 max-w-[70ch] text-[0.75rem] leading-relaxed text-muted">{w("Роль кожного телефона перевіряє цей ПК за його ключем. Змінити роль може адміністратор — на телефоні або тут, за цим ПК.", "This PC checks each phone's role by its key. An admin changes roles — on the phone, or here at this PC.")}</p>
      <ul className="mt-3 grid gap-2">
        {(list ?? []).map((p) => (
          <li key={p.device} className="rounded-xl bg-raised/40 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[0.875rem] font-medium">
                  {p.device}
                  {p.secure && <Lock size={12} className="text-safe" aria-label={w("захищений зв'язок", "secure link")} />}
                  {(mine ? mine === p.device : (list ?? []).filter((x) => x.role === "admin").length === 1 && p.role === "admin") ? (
                    <span className="rounded-full bg-brand2/15 px-2 text-[0.625rem] font-normal text-brand2" title={w("Сюди Око надсилає те, що знайшло для тебе", "The Eye sends what it found for you here")}>
                      {w("мій", "mine")}
                    </span>
                  ) : (
                    <button onClick={() => void chooseMine(p.device)} className="rounded-full px-2 text-[0.625rem] font-normal text-muted hover:bg-raised hover:text-fg" title={w("Око надсилатиме сюди те, що знайшло для тебе", "The Eye will send what it found for you here")}>
                      {w("це мій", "this is mine")}
                    </button>
                  )}
                </div>
                <div className="text-[0.75rem] text-muted">{ago(p.seen)}</div>
              </div>
              {/* What the phone told about itself, beside the role and actions. */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.6875rem] text-muted">
                {p.battery != null && (
                  <span className="flex items-center gap-1" title={w("Батарея", "Battery")}>
                    <BatteryMedium size={13} className={p.battery <= 15 ? "text-risk" : ""} /> {p.battery}%
                  </span>
                )}
                {p.app && (
                  <span className={version && p.app !== version ? "text-warn" : ""} title={w("Версія застосунку", "App version")}>
                    v{p.app}
                    {version && p.app !== version ? w(" · варто оновити", " · update it") : ""}
                  </span>
                )}
                {p.fingerprint && (
                  <span className="num flex items-center gap-1" title={w("Відбиток ключа — такий самий має бути в застосунку", "Key fingerprint — the app shows the same")}>
                    <Fingerprint size={13} /> {p.fingerprint}
                  </span>
                )}
                {p.ip && <span className="num">{p.ip}</span>}
                {!!p.paired && <span>{w("з ", "since ")}{new Date(p.paired * 1000).toLocaleDateString()}</span>}
              </div>
              <select
                value={p.role}
                onChange={(e) =>
                  invoke<Person[]>("companion_set_role", { device: p.device, role: e.target.value })
                    .then(setList)
                    .catch(fail)
                }
                className="rounded-lg border border-line bg-surface px-2 py-1.5 text-[0.75rem]"
                aria-label={w("Роль", "Role")}
              >
                {(Object.keys(words) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {words[r]}
                  </option>
                ))}
              </select>
              <Button variant="quiet" icon={<MessageSquare size={13} />} onClick={() => setWriting(writing === p.device ? null : p.device)}>
                {w("Написати", "Write")}
              </Button>
              <Button
                variant="quiet"
                icon={<BellRing size={13} />}
                onClick={() =>
                  invoke("companion_message", { to: p.device, text: w("Тебе шукають — цей телефон дзвонить з ПК.", "Someone is looking for you — this phone rings from the PC."), ring: true })
                    .then(() => setSaid({ text: w(`${p.device} задзвонить, щойно отримає (до пів хвилини).`, `${p.device} rings as soon as it gets it (up to half a minute).`) }))
                    .catch(fail)
                }
              >
                {w("Знайти", "Find")}
              </Button>
              <Button variant="quiet" icon={<Trash2 size={13} />} onClick={() => setForgetting(forgetting === p.device ? null : p.device)} aria-label={w("Забути телефон", "Forget the phone")}>
                {w("Забути", "Forget")}
              </Button>
            </div>
            {forgetting === p.device && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-risk/40 bg-risk/5 px-3 py-2 text-[0.75rem]">
                <span className="min-w-0 flex-1">{w(`Забути ${p.device}? Він більше не бачитиме дім, доки його не запросять знову.`, `Forget ${p.device}? It no longer sees the home until invited again.`)}</span>
                <Button variant="quiet" onClick={() => setForgetting(null)}>{w("Скасувати", "Cancel")}</Button>
                <Button
                  variant="danger"
                  onClick={() =>
                    (p.role === "admin" && (list ?? []).filter((x) => x.role === "admin").length <= 1
                      ? Promise.reject("last-admin")
                      : invoke("companion_forget_phone", { device: p.device })
                    )
                      .then(() => {
                        setForgetting(null);
                        setSaid({ text: w(`${p.device} забуто.`, `${p.device} forgotten.`) });
                        void load();
                      })
                      .catch(fail)
                  }
                >
                  {w("Так, забути", "Yes, forget")}
                </Button>
              </div>
            )}
            {writing === p.device && (
              <div className="mt-3 flex gap-2">
                <input value={text} onChange={(e) => setText(e.target.value)} placeholder={w("Повідомлення на телефон…", "A message to the phone…")} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-[0.8125rem]" />
                <Button
                  variant="primary"
                  icon={<Send size={13} />}
                  disabled={!text.trim()}
                  onClick={() =>
                    invoke("companion_message", { to: p.device, text, ring: false })
                      .then(() => {
                        setText("");
                        setWriting(null);
                        setSaid({ text: w("Надіслано — прийде сповіщенням.", "Sent — it arrives as a notification.") });
                      })
                      .catch(fail)
                  }
                >
                  {w("Надіслати", "Send")}
                </Button>
              </div>
            )}
          </li>
        ))}
        {list && !list.length && <li className="text-[0.75rem] text-muted">{w("Ще жодного телефона.", "No phones yet.")}</li>}
      </ul>

      <div className="mt-5 border-t border-line pt-4">
        <h4 className="flex items-center gap-2 text-[0.8125rem] font-semibold">
          <UserPlus size={15} className="text-accent" />
          {w("Запросити телефон", "Invite a phone")}
        </h4>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="segmented flex rounded-lg p-0.5 text-[0.75rem]">
            {(["family", "child", "guest", "admin"] as Role[]).map((r) => (
              <button key={r} onClick={() => setRole(r)} className={`h-7 rounded-md px-3 ${role === r ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}>
                {words[r]}
              </button>
            ))}
          </div>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={w("Ім'я, напр. «Мама»", "A name, e.g. “Mum”")} className="min-w-[10rem] flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-[0.8125rem]" />
          <Button
            variant="primary"
            onClick={() =>
              invoke<{ pages: string[]; link: string }>("companion_invite", { role, name })
                .then((r) => QRCode.toString(r.pages[0] ?? r.link, { type: "svg", margin: 1, color: { dark: "#0f1216", light: "#ffffff" } }))
                .then((svg) => {
                  setQr(svg);
                  setName("");
                })
                .catch(fail)
            }
          >
            {w("Створити QR", "Make a QR")}
          </Button>
        </div>
        {qr && (
          <div className="mt-4 flex flex-wrap items-center gap-5">
            <div className="h-44 w-44 rounded-xl bg-white p-2 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: qr }} data-testid="invite-qr" />
            <p className="max-w-[36ch] text-[0.75rem] leading-relaxed text-muted">{w(`Роль: ${words[role]}. Наведи камеру нового телефона — він завантажить DelphEye з цього ПК; у застосунку «Сканувати QR» і той самий код. Одноразово, 24 години.`, `Role: ${words[role]}. Point the new phone's camera — it downloads DelphEye from this PC; in the app, “Scan the QR” and the same code. Once, for 24 hours.`)}</p>
          </div>
        )}
      </div>
      {said && <p className={`mt-3 text-[0.75rem] ${said.bad ? "text-risk" : "text-safe"}`}>{said.text}</p>}
    </section>
  );
}
