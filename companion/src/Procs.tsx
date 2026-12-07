import { useState } from "react";
import { call, why, type Node } from "./nodes";
import { mb } from "./words";

interface Proc {
  pid: number;
  start?: number;
  name: string;
  title?: string | null;
  cpu: number;
  memory: number;
  app?: boolean;
}

/** What runs on a PC or a server, heaviest first, with a way to end what hangs (after a yes). */
export function Procs({ node }: { node: Node }) {
  const [list, setList] = useState<Proc[] | null>(null);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<Proc | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setList((await call<{ procs: Proc[] }>(node, "/procs")).procs);
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    }
  };

  const end = async (p: Proc) => {
    setBusy(true);
    setSaid(null);
    try {
      await call(node, "/act", { action: "end", pid: p.pid, start: p.start });
      setSaid({ text: `${p.name} завершено.` });
      await load();
    } catch (e) {
      setSaid({ text: why(e), bad: true });
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  return (
    <section className="card">
      <button
        className={`switch ${open ? "on" : ""}`}
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
      >
        <span>Що працює</span>
        <small>{open ? "сховати" : "показати"}</small>
      </button>
      {open && (
        <>
          {!list ? (
            <p className="muted">Читаю…</p>
          ) : (
            <ul className="busy">
              {list.slice(0, 25).map((p) => (
                <li key={`${p.pid}:${p.start ?? 0}`} onClick={() => setAsking(asking?.pid === p.pid ? null : p)} className={asking?.pid === p.pid ? "picked" : ""}>
                  <span>
                    {p.app ? "🪟 " : ""}
                    {p.title || p.name.replace(/\.exe$/i, "")}
                  </span>
                  <b>{Math.round(p.cpu)}%</b>
                  <small className="muted">{mb(p.memory)}</small>
                </li>
              ))}
            </ul>
          )}
          {asking && (
            <div className="confirm">
              <p>Завершити {asking.title || asking.name}? Незбережене в ньому пропаде.</p>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => end(asking)}>
                  Так, завершити
                </button>
                <button onClick={() => setAsking(null)}>Ні</button>
              </div>
            </div>
          )}
          <button className="ghost" onClick={load}>
            Оновити
          </button>
        </>
      )}
      {said && <p className={said.bad ? "error" : "muted small"}>{said.text}</p>}
    </section>
  );
}
