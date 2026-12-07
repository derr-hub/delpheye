import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { AlertTriangle, ArrowRight, CheckCircle2, Info, Wand2, XCircle } from "lucide-react";
import { go } from "../lib/app";
import { insights, type Insight, type Tone } from "../lib/sections";
import { proposeAct } from "../lib/eyeBrain";
import { useEye } from "../lib/eye";

const LOOK: Record<Tone, { icon: typeof Info; color: string }> = {
  bad: { icon: XCircle, color: "var(--color-risk)" },
  warn: { icon: AlertTriangle, color: "var(--color-warn)" },
  info: { icon: Info, color: "var(--color-accent)" },
  good: { icon: CheckCircle2, color: "var(--color-safe)" },
};

/**
 * Three main things today: every section says what matters to it, and only the three that matter most across
 * the whole computer are shown — each with the one step that answers it.
 */
export function TopThree() {
  const { t, i18n } = useTranslation();
  const [list, setList] = useState<Insight[] | null>(null);
  // Something done through the Eye (a shield turned on, autostart cleaned) changes what matters: look again.
  const done = useEye((s) => s.turns.filter((x) => x.card && "state" in x.card && x.card.state !== "plan").length);
  useEffect(() => {
    let alive = true;
    const load = () => insights().then((l) => alive && setList(l.slice(0, 3)));
    load();
    // The moment changes (a game, a full disk, an alert): look again every two minutes.
    const id = window.setInterval(load, 120_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
    // The cards are worded when they are made: a new language words them again.
  }, [done, i18n.language]);

  return (
    <motion.section
      variants={{ hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0 } }}
      className="col-span-12 rounded-card border border-line bg-surface p-5"
      data-testid="top-three"
    >
      <h2 className="text-[0.9375rem] font-semibold">{t("sections.top.title")}</h2>
      {list === null ? (
        <p className="mt-2 text-[0.75rem] text-muted">{t("sections.top.loading")}</p>
      ) : list.length === 0 ? (
        <p className="mt-2 flex items-center gap-2 text-[0.8125rem] text-muted" data-testid="top-three-none">
          <CheckCircle2 size={15} className="text-safe" />
          {t("sections.top.none")}
        </p>
      ) : (
        <ol className="mt-3 grid gap-3 md:grid-cols-3">
          {list.map((x, i) => {
            const L = LOOK[x.tone];
            const I = L.icon;
            return (
              <li key={x.id} className="flex flex-col gap-2 rounded-xl border border-line bg-raised/40 p-3.5" style={{ boxShadow: `inset 3px 0 0 ${L.color}` }} data-insight={x.id} data-tone={x.tone}>
                <div className="flex items-start gap-2">
                  <span className="num mt-0.5 text-[0.6875rem] font-semibold text-muted">{i + 1}</span>
                  <I size={15} className="mt-0.5 shrink-0" style={{ color: L.color }} />
                  <span className="text-[0.8125rem] font-semibold leading-snug">{x.title}</span>
                </div>
                <p className="text-[0.75rem] leading-relaxed text-muted">{x.text}</p>
                <div className="mt-auto flex flex-wrap gap-1.5">
                  {x.act && (
                    <button onClick={() => proposeAct(x.act!.action, x.act!.args)} className="flex items-center gap-1 rounded-md bg-accent/12 px-2 py-1 text-[0.6875rem] font-medium text-accent hover:bg-accent/20" data-testid="top-three-act">
                      <Wand2 size={12} />
                      {t("sections.top.do")}
                    </button>
                  )}
                  {x.page && (
                    <button onClick={() => go(x.page!)} className="flex items-center gap-1 rounded-md px-2 py-1 text-[0.6875rem] text-muted hover:bg-raised hover:text-fg">
                      {t("sections.top.open")}
                      <ArrowRight size={12} />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </motion.section>
  );
}
