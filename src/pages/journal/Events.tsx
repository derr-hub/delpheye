import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Activity, Bell, Gamepad2, Globe, ShieldHalf, Usb } from "lucide-react";

export interface EventItem {
  at: number;
  source: "timeline" | "action" | "alert" | "game" | "device" | "net";
  kind: string;
  level: "info" | "warn" | "risk";
  name: string;
  titleUk: string | null;
  titleEn: string | null;
  bodyUk: string | null;
  bodyEn: string | null;
  data: Record<string, unknown>;
}

type Span = "day" | "week";
const SOURCES = ["all", "timeline", "action", "alert", "game", "device", "net"] as const;
const ICON = { timeline: Activity, action: ShieldHalf, alert: Bell, game: Gamepad2, device: Usb, net: Globe } as const;
const LEVEL = { info: "var(--color-muted)", warn: "var(--color-warn)", risk: "var(--color-risk)" } as const;

/** Words for an event, in the language shown: ready words where the source has them, else from its kind. */
export function wordsOf(e: EventItem, t: (k: string, v?: Record<string, unknown>) => string, uk: boolean): string {
  const ready = uk ? e.titleUk : e.titleEn;
  if (ready) return ready;
  switch (e.source) {
    case "timeline": {
      const action = typeof e.data.action === "string" ? e.data.action : "";
      const what = t(`journal.events.kind.${e.kind}`, { defaultValue: e.kind });
      return action ? `${what}: ${t(`journal.events.action.${action}`, { defaultValue: action })}` : what;
    }
    case "action": {
      const [base, act] = e.kind.split(".");
      return base === "guard" && act ? t(`security.line.event.${act}`, { defaultValue: act }) : t(`journal.events.done.${base}`, { defaultValue: base });
    }
    case "game":
      return t("journal.events.game");
    case "device":
      return t("journal.events.device");
    case "net":
      return t(e.kind === "suspicious" ? "journal.events.netOdd" : "journal.events.netFirst");
    default:
      return e.kind;
  }
}

/** One stream for everything that happened: the time machine, DelphEye's own actions, alerts, games, devices, the network. */
export function Events() {
  const { t, i18n } = useTranslation();
  const uk = i18n.language.startsWith("uk");
  const [span, setSpan] = useState<Span>("day");
  const [source, setSource] = useState<(typeof SOURCES)[number]>("all");
  const [items, setItems] = useState<EventItem[] | null>(null);
  useEffect(() => {
    setItems(null);
    const from = Math.floor(Date.now() / 1000 - (span === "day" ? 86_400 : 7 * 86_400));
    invoke<EventItem[]>("events_list", { from, limit: 600 })
      .then(setItems)
      .catch(() => setItems([]));
  }, [span]);
  const shown = useMemo(() => (items ?? []).filter((e) => source === "all" || e.source === source), [items, source]);
  const time = (at: number) => new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", span === "day" ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at * 1000));

  return (
    <section className="grid gap-3" data-testid="journal-events">
      <div className="flex flex-wrap items-center gap-2">
        {(["day", "week"] as Span[]).map((s) => (
          <button key={s} onClick={() => setSpan(s)} aria-pressed={span === s} className={`rounded-full border px-3 py-1 text-[0.75rem] ${span === s ? "border-accent/50 bg-accent/12 text-accent" : "border-line text-muted hover:text-fg"}`}>
            {t(`journal.events.span.${s}`)}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-line" />
        {SOURCES.map((s) => (
          <button key={s} onClick={() => setSource(s)} aria-pressed={source === s} className={`rounded-full border px-3 py-1 text-[0.75rem] ${source === s ? "border-accent/50 bg-accent/12 text-accent" : "border-line text-muted hover:text-fg"}`} data-testid={`events-source-${s}`}>
            {t(`journal.events.source.${s}`)}
            {items && <span className="num ml-1 opacity-70">{s === "all" ? items.length : items.filter((e) => e.source === s).length}</span>}
          </button>
        ))}
      </div>
      {items === null ? (
        <p className="text-[0.75rem] text-muted">{t("journal.events.loading")}</p>
      ) : shown.length === 0 ? (
        <p className="rounded-card border border-line bg-surface p-5 text-[0.8125rem] text-muted">{t("journal.events.none")}</p>
      ) : (
        <ol className="overflow-hidden rounded-card border border-line bg-surface">
          {shown.map((e, i) => {
            const I = ICON[e.source] ?? Activity;
            const body = uk ? e.bodyUk : e.bodyEn;
            return (
              <li key={`${e.source}-${e.at}-${i}`} className="flex items-start gap-3 border-b border-line/50 px-4 py-2.5 last:border-0" data-source={e.source} data-level={e.level}>
                <span className="num w-[4.5rem] shrink-0 pt-0.5 text-[0.6875rem] text-muted">{time(e.at)}</span>
                <I size={15} className="mt-0.5 shrink-0" style={{ color: LEVEL[e.level] }} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.8125rem] leading-snug">{wordsOf(e, t as never, uk)}</span>
                  {(e.name || body) && <span className="block truncate text-[0.6875rem] text-muted">{[e.name, body].filter(Boolean).join(" — ")}</span>}
                </span>
                <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-[0.625rem] text-muted">{t(`journal.events.source.${e.source}`)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
