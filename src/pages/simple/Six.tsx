import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, CheckCircle2, Clock, Cpu, Gamepad2, HardDrive, Loader2, MessageCircle, Package, Rocket, ShieldCheck, Smartphone, Sparkles, Thermometer, Trash2, Wifi } from "lucide-react";
import { go } from "../../lib/app";
import { useMetrics } from "../../lib/metrics";
import { runQuick, useMonitor } from "../../lib/monitor";
import { loadDrives, useDisk } from "../../lib/disk";
import { cleanSafe, safeBytes, scan as scanClutter, useCleanup } from "../../lib/cleanup";
import { disableRecommended, load as loadStartup, recommended, setState as setStartup, useStartup } from "../../lib/startup";
import { checkUpdates, installUpdates, useUpdates } from "../../lib/updates";
import { scan as scanSecurity, shieldScore, useSecurity } from "../../lib/security";
import { loadSpace, useSpace } from "../../lib/space";
import { loadGames, useGames } from "../../lib/games";
import { useWatcher, type Alert } from "../../lib/watcher";
import { openEye } from "../../lib/eye";
import { ask } from "../../lib/eyeBrain";
import { startPolling, useProcesses } from "../../lib/processes";
import { UsbHolders } from "../../components/UsbHolders";
import { plural, gb, primary, quiet, useWords, Verdict } from "./Simple";
import type { HomeView } from "../HomeNet";
import QRCode from "qrcode";
import { showAll } from "../../lib/mode";
import type { ApkOffer } from "../../lib/ipc";

/**
 * Simple mode's six sections (1.2): not "one item of each page" but the answer to what a person asks —
 * is everything OK, why is it slow, where did the space go, am I protected, what about my programs, and the
 * home. Each: a verdict, cards that explain what they show, actions in place, and ready questions for the Eye.
 */

type Tone = "ok" | "warn" | "bad" | "busy";
const DOT: Record<Tone, string> = { ok: "bg-safe", warn: "bg-warn", bad: "bg-risk", busy: "bg-muted animate-pulse" };

function Card({ icon, title, hint, children, action, wide }: { icon: ReactNode; title: string; hint?: string; children: ReactNode; action?: ReactNode; wide?: boolean }) {
  return (
    <motion.section initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className={`flex flex-col gap-3 rounded-[20px] bg-surface/70 px-5 py-4 ${wide ? "lg:col-span-2" : ""}`}>
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">{icon}</span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[0.9375rem] font-semibold">{title}</h3>
          {hint && <p className="text-[0.75rem] leading-snug text-muted">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </motion.section>
  );
}

/** Ready questions for the Eye about this section: one tap asks. */
function Ask({ qs }: { qs: string[] }) {
  const w = useWords();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="simple-ask">
      <span className="flex items-center gap-1.5 text-[0.75rem] text-muted">
        <MessageCircle size={13} />
        {w("Запитати Око:", "Ask the Eye:")}
      </span>
      {qs.map((q) => (
        <button
          key={q}
          onClick={() => {
            openEye();
            void ask(q);
          }}
          className="rounded-full bg-accent/10 px-3 py-1.5 text-[0.75rem] text-accent transition hover:bg-accent/20"
        >
          {q}
        </button>
      ))}
    </div>
  );
}

function Bar({ used, warn = 0.9 }: { used: number; warn?: number }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-raised">
      <motion.div initial={{ width: 0 }} animate={{ width: `${Math.round(used * 100)}%` }} transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }} className={`h-full rounded-full ${used > warn ? "bg-warn" : "bg-accent"}`} />
    </div>
  );
}

function useAlertText() {
  const { t, i18n } = useTranslation();
  const uk = i18n.language.startsWith("uk");
  return (a: Alert) => {
    const raw = a.values as Record<string, string>;
    const v = raw.titleEn ? { ...raw, title: uk ? raw.titleUk : raw.titleEn, body: uk ? raw.bodyUk : raw.bodyEn } : raw;
    const name = v.name || v.vendor || t("watcher.unknownDevice");
    const key = a.kind === "device" && a.values.loginFailed ? "loginFailed" : a.kind;
    return t(`watcher.alert.${key}.title`, { ...v, name });
  };
}

const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// ───────────────────────── 1. Is everything OK ─────────────────────────

export function SimpleOk() {
  const w = useWords();
  const now = useMetrics((s) => s.current);
  const temp = useMonitor((s) => s.frame?.throttle?.temp ?? null);
  const drives = useDisk((s) => s.drives);
  const sec = useSecurity();
  const st = useStartup();
  const up = useUpdates();
  const cl = useCleanup();
  const alerts = useWatcher((s) => s.alerts);
  const title = useAlertText();
  const [paused, setPaused] = useState<number | null>(null);
  const [fixing, setFixing] = useState(false);
  const quick = useMonitor((s) => s.quick);
  useEffect(() => {
    loadDrives();
    if (!quick) void runQuick();
    if (!sec.report && sec.phase !== "scanning") void scanSecurity();
    if (!st.report && !st.loading) void loadStartup();
    if (up.phase === "idle" && !up.checkedAt) void checkUpdates();
    if (cl.phase === "idle" && !cl.report) void scanClutter();
    invoke<{ key: string }[]>("shield_pauses").then((l) => setPaused(l.length)).catch(() => setPaused(0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const day = Date.now() / 1000 - 86_400;
  const week = Date.now() / 1000 - 7 * 86_400;
  const crashes = alerts.filter((a) => a.kind === "crash" && a.at > week);
  // Windows' own record too (sudden shutdowns, blue screens, hardware errors, the card's driver resets), as
  // "Monitoring → Stability" counts them: the same answer on both pages.
  const systemEvents = (quick?.checks ?? [])
    .filter((c) => ["bluescreens", "shutdowns", "hardware-errors", "gpu-resets"].includes(c.id))
    .flatMap((c) => ((c.values as { events?: { at: string; kind: string; code?: string | null }[] } | null)?.events ?? []).map((e) => ({ ...e, check: c.id })))
    .filter((e) => Date.parse(e.at) / 1000 > week && !(e.kind === "whea" && e.code === "corrected"));
  const shutdowns = systemEvents.filter((e) => e.check === "shutdowns").length;
  const blue = systemEvents.filter((e) => e.check === "bluescreens").length;
  const crashTotal = crashes.length + systemEvents.length;
  const low = drives.find((d) => d.available / Math.max(1, d.total) < 0.1);
  const score = sec.report ? shieldScore(sec.report) : null;
  const slow = st.report ? recommended(st.report) : [];
  const updates = up.list.filter((p) => !p.ownUpdater);
  const junk = cl.report ? safeBytes(cl.report) : 0;

  const rows: { id: string; icon: ReactNode; tone: Tone; title: string; text: string; fix?: { label: string; run: () => void } }[] = [
    {
      id: "temp",
      icon: <Thermometer size={16} />,
      tone: temp == null ? "busy" : temp >= 90 ? "bad" : temp >= 80 ? "warn" : "ok",
      title: w("Температура", "Temperature"),
      text: temp == null ? w("Датчики ще відповідають…", "The sensors are answering…") : temp >= 90 ? w(`${Math.round(temp)}° — гаряче, процесор сам пригальмовує`, `${Math.round(temp)}° — hot, the processor slows itself`) : w(`${Math.round(temp)}° — у нормі`, `${Math.round(temp)}° — fine`),
      fix: temp != null && temp >= 80 ? { label: w("Що гріє?", "What heats it?"), run: () => go("monitoring") } : undefined,
    },
    {
      id: "space",
      icon: <HardDrive size={16} />,
      tone: !drives.length ? "busy" : low ? "warn" : "ok",
      title: w("Місце на дисках", "Disk space"),
      text: low ? w(`На ${low.mount.replace(/\\$/, "")} лишилось ${gb(low.available)} ГБ`, `${gb(low.available)} GB left on ${low.mount.replace(/\\$/, "")}`) : w("Місця вистачає на всіх дисках", "Enough space on every drive"),
      fix: low ? { label: w("Звільнити", "Free up"), run: () => go("disk") } : undefined,
    },
    {
      id: "protect",
      icon: <ShieldCheck size={16} />,
      tone: score === null ? "busy" : paused ? "warn" : score >= 80 ? "ok" : score >= 55 ? "warn" : "bad",
      title: w("Захист", "Protection"),
      text: score === null ? w("Перевіряю…", "Checking…") : paused ? w(`Частина захисту на паузі (${paused})`, `Part of the protection is paused (${paused})`) : w(`Оцінка ${score} зі 100`, `Score ${score} of 100`),
      fix: score !== null && (paused || score < 80) ? { label: w("Подивитися", "Look"), run: () => go("security") } : undefined,
    },
    {
      id: "updates",
      icon: <Package size={16} />,
      tone: up.phase === "loading" || !up.checkedAt ? "busy" : updates.length ? "warn" : "ok",
      title: w("Оновлення програм", "Program updates"),
      text: up.phase === "loading" ? w("Перевіряю…", "Checking…") : updates.length ? w(`Застарілих програм: ${updates.length}`, `Outdated programs: ${updates.length}`) : w("Усе оновлено", "All up to date"),
      fix: updates.length ? { label: w("Оновити все", "Update all"), run: () => void installUpdates(updates.map((p) => p.id)) } : undefined,
    },
    {
      id: "startup",
      icon: <Rocket size={16} />,
      tone: !st.report ? "busy" : slow.length ? "warn" : "ok",
      title: w("Старт Windows", "Windows start"),
      text: !st.report ? w("Дивлюся…", "Looking…") : slow.length ? w(`Старт гальму${slow.length === 1 ? "є" : "ють"}: ${slow.length} ${plural(slow.length, "зайва програма", "зайві програми", "зайвих програм")}`, `${slow.length} needless program${slow.length === 1 ? "" : "s"} slow the start`) : w("Нічого зайвого", "Nothing extra"),
      fix: slow.length ? { label: w("Прибрати", "Remove"), run: () => void disableRecommended(slow) } : undefined,
    },
    {
      id: "crashes",
      icon: <AlertTriangle size={16} />,
      tone: !quick && !crashes.length ? "busy" : crashTotal >= 3 || blue > 0 ? "bad" : crashTotal ? "warn" : "ok",
      title: w("Збої", "Crashes"),
      text: crashTotal
        ? w(
            `За тиждень: ${[shutdowns ? `раптових вимкнень ${shutdowns}` : "", blue ? `синіх екранів ${blue}` : "", systemEvents.length - shutdowns - blue > 0 ? `апаратних ${systemEvents.length - shutdowns - blue}` : "", crashes.length ? `вильотів програм ${crashes.length}` : ""].filter(Boolean).join(", ")}`,
            `This week: ${[shutdowns ? `sudden shutdowns ${shutdowns}` : "", blue ? `blue screens ${blue}` : "", systemEvents.length - shutdowns - blue > 0 ? `hardware ${systemEvents.length - shutdowns - blue}` : "", crashes.length ? `program crashes ${crashes.length}` : ""].filter(Boolean).join(", ")}`,
          )
        : w("За тиждень жодного", "None this week"),
      fix: crashTotal ? { label: w("Чому?", "Why?"), run: () => (openEye(), void ask(w("Чому були збої цього тижня?", "Why were there crashes this week?"))) } : undefined,
    },

  ];
  const bad = rows.filter((r) => r.tone === "warn" || r.tone === "bad");
  const busy = rows.some((r) => r.tone === "busy");
  const today = alerts.filter((a) => a.at > day).slice(0, 6);

  const fixAll = async () => {
    setFixing(true);
    try {
      if (junk > 0) await cleanSafe();
      if (slow.length) await disableRecommended(slow);
      if (updates.length) await installUpdates(updates.map((p) => p.id));
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className="grid gap-4">
      <Verdict
        tone={busy && !bad.length ? "busy" : bad.some((r) => r.tone === "bad") ? "bad" : bad.length ? "warn" : "ok"}
        title={busy && !bad.length ? w("Перевіряю комп'ютер…", "Checking the computer…") : bad.length ? w(`Є що зробити: ${bad.length}`, `Things to do: ${bad.length}`) : w("Усе гаразд", "All is well")}
        text={bad.length ? w("Нижче — що саме і кнопка, що це виправляє. Або все одразу.", "Below — what exactly, and the button that fixes it. Or all at once.") : busy ? w("Дивлюся на шість головних речей — кілька секунд.", "Looking at the six main things — a few seconds.") : w("Шість головних речей перевірено. DelphEye стежить далі сам.", "The six main things are checked. DelphEye keeps watching by itself.")}
      >
        {(junk > 50 * 1024 ** 2 || slow.length > 0 || updates.length > 0) && (
          <button className={primary} disabled={fixing} onClick={fixAll} data-testid="ok-fix-all">
            {fixing ? <Loader2 size={15} className="inline animate-spin" /> : <Sparkles size={15} className="mr-1.5 inline" />}
            {w("Виправити все", "Fix everything")}
          </button>
        )}
      </Verdict>

      <ul className="grid gap-2 md:grid-cols-2" data-testid="ok-checklist">
        {rows.map((r, i) => (
          <motion.li key={r.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }} className="flex items-center gap-3 rounded-[18px] bg-surface/70 px-4 py-3.5">
            <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-raised text-muted">
              {r.icon}
              <span className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-bg ${DOT[r.tone]}`} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[0.875rem] font-medium">{r.title}</div>
              <div className="truncate text-[0.75rem] text-muted">{r.text}</div>
            </div>
            {r.fix ? (
              <button className="shrink-0 rounded-lg bg-accent/10 px-3 py-1.5 text-[0.75rem] font-medium text-accent hover:bg-accent/20" onClick={r.fix.run}>
                {r.fix.label}
              </button>
            ) : r.tone === "ok" ? (
              <CheckCircle2 size={16} className="shrink-0 text-safe" />
            ) : null}
          </motion.li>
        ))}
      </ul>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<Clock size={16} />} title={w("Що змінилось за добу", "What changed in a day")} action={<button className={quiet} onClick={() => go("timeline")}>{w("Уся історія", "All history")}</button>}>
          {today.length ? (
            <ul className="grid gap-1.5">
              {today.map((a) => (
                <li key={a.id} className="flex items-center gap-2 text-[0.8125rem]">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${a.level === "risk" ? "bg-risk" : a.level === "warn" ? "bg-warn" : "bg-accent"}`} />
                  <span className="min-w-0 flex-1 truncate">{title(a)}</span>
                  <span className="num text-[0.6875rem] text-muted">{clock(a.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{w("Спокійна доба: нічого вартого уваги.", "A calm day: nothing worth attention.")}</p>
          )}
        </Card>
        <Card icon={<Cpu size={16} />} title={w("Зараз", "Right now")} hint={w("Наживо, раз на секунду", "Live, every second")}>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              [w("Процесор", "CPU"), `${Math.round(now?.cpuUsage ?? 0)}%`],
              [w("Пам'ять", "Memory"), now ? `${Math.round((now.memUsed / Math.max(1, now.memTotal)) * 100)}%` : "—"],
              [w("Темп.", "Temp."), temp ? `${Math.round(temp)}°` : "—"],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-raised/60 py-3">
                <div className="num font-display text-[1.5rem] font-semibold">{v}</div>
                <div className="text-[0.6875rem] text-muted">{k}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>
      <Ask qs={[w("Що було вночі?", "What happened at night?"), w("Чому комп'ютер гальмує?", "Why is the computer slow?"), w("Чи все безпечно?", "Is everything safe?")]} />
    </div>
  );
}

// ───────────────────────── 2. Speed ─────────────────────────

const IMPACT: Record<string, number> = { high: 3, medium: 2, low: 1, none: 0 };

export function SimpleSpeed() {
  const w = useWords();
  const now = useMetrics((s) => s.current);
  const temp = useMonitor((s) => s.frame?.throttle?.temp ?? null);
  const throttle = useMonitor((s) => s.frame?.throttle?.state ?? "unknown");
  const listing = useProcesses((s) => s.listing);
  const st = useStartup();
  const sessions = useGames((s) => s.sessions);
  const [busy, setBusy] = useState(false);
  useEffect(() => startPolling(), []);
  useEffect(() => {
    if (!st.report && !st.loading) void loadStartup();
    loadGames();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const cpu = Math.round(now?.cpuUsage ?? 0);
  const mem = now ? Math.round((now.memUsed / Math.max(1, now.memTotal)) * 100) : 0;
  const rows = (listing?.rows ?? []).filter((p) => p.pid !== listing?.ownPid);
  const heavy = [...rows].sort((a, b) => b.cpu - a.cpu || b.memory - a.memory).slice(0, 3);
  const starting = (st.report?.entries ?? []).filter((e) => !e.windows && e.kind !== "service" && e.enabled).sort((a, b) => (IMPACT[b.impact] ?? 0) - (IMPACT[a.impact] ?? 0)).slice(0, 6);
  const slow = st.report ? recommended(st.report) : [];
  const last = sessions?.[0];
  const hot = (temp ?? 0) >= 90 || throttle === "thermal";
  const why = hot
    ? w("Процесор перегрівся й сам себе пригальмовує.", "The processor is hot and slows itself down.")
    : cpu >= 85
      ? w(`Процесор зайнятий на ${cpu}% — найбільше ${heavy[0]?.name.replace(/\.exe$/i, "") ?? "…"}.`, `The processor is ${cpu}% busy — mostly ${heavy[0]?.name.replace(/\.exe$/i, "") ?? "…"}.`)
      : mem >= 90
        ? w(`Пам'ять заповнена на ${mem}% — Windows перекладає на диск, звідси гальма.`, `Memory is ${mem}% full — Windows moves things to disk, hence the slowness.`)
        : w("Зараз нічого не гальмує: процесор, пам'ять і температура в нормі.", "Nothing slows it now: processor, memory and temperature are fine.");
  return (
    <div className="grid gap-4">
      <Verdict tone={hot || cpu >= 85 || mem >= 90 ? "warn" : "ok"} title={hot || cpu >= 85 || mem >= 90 ? w("Комп'ютер гальмує", "The computer is slow") : w("Працює швидко", "Running fast")} text={why}>
        <button
          className={primary}
          disabled={busy || !slow.length}
          onClick={async () => {
            setBusy(true);
            try {
              await disableRecommended(slow);
            } finally {
              setBusy(false);
            }
          }}
          data-testid="speed-boost"
        >
          {busy ? <Loader2 size={15} className="inline animate-spin" /> : <Rocket size={15} className="mr-1.5 inline" />}
          {slow.length ? w(`Прискорити старт (−${slow.length})`, `Speed up the start (−${slow.length})`) : w("Старт уже швидкий", "The start is already fast")}
        </button>
      </Verdict>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<Cpu size={16} />} title={w("Що навантажує зараз", "What loads it now")} hint={w("Три найважчі програми цієї миті", "The three heaviest programs this moment")} action={<button className={quiet} onClick={() => go("processes")}>{w("Усі", "All")}</button>}>
          <ul className="grid gap-2">
            {heavy.map((p) => (
              <li key={`${p.pid}`} className="grid gap-1">
                <div className="flex justify-between text-[0.8125rem]">
                  <span className="truncate">{p.window || p.description || p.name.replace(/\.exe$/i, "")}</span>
                  <span className="num text-muted">
                    {Math.round(p.cpu)}% · {Math.round(p.memory / 1024 ** 2)} {w("МБ", "MB")}
                  </span>
                </div>
                <Bar used={Math.min(1, p.cpu / 100)} warn={0.6} />
              </li>
            ))}
          </ul>
        </Card>
        <Card icon={<Rocket size={16} />} title={w("Що стартує з Windows", "What starts with Windows")} hint={w("Вимкни зайве — Windows вмикатиметься швидше. Повернути можна будь-коли.", "Switch off the extra — Windows starts faster. You can bring any back.")}>
          <ul className="grid gap-1.5">
            {starting.map((e) => (
              <li key={e.id} className="flex items-center gap-3 text-[0.8125rem]">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${e.impact === "high" ? "bg-risk" : e.impact === "medium" ? "bg-warn" : "bg-safe"}`} />
                <span className="min-w-0 flex-1 truncate">{e.name}</span>
                <span className="text-[0.6875rem] text-muted">{e.bootDelayMs ? `+${gb((e.bootDelayMs / 1000) * 1024 ** 3)} ${w("с", "s")}` : e.impact === "high" ? w("сильно", "a lot") : e.impact === "medium" ? w("помітно", "noticeably") : w("трохи", "a little")}</span>
                <button className="rounded-md px-2 py-1 text-[0.6875rem] text-muted hover:bg-raised hover:text-fg" onClick={() => void setStartup(e.id, "off")}>
                  {w("Вимкнути", "Turn off")}
                </button>
              </li>
            ))}
            {!starting.length && <li className="text-[0.8125rem] text-muted">{st.report ? w("Сторонніх програм у старті немає.", "No third-party programs at start.") : w("Дивлюся…", "Looking…")}</li>}
          </ul>
        </Card>
        <Card icon={<Thermometer size={16} />} title={w("Температура", "Temperature")} hint={w("Вище 90° процесор сам себе гальмує", "Above 90° the processor slows itself")}>
          <div className="flex items-end gap-3">
            <span className={`num font-display text-[2.5rem] font-semibold ${hot ? "text-risk" : (temp ?? 0) >= 80 ? "text-warn" : ""}`}>{temp ? `${Math.round(temp)}°` : "—"}</span>
            <span className="pb-2 text-[0.8125rem] text-muted">{hot ? w("гаряче — перевір кулер і пил", "hot — check the cooler and dust") : (temp ?? 0) >= 80 ? w("тепло, але ще нормально", "warm, still fine") : (temp ?? 0) >= 60 ? w("нормально", "normal") : w("прохолодно", "cool")}</span>
          </div>
          <Bar used={Math.min(1, (temp ?? 0) / 100)} warn={0.85} />
        </Card>
        <Card icon={<Gamepad2 size={16} />} title={w("Остання гра", "The last game")} action={<button className={quiet} onClick={() => go("monitoring")}>{w("Усі сесії", "All sessions")}</button>}>
          {last ? (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="col-span-3 text-left text-[0.875rem] font-medium">
                {last.name} <span className="text-[0.75rem] text-muted">· {last.minutes} {w("хв", "min")}</span>
              </div>
              {[
                [w("FPS серед.", "avg FPS"), last.fpsAvg != null ? Math.round(last.fpsAvg) : "—"],
                [w("у найгірші миті", "at its worst"), last.fpsLow != null ? Math.round(last.fpsLow) : "—"],
                [w("найгарячіше", "hottest"), `${last.gpuTempMax ?? last.cpuTempMax ?? "—"}°`],
              ].map(([k, v]) => (
                <div key={String(k)} className="rounded-xl bg-raised/60 py-2.5">
                  <div className="num font-display text-[1.25rem] font-semibold">{v}</div>
                  <div className="text-[0.6875rem] text-muted">{k}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[0.8125rem] text-muted">{w("Ще не було записаних ігор.", "No games recorded yet.")}</p>
          )}
        </Card>
      </div>
      <Ask qs={[w("Чому гальмує?", "Why is it slow?"), w("Чому просідає FPS?", "Why does FPS drop?"), w("Що сповільнює старт?", "What slows the start?")]} />
    </div>
  );
}

// ───────────────────────── 3. Space ─────────────────────────

export function SimpleSpace() {
  const w = useWords();
  const drives = useDisk((s) => s.drives);
  const cl = useCleanup();
  const space = useSpace();
  useEffect(() => {
    loadDrives();
    if (cl.phase === "idle" && !cl.report) void scanClutter();
    if (!space.advice && !space.loading) void loadSpace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const junk = cl.report ? safeBytes(cl.report) : 0;
  const low = drives.find((d) => d.available / Math.max(1, d.total) < 0.1);
  const a = space.advice;
  return (
    <div className="grid gap-4">
      <Verdict
        tone={low ? "warn" : "ok"}
        title={low ? w(`На ${low.mount.replace(/\\$/, "")} мало місця`, `${low.mount.replace(/\\$/, "")} is low on space`) : w("Місця вистачає", "There is enough space")}
        text={junk > 50 * 1024 ** 2 ? w(`Безпечно звільнити можна ${gb(junk)} ГБ — тимчасові файли й кеші, нічого твого.`, `${gb(junk)} GB can go safely — temporary files and caches, nothing of yours.`) : w("Сміття майже немає. Нижче — що займає найбільше.", "There is hardly any clutter. Below — what takes the most.")}
      >
        <button className={primary} disabled={junk < 50 * 1024 ** 2 || cl.phase === "cleaning"} onClick={() => void cleanSafe()} data-testid="space-clean">
          {cl.phase === "cleaning" ? <Loader2 size={15} className="inline animate-spin" /> : <Trash2 size={15} className="mr-1.5 inline" />}
          {w(`Звільнити ${gb(junk)} ГБ`, `Free ${gb(junk)} GB`)}
        </button>
      </Verdict>
      <div className="grid gap-3 md:grid-cols-2">
        {drives.map((d) => {
          const used = 1 - d.available / Math.max(1, d.total);
          return (
            <div key={d.mount} className="grid gap-2 rounded-[18px] bg-surface/70 px-5 py-4">
              <div className="flex items-center justify-between text-[0.875rem]">
                <span className="font-medium">
                  {d.mount.replace(/\\$/, "")} {d.name && <span className="text-muted">· {d.name}</span>}
                </span>
                <span className="num text-[0.75rem] text-muted">
                  {w("вільно", "free")} {gb(d.available)} {w("з", "of")} {gb(d.total)} {w("ГБ", "GB")}
                </span>
              </div>
              <Bar used={used} />
            </div>
          );
        })}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<Gamepad2 size={16} />} title={w("Ігри, у які давно не грали", "Games not played for long")} hint={a ? w(`Усього ігор: ${a.gamesCount}, ${gb(a.gamesBytes)} ГБ`, `Games in all: ${a.gamesCount}, ${gb(a.gamesBytes)} GB`) : undefined}>
          {!a ? (
            <p className="text-[0.8125rem] text-muted">{w("Рахую…", "Counting…")}</p>
          ) : a.idleGames.length ? (
            <ul className="grid gap-1.5">
              {a.idleGames.slice(0, 5).map((g) => (
                <li key={g.path} className="flex justify-between text-[0.8125rem]">
                  <span className="truncate">{g.name}</span>
                  <span className="num text-muted">{gb(g.bytes)} {w("ГБ", "GB")}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{w("Усі встановлені ігри — в ужитку.", "Every installed game is in use.")}</p>
          )}
        </Card>
        <Card icon={<HardDrive size={16} />} title={w("Старі завантаження", "Old downloads")} hint={a ? w(`У «Завантаженнях» давно лежить ${gb(a.oldDownloadsBytes)} ГБ`, `${gb(a.oldDownloadsBytes)} GB has lain in Downloads for long`) : undefined} action={<button className={quiet} onClick={() => go("disk")}>{w("Що займає місце", "What takes space")}</button>}>
          {!a ? (
            <p className="text-[0.8125rem] text-muted">{w("Рахую…", "Counting…")}</p>
          ) : (
            <ul className="grid gap-1.5">
              {a.oldDownloads.slice(0, 5).map((f) => (
                <li key={f.path} className="flex justify-between text-[0.8125rem]">
                  <span className="truncate">{f.path.split(/[\\/]/).pop()}</span>
                  <span className="num text-muted">{gb(f.bytes)} {w("ГБ", "GB")}</span>
                </li>
              ))}
              {!a.oldDownloads.length && <li className="text-[0.8125rem] text-muted">{w("Старих файлів немає.", "No old files.")}</li>}
            </ul>
          )}
        </Card>
      </div>
      <UsbHolders />
      <Ask qs={[w("Що видалити, щоб звільнити місце?", "What can I remove to free space?"), w("Чому диск заповнюється?", "Why does the disk fill up?")]} />
    </div>
  );
}

// ───────────────────────── 4. Protection ─────────────────────────

const SHIELDS: [string, string, string][] = [
  ["guard_auto", "Автоматичний захист", "Automatic protection"],
  ["shield_ransom", "Щит від шифрувальників", "Ransomware shield"],
  ["shield_usb", "Нагляд за флешками", "USB watch"],
  ["shield_net", "Нагляд за мережею", "Network watch"],
  ["shield_persist", "Нагляд за автозапуском", "Persistence watch"],
  ["shield_lolbin", "Нагляд за скриптами", "Script watch"],
];

export function SimpleProtect() {
  const w = useWords();
  const sec = useSecurity();
  const alerts = useWatcher((s) => s.alerts);
  const title = useAlertText();
  const [pauses, setPauses] = useState<Record<string, number>>({});
  const reload = () => invoke<{ key: string; until: number }[]>("shield_pauses").then((l) => setPauses(Object.fromEntries((l ?? []).map((x) => [x.key, x.until])))).catch(() => {});
  useEffect(() => {
    if (!sec.report && sec.phase !== "scanning") void scanSecurity();
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const score = sec.report ? shieldScore(sec.report) : null;
  const risky = (sec.report?.findings ?? []).filter((f) => f.severity === "high" || f.severity === "medium");
  const threats = alerts.filter((a) => ["threat", "guard"].includes(a.kind) || (a.kind === "device" && a.values.loginFailed)).slice(0, 5);
  const newDevices = alerts.filter((a) => a.kind === "device" && !a.values.loginFailed && a.at > Date.now() / 1000 - 7 * 86_400).slice(0, 4);
  const pausedN = Object.keys(pauses).length;
  const tone: Tone = score === null ? "busy" : pausedN || risky.some((f) => f.severity === "high") ? "warn" : score >= 80 ? "ok" : "warn";
  return (
    <div className="grid gap-4">
      <Verdict
        tone={tone}
        title={score === null ? w("Перевіряю захист…", "Checking protection…") : tone === "ok" ? w("Ти під захистом", "You are protected") : w("Захист можна посилити", "Protection can be stronger")}
        text={pausedN ? w(`На паузі: ${pausedN}. Пауза закінчиться сама; можна відновити й зараз.`, `Paused: ${pausedN}. The pause ends by itself; you can resume now.`) : w("Шість щитів стежать наживо й зупиняють небезпечне ще до того, як воно зашкодить.", "Six shields watch live and stop what is dangerous before it does harm.")}
      >
        <div className="flex items-center gap-4">
          {score !== null && (
            <div className="text-center">
              <div className="num font-display text-[2.25rem] font-semibold">{score}</div>
              <div className="text-[0.6875rem] text-muted">/ 100</div>
            </div>
          )}
          <button className={primary} disabled={sec.phase === "scanning"} onClick={() => void scanSecurity()}>
            {sec.phase === "scanning" ? <Loader2 size={15} className="inline animate-spin" /> : <ShieldCheck size={15} className="mr-1.5 inline" />}
            {w("Перевірити", "Check")}
          </button>
        </div>
      </Verdict>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<ShieldCheck size={16} />} title={w("Щити", "Shields")} hint={w("Пауза — на годину, далі вмикається сам", "A pause is for an hour, then it comes back by itself")}>
          <ul className="grid gap-1.5">
            {SHIELDS.map(([k, uk, en]) => {
              const p = pauses[k] !== undefined;
              return (
                <li key={k} className="flex items-center gap-3 text-[0.8125rem]">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${p ? "bg-warn" : "bg-safe"}`} />
                  <span className="min-w-0 flex-1 truncate">{w(uk, en)}</span>
                  <button className="rounded-md px-2 py-1 text-[0.6875rem] text-muted hover:bg-raised hover:text-fg" onClick={() => invoke("shield_pause", { key: k, minutes: p ? 0 : 60 }).then(reload)}>
                    {p ? w("Відновити", "Resume") : w("Пауза 1 год", "Pause 1 h")}
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
        <Card icon={<AlertTriangle size={16} />} title={w("Що помітив захист останнім часом", "What the protection noticed lately")} action={<button className={quiet} onClick={() => go("watcher")}>{w("Усі події", "All events")}</button>}>
          {threats.length ? (
            <ul className="grid gap-1.5">
              {threats.map((a) => (
                <li key={a.id} className="flex items-center gap-2 text-[0.8125rem]">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-risk" />
                  <span className="min-w-0 flex-1 truncate">{title(a)}</span>
                  <span className="num text-[0.6875rem] text-muted">{new Date(a.at * 1000).toLocaleDateString([], { day: "numeric", month: "short" })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{w("Загроз не було.", "No threats.")}</p>
          )}
        </Card>
        <Card icon={<AlertTriangle size={16} />} title={w("Що варто виправити", "Worth fixing")} hint={w("З останньої перевірки", "From the last check")} action={<button className={quiet} onClick={() => go("security")}>{w("Детально", "Details")}</button>}>
          {risky.length ? (
            <ul className="grid gap-1.5">
              {risky.slice(0, 5).map((f) => (
                <li key={f.id} className="flex items-center gap-2 text-[0.8125rem]">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${f.severity === "high" ? "bg-risk" : "bg-warn"}`} />
                  <span className="min-w-0 flex-1 truncate">{f.title}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{score === null ? w("Перевіряю…", "Checking…") : w("Нічого важливого.", "Nothing important.")}</p>
          )}
        </Card>
        <Card icon={<Wifi size={16} />} title={w("Нові пристрої в мережі", "New devices on the network")} hint={w("За тиждень", "This week")} action={<button className={quiet} onClick={() => go("home")}>{w("Мережа", "Network")}</button>}>
          {newDevices.length ? (
            <ul className="grid gap-1.5">
              {newDevices.map((a) => (
                <li key={a.id} className="truncate text-[0.8125rem]">
                  {title(a)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{w("Нових не було.", "None new.")}</p>
          )}
        </Card>
      </div>
      <Ask qs={[w("Чи все безпечно?", "Is everything safe?"), w("Хто підключався до мережі?", "Who joined the network?"), w("Що змінилось у системі?", "What changed in the system?")]} />
    </div>
  );
}

// ───────────────────────── 5. Programs ─────────────────────────

interface Program {
  key: string;
  name: string;
  publisher: string | null;
  bytes: number | null;
  installed: number | null;
  lastUsed: number | null;
  crashes: number;
}

export function SimplePrograms() {
  const w = useWords();
  const up = useUpdates();
  const [list, setList] = useState<Program[] | null>(null);
  useEffect(() => {
    if (up.phase === "idle" && !up.checkedAt) void checkUpdates();
    invoke<Program[]>("pcmap_programs", { fresh: false })
      .then(setList)
      .catch(() => setList([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const updates = up.list.filter((p) => !p.ownUpdater);
  const month = Date.now() / 1000 - 30 * 86_400;
  const fresh = (list ?? []).filter((p) => (p.installed ?? 0) > month).sort((a, b) => (b.installed ?? 0) - (a.installed ?? 0)).slice(0, 6);
  const crashing = (list ?? []).filter((p) => p.crashes > 0).sort((a, b) => b.crashes - a.crashes).slice(0, 5);
  const idle = (list ?? []).filter((p) => p.lastUsed && p.lastUsed < Date.now() / 1000 - 120 * 86_400 && (p.bytes ?? 0) > 200 * 1024 ** 2).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)).slice(0, 5);
  return (
    <div className="grid gap-4">
      <Verdict
        tone={updates.length || crashing.length ? "warn" : list ? "ok" : "busy"}
        title={updates.length ? w(`Оновити: ${updates.length}`, `To update: ${updates.length}`) : crashing.length ? w("Є програми, що вилітають", "Some programs crash") : w("Програми в порядку", "Programs are in order")}
        text={w(`Усього програм: ${list?.length ?? "…"}. Нижче — нові, ті, що вилітають, і ті, якими давно не користувались.`, `Programs in all: ${list?.length ?? "…"}. Below — new ones, crashing ones and ones unused for long.`)}
      >
        <button className={primary} disabled={!updates.length || up.phase === "installing"} onClick={() => void installUpdates(updates.map((p) => p.id))} data-testid="programs-update">
          {up.phase === "installing" ? <Loader2 size={15} className="inline animate-spin" /> : <Package size={15} className="mr-1.5 inline" />}
          {updates.length ? w("Оновити все", "Update all") : w("Усе оновлено", "All up to date")}
        </button>
      </Verdict>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<Package size={16} />} title={w("Застарілі", "Outdated")} action={<button className={quiet} onClick={() => go("updates")}>{w("Детально", "Details")}</button>}>
          {updates.length ? (
            <ul className="grid gap-1.5">
              {updates.slice(0, 6).map((p) => (
                <li key={p.id} className="flex justify-between text-[0.8125rem]">
                  <span className="truncate">{p.name}</span>
                  <span className="num text-muted">
                    {p.version} → {p.available}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{up.phase === "loading" ? w("Перевіряю…", "Checking…") : w("Нічого оновлювати.", "Nothing to update.")}</p>
          )}
        </Card>
        <Card icon={<AlertTriangle size={16} />} title={w("Вилітають", "Crash")} hint={w("Око назве причину", "The Eye names the cause")}>
          {crashing.length ? (
            <ul className="grid gap-1.5">
              {crashing.map((p) => (
                <li key={p.key} className="flex items-center gap-2 text-[0.8125rem]">
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="text-[0.6875rem] text-muted">{w(`${p.crashes} ${plural(p.crashes, "раз", "рази", "разів")}`, `${p.crashes} time${p.crashes === 1 ? "" : "s"}`)}</span>
                  <button className="rounded-md px-2 py-1 text-[0.6875rem] text-accent hover:bg-accent/10" onClick={() => (openEye(), void ask(w(`Чому вилітає ${p.name}?`, `Why does ${p.name} crash?`)))}>
                    {w("Чому?", "Why?")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{list ? w("Жодна не вилітала.", "None crashed.") : w("Дивлюся…", "Looking…")}</p>
          )}
        </Card>
        <Card icon={<Sparkles size={16} />} title={w("Нові за місяць", "New this month")}>
          {fresh.length ? (
            <ul className="grid gap-1.5">
              {fresh.map((p) => (
                <li key={p.key} className="flex justify-between text-[0.8125rem]">
                  <span className="truncate">{p.name}</span>
                  <span className="num text-[0.6875rem] text-muted">{p.installed ? new Date(p.installed * 1000).toLocaleDateString([], { day: "numeric", month: "short" }) : ""}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{list ? w("Нічого нового не ставили.", "Nothing new installed.") : w("Дивлюся…", "Looking…")}</p>
          )}
        </Card>
        <Card icon={<Trash2 size={16} />} title={w("Давно не відкривали", "Not opened for long")} hint={w("Понад 4 місяці, великі", "Over 4 months, large ones")} action={<button className={quiet} onClick={() => go("programs")}>{w("Усі програми", "All programs")}</button>}>
          {idle.length ? (
            <ul className="grid gap-1.5">
              {idle.map((p) => (
                <li key={p.key} className="flex justify-between text-[0.8125rem]">
                  <span className="truncate">{p.name}</span>
                  <span className="num text-muted">{gb(p.bytes ?? 0)} {w("ГБ", "GB")}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{list ? w("Таких немає.", "None.") : w("Дивлюся…", "Looking…")}</p>
          )}
        </Card>
      </div>
      <Ask qs={[w("Що можна видалити?", "What can I remove?"), w("Що встановилось нещодавно?", "What was installed lately?")]} />
    </div>
  );
}

// ───────────────────────── 6. The home and the phone ─────────────────────────

interface Person {
  device: string;
  role: string;
  seen: number;
  battery?: number | null;
  app?: string | null;
}

export function SimpleHome() {
  const w = useWords();
  const [view, setView] = useState<HomeView | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null);
  useEffect(() => {
    invoke<HomeView>("home_view").then(setView).catch(() => {});
    invoke<Person[]>("companion_people").then(setPeople).catch(() => setPeople([]));
  }, []);
  const devices = view?.devices ?? [];
  const online = devices.filter((d) => d.online);
  const strangers = devices.filter((d) => (d as { trust?: string }).trust === "stranger" && d.online);
  const unsorted = devices.filter((d) => !(d as { trust?: string }).trust && !d.thisPc);
  const role = (r: string) => ({ admin: w("адмін", "admin"), family: w("сім'я", "family"), child: w("дитина", "child"), guest: w("гість", "guest") })[r] ?? r;
  return (
    <div className="grid gap-4">
      <Verdict
        tone={strangers.length ? "bad" : unsorted.length ? "warn" : view ? "ok" : "busy"}
        title={strangers.length ? w(`Чужі в мережі: ${strangers.length}`, `Strangers on the network: ${strangers.length}`) : w(`Удома ${online.length} ${plural(online.length, "пристрій", "пристрої", "пристроїв")}`, `${online.length} device${online.length === 1 ? "" : "s"} at home`)}
        text={unsorted.length ? w(`Не розібрано: ${unsorted.length}. Скажи, що твоє, — і DelphEye знатиме, за чим стежити.`, `Not sorted: ${unsorted.length}. Say what is yours — and DelphEye knows what to watch.`) : w("Усі пристрої відомі. Про нових DelphEye скаже сам.", "Every device is known. DelphEye tells about new ones itself.")}
      >
        <button className={primary} onClick={() => go("home")}>
          <Wifi size={15} className="mr-1.5 inline" />
          {w("Хто в мережі", "Who is on the network")}
        </button>
      </Verdict>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<Smartphone size={16} />} title={w("Телефони", "Phones")} hint={w("Під'єднані до цього ПК", "Connected to this PC")} action={<button className={quiet} onClick={() => go("phone")}>{w("Додати", "Add")}</button>}>
          {people?.length ? (
            <ul className="grid gap-1.5">
              {people.map((p) => {
                const fresh = p.seen && Date.now() / 1000 - p.seen < 120;
                return (
                  <li key={p.device} className="flex items-center gap-2 text-[0.8125rem]">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${fresh ? "bg-safe" : "bg-line"}`} />
                    <span className="min-w-0 flex-1 truncate">{p.device}</span>
                    <span className="text-[0.6875rem] text-muted">
                      {role(p.role)}
                      {p.battery != null ? ` · ${p.battery}%` : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted">{people ? w("Ще жодного. Під'єднай телефон — і бачитимеш дім із дивана.", "None yet. Connect a phone — and see the home from the sofa.") : w("Дивлюся…", "Looking…")}</p>
          )}
        </Card>
        <Card icon={<Wifi size={16} />} title={w("У мережі зараз", "On the network now")} action={<button className={quiet} onClick={() => go("home")}>{w("Усі", "All")}</button>}>
          <ul className="grid gap-1.5">
            {online.slice(0, 7).map((d) => (
              <li key={d.mac} className="flex items-center gap-2 text-[0.8125rem]">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-safe" />
                <span className="min-w-0 flex-1 truncate">{d.name || d.maker || d.ip}</span>
                <span className="num text-[0.6875rem] text-muted">{d.thisPc ? w("цей ПК", "this PC") : d.ip}</span>
              </li>
            ))}
            {!online.length && <li className="text-[0.8125rem] text-muted">{view ? w("Ще не дивився мережу.", "Not looked at the network yet.") : w("Дивлюся…", "Looking…")}</li>}
          </ul>
        </Card>
      </div>
      <Ask qs={[w("Хто зараз удома?", "Who is home now?"), w("Чи немає чужих у мережі?", "Any strangers on the network?")]} />
    </div>
  );
}

// ───────────── The app (1.2.2): the phone app for one more phone, without hunting for it ─────────────

const RELEASE_APK = "https://github.com/derr-hub/delpheye/releases/latest/download/DelphEye-Companion.apk";

/** "App": a QR and a link to the phone app, straight from this PC over the home network, or from the internet. */
export function SimpleApp() {
  const w = useWords();
  const [offer, setOffer] = useState<ApkOffer | null>(null);
  const [failed, setFailed] = useState(false);
  const [qr, setQr] = useState<{ home: string; web: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    invoke<ApkOffer>("companion_download")
      .then(setOffer)
      .catch(() => setFailed(true));
  }, []);
  const home = offer?.available ? offer.urls[0] : undefined;
  useEffect(() => {
    const svg = (text: string) => QRCode.toString(text, { type: "svg", margin: 1, color: { dark: "#0f1216", light: "#ffffff" } });
    Promise.all([home ? svg(home) : Promise.resolve(""), svg(RELEASE_APK)])
      .then(([h, web]) => setQr({ home: h, web }))
      .catch(() => setQr(null));
  }, [home]);
  const copy = (url: string) => void navigator.clipboard.writeText(url).then(() => (setCopied(url), setTimeout(() => setCopied(null), 1600)));
  const Code = ({ svg }: { svg?: string }) =>
    svg ? <div className="h-[11rem] w-[11rem] shrink-0 overflow-hidden rounded-xl bg-white p-1.5 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="flex h-[11rem] w-[11rem] shrink-0 items-center justify-center rounded-xl bg-raised"><Loader2 size={18} className="animate-spin text-muted" /></div>;
  const Link = ({ url }: { url: string }) => (
    <div className="flex items-center gap-2">
      <span className="num min-w-0 flex-1 select-text truncate rounded-lg bg-raised/70 px-2.5 py-1.5 text-[0.75rem]">{url}</span>
      <button className={quiet} onClick={() => copy(url)}>{copied === url ? w("Скопійовано", "Copied") : w("Копіювати", "Copy")}</button>
    </div>
  );
  return (
    <div className="grid gap-4">
      <Verdict
        tone="ok"
        title={w("Застосунок DelphEye на телефон", "The DelphEye app for your phone")}
        text={w("Наведи камеру телефона на QR-код — і завантаження почнеться. Підійде для нового телефона, для другого в родині чи щоб поставити застосунок заново.", "Point the phone's camera at the QR code and the download starts. For a new phone, a second one in the family, or to install the app again.")}
      >
        <button className={quiet} onClick={() => showAll("phone")}>{w("Під'єднати телефон", "Pair a phone")}</button>
      </Verdict>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={<Wifi size={16} />} title={w("З цього ПК, через домашню мережу", "From this PC, over the home network")} hint={offer?.available ? w(`Без інтернету, ${offer.mb.toLocaleString("uk-UA")} МБ. Телефон має бути в тій самій мережі.`, `No internet needed, ${offer.mb} MB. The phone must be on the same network.`) : undefined}>
          {failed || (offer && !offer.available) ? (
            <p className="text-[0.8125rem] text-muted">{failed ? w("Домашні двері DelphEye зараз закриті — спробуй посилання з інтернету праворуч.", "DelphEye's home door is closed now — try the internet link instead.") : w("У цій збірці немає файла застосунку — скористайся посиланням з інтернету.", "This build has no app file — use the internet link.")}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-4">
              <Code svg={qr?.home} />
              <div className="grid min-w-[12rem] flex-1 grid-cols-[minmax(0,1fr)] gap-2 text-[0.8125rem]">
                <p className="text-muted">{w("Або відкрий на телефоні:", "Or open on the phone:")}</p>
                {home && <Link url={home} />}
              </div>
            </div>
          )}
        </Card>
        <Card icon={<Smartphone size={16} />} title={w("З інтернету", "From the internet")} hint={w("Остання версія з GitHub — працює з будь-якої мережі.", "The latest version from GitHub — works from any network.")}>
          <div className="flex flex-wrap items-center gap-4">
            <Code svg={qr?.web} />
            <div className="grid min-w-[12rem] flex-1 grid-cols-[minmax(0,1fr)] gap-2 text-[0.8125rem]">
              <p className="text-muted">{w("Посилання:", "The link:")}</p>
              <Link url={RELEASE_APK} />
            </div>
          </div>
        </Card>
        <Card icon={<CheckCircle2 size={16} />} title={w("Як поставити", "How to install")} wide>
          <ol className="grid list-decimal gap-1.5 pl-5 text-[0.8125rem] leading-relaxed">
            <li>{w("Відкрий завантажений файл DelphEye-Companion.apk.", "Open the downloaded DelphEye-Companion.apk file.")}</li>
            <li>{w("Якщо Android питає — дозволь встановлення з цього джерела (браузера чи «Файлів»).", "If Android asks, allow installing from this source (the browser or Files).")}</li>
            <li>{w("Відкрий застосунок і під'єднай його до цього ПК: «Під'єднати телефон» вгорі покаже код.", "Open the app and pair it with this PC: “Pair a phone” above shows the code.")}</li>
          </ol>
        </Card>
      </div>
    </div>
  );
}
