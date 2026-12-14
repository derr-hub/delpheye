import i18n from "../../i18n";
import { UsbHolders } from "../../components/UsbHolders";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { CheckCircle2, Cpu, HardDrive, Loader2, MemoryStick, Package, Rocket, ShieldCheck, Sparkles, Thermometer, Trash2, X } from "lucide-react";
import { go } from "../../lib/app";
import { useMetrics } from "../../lib/metrics";
import { useMonitor } from "../../lib/monitor";
import { endProcess, startPolling, useProcesses } from "../../lib/processes";
import { loadDrives, useDisk } from "../../lib/disk";
import { clean, scan, selectedBytes, useCleanup } from "../../lib/cleanup";
import { disableRecommended, load as loadStartup, recommended, useStartup } from "../../lib/startup";
import { checkUpdates, installUpdates, useUpdates } from "../../lib/updates";
import { loadModules, useModules } from "../../lib/modules";
import { invoke } from "@tauri-apps/api/core";
import { scan as scanSecurity, shieldScore, useSecurity } from "../../lib/security";

/**
 * The simple faces of DelphEye's pages (1.0): each a verdict in plain words and one main action, on calm,
 * large surfaces. The full page is one click away ("Show everything" at the top).
 */

export function useWords() {
  const { i18n } = useTranslation();
  const uk = i18n.language.startsWith("uk");
  return (u: string, e: string) => (uk ? u : e);
}

/** Gigabytes in the reader's own way ("1,5" in Ukrainian, "1.5" in English). */
/** Ukrainian noun form for a count: plural(1, "програма", "програми", "програм"). */
export const plural = (n: number, one: string, few: string, many: string) => {
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};

export const gb = (b: number) => (b / 1024 ** 3).toLocaleString(i18n.language?.startsWith("uk") ? "uk-UA" : "en-US", { maximumFractionDigits: b < 10 * 1024 ** 3 ? 1 : 0 });

export function Verdict({ tone, title, text, children }: { tone: "ok" | "warn" | "bad" | "busy"; title: string; text: string; children?: ReactNode }) {
  const w = useWords();
  const color = tone === "ok" ? "text-safe" : tone === "warn" ? "text-warn" : tone === "busy" ? "text-muted" : "text-risk";
  const label = tone === "ok" ? w("Усе гаразд", "All good") : tone === "warn" ? w("Варто глянути", "Worth a look") : tone === "busy" ? w("Зачекай хвилинку", "One moment") : w("Потрібна увага", "Needs attention");
  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-wrap items-center gap-6 rounded-[22px] bg-surface/70 px-7 py-6"
      data-testid="simple-verdict"
    >
      <div className="min-w-0 flex-1">
        {/* The tone in words, unless the title already says the same. */}
        {label !== title && <div className={`text-[0.75rem] font-medium ${color}`}>● {label}</div>}
        <h2 className="mt-1 font-display text-[1.75rem] font-semibold leading-tight tracking-tight">{title}</h2>
        <p className="mt-1.5 max-w-[60ch] text-[0.875rem] leading-relaxed text-muted">{text}</p>
      </div>
      {children}
    </motion.section>
  );
}

export function Tile({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[18px] bg-surface/70 px-5 py-4">
      <div className="flex items-center gap-2 text-[0.75rem] text-muted">
        {icon}
        {label}
      </div>
      <div className="num mt-1.5 font-display text-[1.625rem] font-semibold">{value}</div>
      {sub && <div className="mt-0.5 text-[0.75rem] text-muted">{sub}</div>}
    </div>
  );
}

export const primary = "rounded-xl bg-accent px-4 py-2.5 text-[0.8125rem] font-semibold text-bg transition hover:brightness-110 disabled:opacity-50";
export const quiet = "rounded-xl px-4 py-2.5 text-[0.8125rem] text-muted transition hover:bg-surface hover:text-fg";

// ───────────────────────── State ─────────────────────────

export function SimpleState() {
  const w = useWords();
  const now = useMetrics((s) => s.current);
  const temp = useMonitor((s) => s.frame?.throttle?.temp ?? null);
  const cpu = Math.round(now?.cpuUsage ?? 0);
  const mem = now ? Math.round((now.memUsed / Math.max(1, now.memTotal)) * 100) : 0;
  const disk = now?.disks?.[0];
  const hot = (temp ?? 0) >= 90;
  const busy = cpu >= 85 || mem >= 90;
  const top = (now?.topProcesses ?? []).slice(0, 3);
  return (
    <div className="grid gap-4">
      <Verdict
        tone={hot || busy ? "warn" : "ok"}
        title={hot ? w("Комп'ютер гріється", "The computer is hot") : busy ? w("Комп'ютер навантажений", "The computer is busy") : w("Усе гаразд", "All is well")}
        text={busy && top[0] ? w(`Найбільше зараз працює ${top[0].name.replace(/\.exe$/i, "")}.`, `${top[0].name.replace(/\.exe$/i, "")} is doing the most right now.`) : w("Процесор, пам'ять і температура в нормі.", "Processor, memory and temperature are fine.")}
      >
        <button className={primary} onClick={() => go("processes")}>
          {w("Що працює", "What is running")}
        </button>
      </Verdict>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={<Cpu size={14} />} label={w("Процесор", "Processor")} value={`${cpu}%`} />
        <Tile icon={<MemoryStick size={14} />} label={w("Пам'ять", "Memory")} value={`${mem}%`} sub={now ? `${gb(now.memUsed)} / ${gb(now.memTotal)} ${w("ГБ", "GB")}` : undefined} />
        <Tile icon={<Thermometer size={14} />} label={w("Температура", "Temperature")} value={temp ? `${Math.round(temp)}°` : "—"} />
        <Tile icon={<HardDrive size={14} />} label={w("Вільно на диску", "Free on disk")} value={disk ? `${gb(disk.available)} ${w("ГБ", "GB")}` : "—"} sub={disk?.mount} />
      </div>
    </div>
  );
}

// ───────────────────────── Processes ─────────────────────────

export function SimpleProcesses() {
  const w = useWords();
  const listing = useProcesses((s) => s.listing);
  const [closing, setClosing] = useState<string | null>(null);
  useEffect(() => startPolling(), []);
  const apps = (listing?.rows ?? []).filter((p) => p.kind === "app" && p.pid !== listing?.ownPid).sort((a, b) => b.memory - a.memory).slice(0, 14);
  return (
    <div className="grid gap-4">
      <Verdict tone="ok" title={w(`Відкрито програм: ${apps.length}`, `Programs open: ${apps.length}`)} text={w("Ті, що ти бачиш на екрані. Службові процеси Windows тут не показано — вони в повному вигляді.", "The ones you see on screen. Windows' own processes are not shown here — they are in the full view.")} />
      <ul className="grid gap-2" data-testid="simple-apps">
        {apps.map((p) => (
          <li key={`${p.pid}:${p.start}`} className="flex items-center gap-4 rounded-[16px] bg-surface/70 px-5 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[0.875rem] font-medium">{p.window || p.description || p.name.replace(/\.exe$/i, "")}</div>
              <div className="num text-[0.75rem] text-muted">
                {w("пам'ять", "memory")} {Math.round(p.memory / 1024 ** 2)} {w("МБ", "MB")} · {w("процесор", "CPU")} {Math.round(p.cpu)}%
              </div>
            </div>
            <button
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.75rem] text-muted transition hover:bg-risk/10 hover:text-risk disabled:opacity-50"
              disabled={closing === `${p.pid}`}
              onClick={async () => {
                setClosing(`${p.pid}`);
                try {
                  await endProcess(p, false);
                } finally {
                  setClosing(null);
                }
              }}
            >
              {closing === `${p.pid}` ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}
              {w("Закрити", "Close")}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────────────────────── Disk ─────────────────────────

export function SimpleDisk() {
  const w = useWords();
  const drives = useDisk((s) => s.drives);
  useEffect(() => {
    loadDrives();
    const id = window.setInterval(loadDrives, 5000);
    return () => window.clearInterval(id);
  }, []);
  const low = drives.find((d) => d.available / Math.max(1, d.total) < 0.1);
  return (
    <div className="grid gap-4">
      <Verdict
        tone={low ? "warn" : "ok"}
        title={low ? w(`На диску ${low.mount.replace(/\\$/, "")} мало місця`, `Drive ${low.mount.replace(/\\$/, "")} is low on space`) : w("Місця вистачає", "There is enough space")}
        text={w("Звільнити місце можна в «Догляді» — DelphEye покаже, що безпечно прибрати.", "Free up space in Care — DelphEye shows what is safe to remove.")}
      >
        <button className={primary} onClick={() => go("care")}>
          {w("Звільнити місце", "Free up space")}
        </button>
      </Verdict>
      <UsbHolders />
      <div className="grid gap-3 md:grid-cols-2">
        {drives.map((d) => {
          const used = 1 - d.available / Math.max(1, d.total);
          return (
            <div key={d.mount} className="rounded-[18px] bg-surface/70 px-5 py-4">
              <div className="flex items-center justify-between text-[0.875rem]">
                <span className="font-medium">
                  {d.mount.replace(/\\$/, "")} {d.name && <span className="text-muted">· {d.name}</span>}
                </span>
                <span className="num text-[0.75rem] text-muted">
                  {w("вільно", "free")} {gb(d.available)} {w("з", "of")} {gb(d.total)} {w("ГБ", "GB")}
                </span>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-raised">
                <div className={`h-full rounded-full ${used > 0.9 ? "bg-warn" : "bg-accent"}`} style={{ width: `${Math.round(used * 100)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ───────────────────────── Care: putting things in order ─────────────────────────

/** One page for the three everyday chores: the clutter, a slow start, out-of-date programs. */
export function Care() {
  const w = useWords();
  const cl = useCleanup();
  const st = useStartup();
  const up = useUpdates();
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (cl.phase === "idle" && !cl.report) void scan();
    if (!st.report && !st.loading) void loadStartup();
    if (up.phase === "idle" && !up.checkedAt) void checkUpdates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const junk = cl.report ? selectedBytes(cl.report, cl.selected) : 0;
  const slow = st.report ? recommended(st.report) : [];
  const updates = up.list.filter((p) => !p.ownUpdater);
  const nothing = cl.report && junk < 50 * 1024 ** 2 && st.report && !slow.length && up.phase === "list" && !updates.length;

  const doAll = async () => {
    setAll(true);
    try {
      if (junk > 0) await clean();
      if (slow.length) await disableRecommended(slow);
      if (updates.length) await installUpdates(updates.map((p) => p.id));
    } finally {
      setAll(false);
    }
  };

  const row = (icon: ReactNode, title: string, text: string, action: ReactNode) => (
    <div className="flex flex-wrap items-center gap-4 rounded-[18px] bg-surface/70 px-5 py-4">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[0.9375rem] font-medium">{title}</div>
        <div className="text-[0.8125rem] text-muted">{text}</div>
      </div>
      {action}
    </div>
  );

  return (
    <div className="grid gap-4">
      <Verdict
        tone={nothing ? "ok" : "warn"}
        title={nothing ? w("Усе в порядку", "All in order") : w("Можна привести до ладу", "Things can be put in order")}
        text={w("Сміття, повільний старт і застарілі програми — одним дотиком. Усе, що вимикається, можна повернути в «Журналі».", "Clutter, a slow start and outdated programs — in one tap. Whatever is switched off can be put back in the Journal.")}
      >
        <button className={primary} disabled={all || !!nothing || cl.phase === "scanning"} onClick={doAll} data-testid="care-all">
          {all ? <Loader2 size={15} className="inline animate-spin" /> : <Sparkles size={15} className="mr-1.5 inline" />}
          {w("Привести до ладу", "Put in order")}
        </button>
      </Verdict>
      {row(
        <Trash2 size={18} />,
        w("Сміття", "Clutter"),
        cl.phase === "scanning" || !cl.report ? w("Шукаю…", "Looking…") : cl.result ? w(`Звільнено ${gb(cl.result.freedBytes ?? 0)} ГБ`, `Freed ${gb(cl.result.freedBytes ?? 0)} GB`) : junk < 50 * 1_048_576 ? w("Сміття немає — тут чисто", "No clutter — all clean") : w(`Можна звільнити ${gb(junk)} ГБ`, `${gb(junk)} GB can be freed`),
        <button className={quiet} disabled={!junk || cl.phase === "cleaning"} onClick={() => void clean()}>
          {w("Очистити", "Clean")}
        </button>,
      )}
      {row(
        <Rocket size={18} />,
        w("Старт Windows", "Windows start"),
        !st.report ? w("Дивлюся…", "Looking…") : slow.length ? w(`${slow.length} ${plural(slow.length, "програма гальмує", "програми гальмують", "програм гальмують")} старт і не потрібні одразу`, `${slow.length} programs slow the start and are not needed at once`) : w("Нічого зайвого", "Nothing extra"),
        <button className={quiet} disabled={!slow.length} onClick={() => void disableRecommended(slow)}>
          {w("Прибрати зі старту", "Take off the start")}
        </button>,
      )}
      {row(
        <Package size={18} />,
        w("Оновлення програм", "Program updates"),
        up.phase === "loading" ? w("Перевіряю…", "Checking…") : updates.length ? w(`Доступно: ${updates.length}`, `Available: ${updates.length}`) : w("Усе оновлено", "All up to date"),
        <button className={quiet} disabled={!updates.length || up.phase === "installing"} onClick={() => void installUpdates(updates.map((p) => p.id))}>
          {up.phase === "installing" ? <Loader2 size={14} className="inline animate-spin" /> : w("Оновити все", "Update all")}
        </button>,
      )}
      {nothing && (
        <p className="flex items-center gap-2 text-[0.8125rem] text-safe">
          <CheckCircle2 size={15} />
          {w("Нічого не треба робити.", "Nothing to do.")}
        </p>
      )}
    </div>
  );
}

// ───────────────────────── Modules ─────────────────────────

export function SimpleModules() {
  const w = useWords();
  const { t } = useTranslation();
  const items = (useModules((s) => s.items) ?? []).filter((m) => m.kind === "function");
  const [pauses, setPauses] = useState<Record<string, number>>({});
  useEffect(() => {
    void loadModules();
    invoke<{ key: string; until: number }[]>("shield_pauses").then((l) => setPauses(Object.fromEntries((l ?? []).map((x) => [x.key, x.until])))).catch(() => {});
  }, []);
  /** The built-in modules are one system and stay on; a shield can only be paused (on the full page). */
  const SHIELD: Record<string, string> = { ransom: "shield_ransom", usb: "shield_usb", netwatch: "shield_net", persist: "shield_persist", lolbin: "shield_lolbin", guard: "guard_auto" };
  const key = (id: string) => (id === "timeline" ? "timemachine" : id);
  const paused = items.filter((m) => SHIELD[m.id] && pauses[SHIELD[m.id]] !== undefined);
  return (
    <div className="grid gap-4">
      <Verdict
        tone={paused.length ? "warn" : "ok"}
        title={paused.length ? w(`На паузі: ${paused.length}`, `Paused: ${paused.length}`) : w(`Працюють усі модулі: ${items.length}`, `All ${items.length} modules working`)}
        text={w("Модулі DelphEye працюють разом, як одна система: кожен слухає своє й передає іншим. Захисні можна поставити на паузу в повному вигляді.", "DelphEye's modules work together as one system: each listens to its own part and passes it on. Protective ones can be paused in the full view.")}
      />
      <ul className="grid gap-2">
        {items.map((m) => {
          const p = SHIELD[m.id] && pauses[SHIELD[m.id]] !== undefined;
          return (
            <li key={m.id} className="flex items-center gap-4 rounded-[16px] bg-surface/70 px-5 py-3">
              <span className={`h-2 w-2 shrink-0 rounded-full ${p ? "bg-warn" : "bg-safe"}`} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.875rem] font-medium">{t(`security.map.module.${key(m.id)}`)}</div>
                <div className="text-[0.75rem] leading-snug text-muted">{t(`security.modules.m.${key(m.id)}.does`)}</div>
              </div>
              <span className={`shrink-0 text-[0.75rem] ${p ? "text-warn" : "text-safe"}`}>{p ? w("на паузі", "paused") : w("працює", "working")}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ───────────────────────── Protection ─────────────────────────

export function SimpleSecurity() {
  const w = useWords();
  const report = useSecurity((s) => s.report);
  const scanning = useSecurity((s) => s.phase === "scanning");
  useEffect(() => {
    if (!report && !scanning) void scanSecurity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const score = report ? shieldScore(report) : null;
  const risky = (report?.findings ?? []).filter((f) => f.severity === "high");
  const tone = score === null ? "ok" : score >= 80 && !risky.length ? "ok" : score >= 55 ? "warn" : "bad";
  return (
    <div className="grid gap-4">
      <Verdict
        tone={score === null ? "busy" : tone}
        title={score === null ? w("Перевіряю захист…", "Checking protection…") : tone === "ok" ? w("Ви під захистом", "You are protected") : w("Захист можна посилити", "Protection can be stronger")}
        text={risky.length ? w(`Знайдено важливе: ${risky.length}. Подробиці й виправлення — у повному вигляді.`, `Important findings: ${risky.length}. Details and fixes are in the full view.`) : w("Модулі DelphEye стежать за системою наживо і зупиняють небезпечне.", "DelphEye's modules watch the system live and stop what is dangerous.")}
      >
        <div className="flex items-center gap-4">
          {score !== null && (
            <div className="text-center">
              <div className="num font-display text-[2.25rem] font-semibold">{score}</div>
              <div className="text-[0.6875rem] text-muted">/ 100</div>
            </div>
          )}
          <button className={primary} disabled={scanning} onClick={() => void scanSecurity()}>
            {scanning ? <Loader2 size={15} className="inline animate-spin" /> : <ShieldCheck size={15} className="mr-1.5 inline" />}
            {w("Перевірити", "Check")}
          </button>
        </div>
      </Verdict>
      {risky.slice(0, 4).map((f) => (
        <div key={f.id} className="flex items-center gap-4 rounded-[16px] bg-surface/70 px-5 py-3">
          <span className="h-2 w-2 shrink-0 rounded-full bg-risk" />
          <div className="min-w-0 flex-1 truncate text-[0.875rem]">{f.title}</div>
        </div>
      ))}
    </div>
  );
}
