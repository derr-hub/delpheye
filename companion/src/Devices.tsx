import { useState } from "react";
import { AddNode } from "./AddNode";
import { checkNow, removeNode, useHub } from "./hub";
import { Icon } from "./icons";
import type { Node } from "./nodes";
import { Panel } from "./Panel";
import { ServerPanel } from "./ServerPanel";

/** Every paired PC and server; one opens into its full panel. */
export function Devices({ open, setOpen }: { open: Node | null; setOpen: (n: Node | null) => void }) {
  const s = useHub();
  const [adding, setAdding] = useState(s.nodes.length === 0);
  const [forgetting, setForgetting] = useState(false);
  const [checking, setChecking] = useState(false);

  if (open) {
    const l = s.live[open.id];
    return (
      <>
        <button className="ghost back" onClick={() => setOpen(null)}>
          <Icon name="back" /> Усі пристрої
        </button>
        {l?.forgotten && <p className="error">{open.name} забув цей телефон. Прибери його й під'єднай знову.</p>}
        {open.kind === "linux" ? <ServerPanel node={open} /> : <Panel node={open} />}
        {forgetting ? (
          <div className="confirm">
            <p>Прибрати {open.name} з телефона? Щоб повернути, треба буде знову ввести код.</p>
            <div className="actions">
              <button
                className="primary"
                onClick={() => {
                  removeNode(open.id);
                  setForgetting(false);
                  setOpen(null);
                }}
              >
                Так, прибрати
              </button>
              <button onClick={() => setForgetting(false)}>Ні</button>
            </div>
          </div>
        ) : (
          <button className="ghost" onClick={() => setForgetting(true)}>
            Прибрати цей пристрій з телефона
          </button>
        )}
      </>
    );
  }

  const check = async () => {
    setChecking(true);
    try {
      await checkNow();
    } finally {
      setChecking(false);
    }
  };
  const ago = (t?: number) => {
    if (!t) return "";
    const s2 = Math.round((Date.now() - t) / 1000);
    return s2 < 10 ? "щойно" : s2 < 60 ? `${s2} с тому` : `${Math.round(s2 / 60)} хв тому`;
  };

  return (
    <div className="screen">
      <section className="card">
        <div className="card-head">
          <h2>Зв'язок</h2>
          <button className="icon-btn" onClick={check} disabled={checking} aria-label="Перевірити зв'язок">
            <Icon name="network" />
          </button>
        </div>
        <p className="muted small">{checking ? "Перевіряю всі пристрої й, якщо треба, шукаю їх у мережі…" : "Перевіряється сам: на зв'язку — раз на 15 с, а того, що замовк, шукаю за іншими адресами й щораз рідше, щоб не тратити батарею. Можна й зараз:"}</p>
        <button onClick={check} disabled={checking}>
          {checking ? "Перевіряю…" : "Перевірити зв'язок"}
        </button>
      </section>
      {s.nodes.map((n) => {
        const l = s.live[n.id];
        const st = l?.status;
        const disk = st?.diskTotal ? 100 - (st.diskFree / st.diskTotal) * 100 : st?.disks?.length ? Math.max(...st.disks.map((d: { used: number; total: number }) => (d.used / Math.max(1, d.total)) * 100)) : null;
        return (
          <section key={n.id} className={`card node ${!l ? "" : l.lost ? "lost" : "ok"}`} onClick={() => setOpen(n)}>
            <div className="node-head">
              <span className={`dev-icon ${l && !l.lost ? "mine" : ""}`}>
                <Icon name={n.kind === "linux" ? "server" : "pc"} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2>{n.name}</h2>
                <p className="muted small">
                  {n.kind === "linux" ? "сервер" : "ПК"} · {n.host} · {!l ? "…" : l.forgotten ? "забув телефон" : l.lost ? "не на зв'язку" : `на зв'язку · ${ago(l.at)}`}
                </p>
              </div>
              <i className={l && !l.lost ? "dot on" : "dot"} />
            </div>
            {st && !l.lost && (
              <p className="small">
                процесор {Math.round(st.cpu)}% · пам'ять {Math.round(st.ram)}%{st.cpuTemp ? ` · ${st.cpuTemp}°` : ""}
                {disk !== null ? ` · диск ${Math.round(disk)}%` : ""}
                {st.game?.name ? ` · 🎮 ${st.game.name}` : ""}
              </p>
            )}
          </section>
        );
      })}
      {adding ? (
        <AddNode done={() => setAdding(false)} />
      ) : (
        <button className="primary" onClick={() => setAdding(true)}>
          + Додати ПК чи сервер
        </button>
      )}
    </div>
  );
}
