import { tourOnce } from "./Tour";
import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import QRCode from "qrcode";
import { ArrowLeft, ArrowRight, Check, Crown, Eye, Layers, Router, Smartphone, Sparkle, Users } from "lucide-react";
import { Button, Modal } from "./ui";
import { go } from "../lib/app";
import { setMode, useMode } from "../lib/mode";

const KEY = "delpheye.onboarded";
const seen = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return true;
  }
};

export const useOnboarding = create<{ open: boolean }>(() => ({ open: !seen() }));
export const showOnboarding = () => useOnboarding.setState({ open: true });

type Step = "welcome" | "mode" | "centre" | "phone" | "router" | "family" | "done";
const STEPS: Step[] = ["welcome", "mode", "centre", "phone", "router", "family", "done"];

function useWords() {
  const { i18n } = useTranslation();
  const uk = i18n.language.startsWith("uk");
  return (u: string, e: string) => (uk ? u : e);
}

function Choice({ on, icon, title, text, onClick, testid }: { on: boolean; icon: ReactNode; title: string; text: string; onClick: () => void; testid: string }) {
  return (
    <button
      onClick={onClick}
      data-testid={testid}
      className={`flex flex-1 flex-col items-start gap-2 rounded-2xl border p-4 text-left transition-colors ${on ? "border-accent/60 bg-accent/10" : "border-line bg-bg/40 hover:border-line-strong"}`}
    >
      <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${on ? "brand-glow text-accent" : "bg-raised text-muted"}`}>{icon}</span>
      <span className="text-[0.875rem] font-semibold">{title}</span>
      <span className="text-[0.75rem] leading-relaxed text-muted">{text}</span>
    </button>
  );
}

/**
 * The first start (1.0): not a tour but a short setup that does things — how DelphEye should look (Simple or
 * Full), whether this PC is the home's centre, your phone as the home's admin (a QR), the router, and where
 * to invite the family. Every step can be skipped; all of it can be changed later.
 */
export function Onboarding() {
  const w = useWords();
  const open = useOnboarding((s) => s.open);
  const mode = useMode((s) => s.mode);
  const [i, setI] = useState(0);
  const [dir, setDir] = useState(1);
  const [centre, setCentre] = useState<"centre" | "none" | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const step = STEPS[i];

  const close = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* shown again next time */
    }
    useOnboarding.setState({ open: false });
    setI(0);
  };
  const move = (d: number) => {
    setDir(d);
    setI((x) => Math.max(0, Math.min(STEPS.length - 1, x + d)));
  };

  // Your phone as the home's admin: an invite whose QR downloads the app from this PC and pairs it.
  useEffect(() => {
    if (step !== "phone" || qr) return;
    invoke<{ pages: string[]; link: string }>("companion_invite", { role: "admin", name: "" })
      .then((r) => QRCode.toString(r.pages[0] ?? r.link, { type: "svg", margin: 1, color: { dark: "#0f1216", light: "#ffffff" } }))
      .then(setQr)
      .catch((e) => setQrError(String(e)));
  }, [step, qr]);

  const pickCentre = (c: "centre" | "none") => {
    setCentre(c);
    void invoke("home_set_role", { role: c }).catch(() => {});
  };

  const icon = (node: ReactNode) => <span className="brand-glow flex h-12 w-12 items-center justify-center rounded-2xl text-accent">{node}</span>;

  const body: Record<Step, ReactNode> = {
    welcome: (
      <>
        {icon(<Eye size={24} />)}
        <h2 className="mt-4 font-display text-[1.375rem] font-semibold">{w("Привіт, це DelphEye", "Hi, this is DelphEye")}</h2>
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{w("Він стежить за здоров'ям і безпекою цього ПК та всього дому: мережею, телефонами, іншими комп'ютерами. Налаштуємо все за хвилину — кожен крок можна пропустити й змінити потім.", "It looks after the health and safety of this PC and the whole home: the network, phones, other computers. Let us set it up in a minute — any step can be skipped and changed later.")}</p>
      </>
    ),
    mode: (
      <>
        <h2 className="font-display text-[1.25rem] font-semibold">{w("Як тобі зручніше?", "How do you like it?")}</h2>
        <p className="mt-1 text-[0.8125rem] text-muted">{w("Перемкнути можна будь-коли внизу лівої панелі.", "Switch any time at the foot of the side panel.")}</p>
        <div className="mt-4 flex gap-3">
          <Choice testid="setup-simple" on={mode === "simple"} onClick={() => setMode("simple")} icon={<Sparkle size={18} />} title={w("Простий", "Simple")} text={w("Головне на виду, кожна сторінка — висновок і одна дія. Для спокійної роботи.", "The essentials in view, each page a verdict and one action. For calm everyday use.")} />
          <Choice testid="setup-full" on={mode === "full"} onClick={() => setMode("full")} icon={<Layers size={18} />} title={w("Повний", "Full")} text={w("Усі розділи, цифри, процеси, машина часу, професійний Wi-Fi. Для тих, хто любить деталі.", "Every section, numbers, processes, the time machine, pro Wi-Fi. For those who like detail.")} />
        </div>
      </>
    ),
    centre: (
      <>
        <h2 className="font-display text-[1.25rem] font-semibold">{w("Цей ПК — центр дому?", "Is this PC the home's centre?")}</h2>
        <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{w("Центр стежить за мережею за весь дім і тримає налаштування. Краще той ПК, що найчастіше увімкнений.", "The centre watches the network for the whole home and keeps its settings. Best the PC that is on most of the time.")}</p>
        <div className="mt-4 flex gap-3">
          <Choice testid="setup-centre" on={centre === "centre"} onClick={() => pickCentre("centre")} icon={<Crown size={18} />} title={w("Так, цей", "Yes, this one")} text={w("Інші ПК і сервери під'єднаєш як учасників.", "Other PCs and servers join as members.")} />
          <Choice testid="setup-not-centre" on={centre === "none"} onClick={() => pickCentre("none")} icon={<Layers size={18} />} title={w("Вирішу пізніше", "Decide later")} text={w("Центр можна вибрати на телефоні, на «Карті дому».", "Choose it later on the phone's Home map.")} />
        </div>
      </>
    ),
    phone: (
      <>
        <h2 className="font-display text-[1.25rem] font-semibold">{w("Твій телефон — адміністратор", "Your phone as the admin")}</h2>
        <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{w("Наведи камеру телефона: він завантажить DelphEye з цього ПК. Після встановлення в застосунку натисни «Сканувати QR» і наведи на цей самий код. Зв'язок одразу захищений.", "Point your phone's camera: it downloads DelphEye from this PC. After installing, tap “Scan the QR” in the app and point it at this same code. The link is secure from the start.")}</p>
        <div className="mt-4 flex justify-center">
          {qr ? (
            <div className="h-48 w-48 rounded-2xl bg-white p-2.5 [&>svg]:h-full [&>svg]:w-full" data-testid="setup-qr" dangerouslySetInnerHTML={{ __html: qr }} />
          ) : (
            <div className="flex h-48 w-48 items-center justify-center rounded-2xl bg-raised p-4 text-center text-[0.75rem] text-muted">{qrError ? w("Не вийшло — під'єднаєш у розділі «Телефон».", "Could not — connect in the Phone section.") : "…"}</div>
          )}
        </div>
      </>
    ),
    router: (
      <>
        {icon(<Router size={22} />)}
        <h2 className="mt-4 font-display text-[1.25rem] font-semibold">{w("Роутер — для повної сили", "The router, for full power")}</h2>
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{w("З входом у роутер DelphEye бачить точні назви пристроїв, може відключити групу від Wi-Fi чи поставити нічну паузу. Вхід зберігається лише на цьому ПК.", "With the router login DelphEye sees exact device names, can take a group off Wi-Fi or set a night pause. The login is kept only on this PC.")}</p>
        <Button
          className="mt-4"
          onClick={() => {
            close();
            go("wifi");
          }}
        >
          {w("Увійти в роутер", "Sign in to the router")}
        </Button>
      </>
    ),
    family: (
      <>
        {icon(<Users size={22} />)}
        <h2 className="mt-4 font-display text-[1.25rem] font-semibold">{w("Сім'я", "Family")}</h2>
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{w("Кожному можна дати роль — сім'я, дитина, гість — ще до того, як він під'єднається: запрошення з QR у розділі «Телефон» на ПК або в застосунку адміністратора.", "Give everyone a role — family, child, guest — before they even connect: invites with a QR in the Phone section on the PC or in the admin's app.")}</p>
        <Button
          className="mt-4"
          onClick={() => {
            close();
            go("phone");
          }}
        >
          <Smartphone size={14} className="mr-1.5 inline" />
          {w("Запросити зараз", "Invite now")}
        </Button>
      </>
    ),
    done: (
      <>
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-safe/15 text-safe">
          <Check size={24} />
        </span>
        <h2 className="mt-4 font-display text-[1.375rem] font-semibold">{w("Готово", "All set")}</h2>
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{w("DelphEye уже стежить. Головне — на «Огляді», а Око відповість на будь-яке питання про ПК чи дім.", "DelphEye is already watching. The essentials are on the Overview, and the Eye answers any question about the PC or the home.")}</p>
      </>
    ),
  };

  return (
    <Modal open={open} onClose={close} width="max-w-[34rem]">
      <div data-testid="onboarding">
        <div className="mb-5 flex gap-1.5">
          {STEPS.map((s, k) => (
            <span key={s} className={`h-1 flex-1 rounded-full transition-colors duration-300 ${k <= i ? "bg-accent" : "bg-raised"}`} />
          ))}
        </div>
        <div className="relative min-h-[17rem] overflow-hidden">
          <AnimatePresence mode="wait" custom={dir} initial={false}>
            <motion.div key={step} custom={dir} initial={{ opacity: 0, x: dir * 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: dir * -24 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
              {body[step]}
            </motion.div>
          </AnimatePresence>
        </div>
        <div className="mt-6 flex items-center gap-2">
          {i > 0 ? (
            <Button variant="quiet" onClick={() => move(-1)}>
              <ArrowLeft size={14} className="mr-1 inline" />
              {w("Назад", "Back")}
            </Button>
          ) : (
            <Button variant="quiet" onClick={close} data-testid="onboarding-skip">
              {w("Пропустити", "Skip")}
            </Button>
          )}
          <span className="flex-1" />
          {i < STEPS.length - 1 ? (
            <Button variant="primary" onClick={() => move(1)} data-testid="onboarding-next">
              {step === "welcome" ? w("Почати", "Start") : w("Далі", "Next")}
              <ArrowRight size={14} className="ml-1 inline" />
            </Button>
          ) : (
            <Button variant="primary" onClick={() => (close(), tourOnce())} data-testid="onboarding-done">
              {w("До справи", "Let's go")}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
