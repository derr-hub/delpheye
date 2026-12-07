import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Hourglass, TrendingDown, TrendingUp, Minus } from "lucide-react";
import { useFmt } from "../../lib/format";

export interface Effect {
  id: number;
  at: number;
  kind: "startup" | "space";
  what: string[];
  metric: "boot" | "idleRam" | "space";
  before: number | null;
  after: number | null;
  verdict: "better" | "same" | "worse" | "waiting";
  readyAt: number | null;
  refilled: number | null;
}

const TONE = { better: "var(--color-safe)", same: "var(--color-muted)", worse: "var(--color-warn)", waiting: "var(--color-muted)" } as const;
const ICON = { better: TrendingDown, same: Minus, worse: TrendingUp, waiting: Hourglass } as const;

/** Before and after: what each change DelphEye made actually did, read back from the time machine. */
export function Effects() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [list, setList] = useState<Effect[] | null>(null);
  useEffect(() => {
    invoke<Effect[]>("effects_list", { days: 60 })
      .then(setList)
      .catch(() => setList([]));
  }, []);
  if (!list?.length) return null;

  const value = (e: Effect, v: number | null) => (v === null ? "—" : e.metric === "boot" ? fmt.duration(v) : e.metric === "idleRam" ? `${Math.round(v)}%` : fmt.bytes(v));
  return (
    <section className="rounded-card border border-line bg-surface p-5" data-testid="journal-effects">
      <h2 className="text-[0.875rem] font-semibold">{t("journal.effects.title")}</h2>
      <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">{t("journal.effects.lead")}</p>
      <ul className="mt-3 grid gap-2">
        {list.slice(0, 8).map((e) => {
          const I = ICON[e.verdict];
          const max = Math.max(e.before ?? 0, e.after ?? 0, 1);
          return (
            <li key={e.id} className="grid gap-2 rounded-xl border border-line bg-raised/40 p-3.5 sm:grid-cols-[minmax(0,1fr)_16rem]" data-effect={e.verdict}>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[0.8125rem] font-medium">
                  <I size={15} style={{ color: TONE[e.verdict] }} />
                  {t(`journal.effects.what.${e.kind}`, { count: e.what.length, names: e.what.slice(0, 3).join(", ") })}
                </div>
                <div className="mt-0.5 text-[0.6875rem] text-muted">
                  {fmt.dateTime(e.at)} · {t(`journal.effects.metric.${e.metric}`)}
                </div>
                <div className="mt-1 text-[0.75rem]" style={{ color: TONE[e.verdict] }}>
                  {e.verdict === "waiting" ? t("journal.effects.waiting", { when: e.readyAt ? fmt.dateTime(e.readyAt) : "—" }) : e.metric === "space" ? t(`journal.effects.spaceVerdict.${e.verdict}`, { refilled: fmt.bytes(e.refilled ?? 0) }) : t(`journal.effects.verdict.${e.verdict}`)}
                </div>
              </div>
              {e.metric !== "space" ? (
                <div className="grid content-center gap-1.5 text-[0.6875rem]">
                  {(["before", "after"] as const).map((k) => (
                    <div key={k} className="grid grid-cols-[3.5rem_minmax(0,1fr)_4rem] items-center gap-2">
                      <span className="text-muted">{t(`journal.effects.${k}`)}</span>
                      <span className="h-1.5 overflow-hidden rounded-full bg-line">
                        <span className="block h-full rounded-full" style={{ width: `${((e[k] ?? 0) / max) * 100}%`, background: k === "before" ? "var(--color-line-strong)" : TONE[e.verdict] }} />
                      </span>
                      <span className="num text-right">{value(e, e[k])}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-end gap-2 text-[0.75rem]">
                  <span className="text-muted">{t("journal.effects.freed")}</span>
                  <span className="num font-medium">{fmt.bytes(e.before ?? 0)}</span>
                  <ArrowRight size={12} className="text-muted" />
                  <span className="num" style={{ color: TONE[e.verdict] }}>
                    {t("journal.effects.freeNow", { value: value(e, e.after) })}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
