import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call, type Node } from "./nodes";
import { L, lang } from "./lang";
/** "06:42" — the hour and minute only. */
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
import { CountUp, haptic } from "./ui";
import { LivingEye } from "./LivingEye";

/**
 * The home's Stories (2.0): the morning report as cards to tap through, like stories in a messenger. Each card
 * is a picture that builds itself — the night as a band of light, the events counting up, a crash and its
 * cause, what to do with one tap. Tap the right side for the next, the left for the one before, hold to pause,
 * pull down to close.
 */
export interface Card {
  kind: "night" | "events" | "crash" | "watch" | "todo";
  title: string;
  big?: string | number;
  [k: string]: unknown;
}

const SEEN = "companion.stories.seen";
export const storiesSeen = () => Number(localStorage.getItem(SEEN) ?? 0);

export async function loadStories(pc: Node): Promise<Card[]> {
  const r = await call<{ cards: Card[] }>(pc, "/stories", { en: lang() !== "uk" }, 30_000);
  return r.cards ?? [];
}

const DURATION = 6500;

export function Stories({ cards, pc, close, ask }: { cards: Card[]; pc: Node | null; close: () => void; ask: (q: string) => void }) {
  const [at, setAt] = useState(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [drag, setDrag] = useState(0);
  const from = useRef<{ x: number; y: number; t: number } | null>(null);
  const card = cards[at];

  useEffect(() => {
    localStorage.setItem(SEEN, String(Date.now()));
    haptic(10);
  }, []);
  // The card's time runs out, then the next one.
  useEffect(() => {
    setProgress(0);
  }, [at]);
  useEffect(() => {
    if (paused) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      setProgress((p) => {
        const n = p + (now - last) / DURATION;
        last = now;
        if (n >= 1) {
          if (at < cards.length - 1) setAt(at + 1);
          else close();
          return 0;
        }
        return n;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [at, paused, cards.length]);

  const go = (d: number) => {
    haptic(6);
    const n = at + d;
    if (n < 0) return setAt(0);
    if (n >= cards.length) return close();
    setAt(n);
  };

  return createPortal(
    <div
      className={`stories k-${card.kind}`}
      style={{ transform: drag ? `translateY(${drag}px) scale(${1 - drag / 2000})` : undefined, opacity: drag ? 1 - drag / 600 : undefined }}
      onPointerDown={(e) => {
        from.current = { x: e.clientX, y: e.clientY, t: Date.now() };
        setPaused(true);
      }}
      onPointerMove={(e) => from.current && setDrag(Math.max(0, e.clientY - from.current.y))}
      onPointerUp={(e) => {
        const f = from.current;
        from.current = null;
        setPaused(false);
        if (drag > 120) return close();
        setDrag(0);
        // A short tap: left third back, the rest forward. A long press only paused.
        if (f && Date.now() - f.t < 280 && !(e.target as HTMLElement).closest("button")) go(e.clientX < window.innerWidth / 3 ? -1 : 1);
      }}
    >
      <div className="st-bars">
        {cards.map((_, i) => (
          <span key={i}>
            <i style={{ width: `${i < at ? 100 : i === at ? progress * 100 : 0}%` }} />
          </span>
        ))}
      </div>
      <div className="st-head">
        <LivingEye size={34} mood={card.kind === "crash" ? "check" : "calm"} />
        <b>{L("Око", "The Eye")}</b>
        <small>{L("звіт дому", "the home's report")}</small>
        <button className="st-close" onClick={close} aria-label={L("Закрити", "Close")}>
          ✕
        </button>
      </div>
      <div key={at} className="st-card">
        <h2>{card.title}</h2>
        <Picture card={card} pc={pc} ask={(q) => (close(), ask(q))} />
      </div>
    </div>,
    document.body,
  );
}

/** What each card shows, building itself as it appears. */
function Picture({ card, pc, ask }: { card: Card; pc: Node | null; ask: (q: string) => void }) {
  const [done, setDone] = useState<string | null>(null);
  if (card.kind === "night") {
    const periods = (card.periods as { from: number; to: number; state: string; words: string }[]) ?? [];
    const a = card.from as number;
    const b = card.to as number;
    const pos = (t: number) => `${((t - a) / Math.max(1, b - a)) * 100}%`;
    return (
      <>
        <p className="st-big">{card.big}</p>
        <div className="st-band">
          {periods.map((p, i) => (
            <span key={i} className={`seg ${p.state}`} style={{ left: pos(p.from), width: `calc(${pos(p.to)} - ${pos(p.from)})`, animationDelay: `${0.2 + i * 0.15}s` }} />
          ))}
        </div>
        <div className="st-scale">
          <span>{clock(a)}</span>
          <span>{clock(b)}</span>
        </div>
        <ul className="st-list">
          {periods.map((p, i) => (
            <li key={i} style={{ animationDelay: `${0.5 + i * 0.12}s` }}>
              <b>
                {clock(p.from)}–{clock(p.to)}
              </b>{" "}
              {p.words}
            </li>
          ))}
          {!periods.length && <li>{L("Без сну й вимкнень — увесь час на варті.", "No sleep, no shutdown — on watch the whole time.")}</li>}
        </ul>
      </>
    );
  }
  if (card.kind === "events") {
    const items = (card.items as { title?: string; fallback?: string; level: string; at: number }[]) ?? [];
    return (
      <>
        <p className="st-big">
          <CountUp value={Number(card.big ?? 0)} ms={1200} />
        </p>
        <p className="st-sub">{Number(card.risky) > 0 ? L(`серйозних: ${card.risky}`, `serious: ${card.risky}`) : L("нічого серйозного", "nothing serious")}</p>
        <ul className="st-list">
          {items.map((x, i) => (
            <li key={i} className={x.level} style={{ animationDelay: `${0.4 + i * 0.12}s` }}>
              <i className="lv" /> {x.title || x.fallback} <small>{clock(x.at)}</small>
            </li>
          ))}
        </ul>
      </>
    );
  }
  if (card.kind === "crash") {
    return (
      <>
        <p className="st-big small">{String(card.app)}</p>
        <p className="st-sub">{L(`вилітав ${card.times} раз(и)`, `crashed ${card.times} time(s)`)}</p>
        <p className="st-cause">{String(card.cause)}</p>
        <span className={`st-badge ${card.certainty}`}>{card.certainty === "exact" ? L("Точно — записано у Windows", "Certain — Windows recorded it") : L("Найімовірніше", "Most likely")}</span>
        {((card.advice as string[]) ?? []).slice(0, 1).map((a) => (
          <p key={a} className="st-advice">
            {a}
          </p>
        ))}
        <button className="st-act" onClick={() => ask(L(`Чому вилітає ${card.app}?`, `Why does ${card.app} crash?`))}>
          {L("Розкажи докладніше", "Tell me more")}
        </button>
      </>
    );
  }
  if (card.kind === "watch") {
    return (
      <>
        <div className="st-moon">☾</div>
        <p className="st-big small">{card.big}</p>
        <p className="st-cause">{String(card.text)}</p>
      </>
    );
  }
  const items = (card.items as { text: string; choice: { label: string; route?: string; body?: Record<string, unknown>; ask?: string } }[]) ?? [];
  return (
    <>
      {!items.length && <p className="st-big small">✓</p>}
      <ul className="st-todo">
        {items.map((x, i) => (
          <li key={i} style={{ animationDelay: `${0.3 + i * 0.15}s` }}>
            <span>{x.text}</span>
            <button
              className="st-act"
              disabled={done === x.text}
              onClick={async () => {
                if (x.choice.ask) return ask(x.choice.ask);
                if (x.choice.route && pc) {
                  await call(pc, x.choice.route, x.choice.body ?? {}).catch(() => {});
                  setDone(x.text);
                  haptic(14);
                }
              }}
            >
              {done === x.text ? "✓" : x.choice.label}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
