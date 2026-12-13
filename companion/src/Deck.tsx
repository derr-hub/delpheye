import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { can, useHub } from "./hub";
import { call, why, type Node } from "./nodes";
import { Icon } from "./icons";
import { L } from "./lang";
import { haptic } from "./ui";
import { history, Spark, useLive } from "./Nest";

/**
 * The devices as a deck (2.0): full cards side by side, swiped through; the one in the middle stands forward,
 * its neighbours lean back. A tap opens the device's room; holding a card lifts it (a peek) with its quick actions.
 */
export function Deck({ nodes, open }: { nodes: Node[]; open: (n: Node) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const [peek, setPeek] = useState<Node | null>(null);
  const [at, setAt] = useState(0);

  // Depth: each card's distance from the middle sets its lean, size and light.
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    let raf = 0;
    const paint = () => {
      raf = 0;
      const mid = el.scrollLeft + el.clientWidth / 2;
      let best = 0;
      let bestD = Infinity;
      [...el.children].forEach((c, i) => {
        const card = c as HTMLElement;
        const d = (card.offsetLeft + card.offsetWidth / 2 - mid) / el.clientWidth;
        card.style.setProperty("--d", d.toFixed(3));
        if (Math.abs(d) < bestD) {
          bestD = Math.abs(d);
          best = i;
        }
      });
      setAt(best);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    paint();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [nodes.length]);
  useEffect(() => {
    if (nodes.length) haptic(4);
  }, [at, nodes.length]);

  return (
    <>
      <div className="deck" ref={row} data-hscroll>
        {nodes.map((n) => (
          <DeckCard key={n.id} node={n} open={() => open(n)} lift={() => setPeek(n)} />
        ))}
      </div>
      {nodes.length > 1 && (
        <div className="deck-dots">
          {nodes.map((n, i) => (
            <i key={n.id} className={i === at ? "on" : ""} />
          ))}
        </div>
      )}
      {peek && <Peek node={peek} close={() => setPeek(null)} open={() => (setPeek(null), open(peek))} />}
    </>
  );
}

function DeckCard({ node, open, lift }: { node: Node; open: () => void; lift: () => void }) {
  const s = useLive(node, 4000);
  const live = useHub().live[node.id];
  const held = useRef<number | null>(null);
  const lifted = useRef(false);
  const on = live && !live.lost;
  return (
    <button
      className={`deck-card ${on ? "on" : "off"}`}
      style={{ viewTransitionName: `dev-${node.id}` } as CSSProperties}
      onPointerDown={() => {
        lifted.current = false;
        held.current = window.setTimeout(() => {
          lifted.current = true;
          haptic(18);
          lift();
        }, 480);
      }}
      onPointerUp={() => held.current && window.clearTimeout(held.current)}
      onPointerLeave={() => held.current && window.clearTimeout(held.current)}
      onPointerCancel={() => held.current && window.clearTimeout(held.current)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => !lifted.current && open()}
      data-testid="deck-card"
    >
      <span className="dc-top">
        <span className="rt-icon">
          <Icon name={node.kind === "linux" ? "server" : "pc"} />
        </span>
        <span className={`dot ${on ? "on" : ""}`} />
      </span>
      <b className="dc-name">{node.name}</b>
      <small className="muted">{!live ? "…" : live.forgotten ? L("забув телефон", "forgot the phone") : live.lost ? L("не на зв'язку", "out of touch") : node.kind === "linux" ? L("сервер · на зв'язку", "server · in touch") : L("ПК · на зв'язку", "PC · in touch")}</small>
      <span className="dc-big">
        <b>{s ? Math.round(s.cpu ?? 0) : "—"}</b>
        <span>% {L("процесор", "CPU")}</span>
      </span>
      <Spark values={history(node.id).cpu} h={48} />
      <span className="dc-chips">
        <span>
          {L("пам'ять", "mem")} {s ? Math.round(s.ram ?? 0) : "—"}%
        </span>
        {s?.cpuTemp != null && <span>{s.cpuTemp}°</span>}
        {s?.game?.name && <span className="game">🎮 {s.game.name}</span>}
      </span>
    </button>
  );
}

/** A card lifted out of the deck over a blurred home: its quick actions, one tap each. */
function Peek({ node, close, open }: { node: Node; close: () => void; open: () => void }) {
  const s = useLive(node);
  const role = useHub().role;
  const [said, setSaid] = useState<string | null>(null);
  const act = async (action: string) => {
    try {
      await call(node, "/act", { action });
      haptic(20);
      setSaid(L("Готово.", "Done."));
      window.setTimeout(close, 700);
    } catch (e) {
      setSaid(why(e));
    }
  };
  return createPortal(
    <div className="peek" onClick={close}>
      <div className="peek-card" onClick={(e) => e.stopPropagation()}>
        <b>{node.name}</b>
        <small className="muted">
          {s ? `${L("процесор", "CPU")} ${Math.round(s.cpu ?? 0)}% · ${L("пам'ять", "mem")} ${Math.round(s.ram ?? 0)}%${s.cpuTemp != null ? ` · ${s.cpuTemp}°` : ""}` : "…"}
        </small>
        <Spark values={history(node.id).cpu} h={56} />
      </div>
      <div className="peek-menu" onClick={(e) => e.stopPropagation()}>
        <button onClick={open}>
          <Icon name="chevron" /> {L("Відкрити", "Open")}
        </button>
        {can.control(role) && node.kind !== "linux" && (
          <>
            <button onClick={() => act("lock")}>
              <Icon name="lock" /> {L("Заблокувати", "Lock")}
            </button>
            <button onClick={() => act("screen-off")}>
              <Icon name="screenOff" /> {L("Вимкнути екран", "Screen off")}
            </button>
            <button onClick={() => act("sleep")}>
              <Icon name="moon" /> {L("Приспати", "Sleep")}
            </button>
          </>
        )}
        {said && <p className="muted small">{said}</p>}
      </div>
    </div>,
    document.body,
  );
}
