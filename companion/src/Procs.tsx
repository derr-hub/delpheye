import { useState } from "react";
import { Skeleton } from "./Skeleton";
import { call, why, type Node } from "./nodes";
import { mb } from "./words";
import { L } from "./lang";
import { confirmed } from "./ui";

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
    // Closing a program on another computer: the admin's fingerprint first.
    if (!(await confirmed(L(`Закрити ${p.name}?`, `Close ${p.name}?`), L("Незбережене в ній може пропасти", "Unsaved work in it may be lost")))) return;
    setBusy(true);
    setSaid(null);
    try {
      await call(node, "/act", { action: "end", pid: p.pid, start: p.start });
      setSaid({ text: L(`${p.name} завершено.`, `${p.name} ended.`) });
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
        <span>{L("Що працює", "What is running")}</span>
        <small>{open ? L("сховати", "hide") : L("показати", "show")}</small>
      </button>
      {open && (
        <>
          {!list ? (
            <Skeleton rows={4} />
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
              <p>{L(`Завершити ${asking.title || asking.name}? Незбережене в ньому пропаде.`, `End ${asking.title || asking.name}? Anything unsaved in it is lost.`)}</p>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => end(asking)}>
                  {L("Так, завершити", "Yes, end it")}
                </button>
                <button onClick={() => setAsking(null)}>{L("Ні", "No")}</button>
              </div>
            </div>
          )}
          <button className="ghost" onClick={load}>
            {L("Оновити", "Refresh")}
          </button>
        </>
      )}
      {said && <p className={said.bad ? "error" : "muted small"}>{said.text}</p>}
    </section>
  );
}
