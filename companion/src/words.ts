/** Small shared ways of saying things. */

export const ago = (at: number) => {
  const m = Math.round((Date.now() / 1000 - at) / 60);
  return m < 1 ? "щойно" : m < 60 ? `${m} хв тому` : m < 1440 ? `${Math.round(m / 60)} год тому` : `${Math.round(m / 1440)} дн тому`;
};

export const span = (secs: number) => {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d ? `${d} дн ${h} год` : h ? `${h} год ${m} хв` : `${m} хв`;
};

export const clock = (unix: number) => {
  const d = new Date(unix * 1000);
  const time = d.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? `сьогодні о ${time}` : `${d.toLocaleDateString("uk-UA", { day: "numeric", month: "long" })} о ${time}`;
};

export const gb = (b: number) => `${(b / 1024 ** 3).toLocaleString("uk-UA", { maximumFractionDigits: b < 10 * 1024 ** 3 ? 1 : 0 })} ГБ`;
export const rate = (b: number) => (b >= 1024 ** 2 ? `${(b / 1024 ** 2).toLocaleString("uk-UA", { maximumFractionDigits: 1 })} МБ/с` : `${Math.round(b / 1024)} КБ/с`);
export const mb = (b: number) => (b >= 1024 ** 3 ? gb(b) : `${Math.round(b / 1024 ** 2)} МБ`);
export const times = (n: number) => `${n} ${n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "рази" : n % 10 === 1 && n % 100 !== 11 ? "раз" : "разів"}`;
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

export const KIND: Record<string, [string, string]> = {
  router: ["📶", "роутер"],
  pc: ["💻", "комп'ютер"],
  phone: ["📱", "телефон"],
  tv: ["📺", "телевізор"],
  printer: ["🖨️", "принтер"],
  camera: ["📷", "камера"],
  nas: ["🗄️", "сховище"],
  server: ["🖥️", "сервер"],
  iot: ["💡", "розумний пристрій"],
  console: ["🎮", "приставка"],
  speaker: ["🔊", "колонка"],
  delpheye: ["👁️", "ПК з DelphEye"],
  agent: ["🖥️", "сервер з агентом"],
  unknown: ["❔", "пристрій"],
};
