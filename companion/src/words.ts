/** Small shared ways of saying things, in the app's language. */
import { L, locale, uk } from "./lang";

export const ago = (at: number) => {
  const m = Math.round((Date.now() / 1000 - at) / 60);
  return m < 1 ? L("щойно", "just now") : m < 60 ? L(`${m} хв тому`, `${m} min ago`) : m < 1440 ? L(`${Math.round(m / 60)} год тому`, `${Math.round(m / 60)} h ago`) : L(`${Math.round(m / 1440)} дн тому`, `${Math.round(m / 1440)} d ago`);
};

export const span = (secs: number) => {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d ? L(`${d} дн ${h} год`, `${d} d ${h} h`) : h ? L(`${h} год ${m} хв`, `${h} h ${m} min`) : L(`${m} хв`, `${m} min`);
};

export const clock = (unix: number) => {
  const d = new Date(unix * 1000);
  const time = d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? L(`сьогодні о ${time}`, `today at ${time}`) : `${d.toLocaleDateString(locale(), { day: "numeric", month: "long" })} ${L("о", "at")} ${time}`;
};

/** A size in the unit that fits it: "0 ГБ" said nothing about a 40 MB folder. */
export const gb = (b: number) =>
  b >= 1024 ** 3 * 0.95
    ? `${(b / 1024 ** 3).toLocaleString(locale(), { maximumFractionDigits: b < 10 * 1024 ** 3 ? 1 : 0 })} ${L("ГБ", "GB")}`
    : b >= 1024 ** 2
      ? `${Math.round(b / 1024 ** 2).toLocaleString(locale())} ${L("МБ", "MB")}`
      : `${Math.max(1, Math.round(b / 1024)).toLocaleString(locale())} ${L("КБ", "KB")}`;
export const rate = (b: number) => (b >= 1024 ** 2 ? `${(b / 1024 ** 2).toLocaleString(locale(), { maximumFractionDigits: 1 })} ${L("МБ/с", "MB/s")}` : `${Math.round(b / 1024)} ${L("КБ/с", "KB/s")}`);
export const mb = (b: number) => (b >= 1024 ** 3 ? gb(b) : `${Math.round(b / 1024 ** 2)} ${L("МБ", "MB")}`);
export const times = (n: number) => (!uk() ? `${n} ${n === 1 ? "time" : "times"}` : `${n} ${n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "рази" : n % 10 === 1 && n % 100 !== 11 ? "раз" : "разів"}`);
export const tone = (v: number | null | undefined, warn: number, bad: number) => (v === null || v === undefined ? "" : v >= bad ? "bad" : v >= warn ? "warn" : "ok");

/** The same alert many times over shows once, with how many times and when last. */
export function grouped<T extends { title: string; level: string }>(alerts: T[]) {
  const groups: { a: T; times: number }[] = [];
  for (const a of alerts) {
    const g = groups.find((x) => x.a.title === a.title && x.a.level === a.level);
    if (g) g.times++;
    else groups.push({ a, times: 1 });
  }
  return groups;
}

/** Each kind of device: its sign and its name. A getter, so the name is in the language chosen now. */
export const kinds = (): Record<string, [string, string]> => ({
  router: ["📶", L("роутер", "router")],
  pc: ["💻", L("комп'ютер", "computer")],
  phone: ["📱", L("телефон", "phone")],
  tv: ["📺", L("телевізор", "TV")],
  printer: ["🖨️", L("принтер", "printer")],
  camera: ["📷", L("камера", "camera")],
  nas: ["🗄️", L("сховище", "storage")],
  server: ["🖥️", L("сервер", "server")],
  iot: ["💡", L("розумний пристрій", "smart device")],
  console: ["🎮", L("приставка", "console")],
  speaker: ["🔊", L("колонка", "speaker")],
  delpheye: ["👁️", L("ПК з DelphEye", "PC with DelphEye")],
  agent: ["🖥️", L("сервер з агентом", "server with the agent")],
  unknown: ["❔", L("пристрій", "device")],
});
