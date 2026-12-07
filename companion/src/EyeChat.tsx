import { useState } from "react";
import { mainPc, nodesForEye, useHub } from "./hub";
import { call, why } from "./nodes";

interface Turn {
  who: "me" | "eye";
  text: string;
  via?: string;
}

const ASK = ["Що зараз удома?", "Що було вночі?", "Що буде далі?", "Чи хтось ліз у мережу?", "Що сталося за тиждень?"];

/**
 * The Eye about the whole home: now, what happened, what is coming. It lives on the main PC (with the model
 * chosen there, or plain facts without one); the phone brings along how every other machine is.
 */
export function EyeChat() {
  const s = useHub();
  const pc = mainPc(s);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const ask = async (q: string) => {
    if (!pc || !q.trim()) return;
    setTurns((t) => [...t, { who: "me", text: q }]);
    setText("");
    setBusy(true);
    try {
      const r = await call<{ text: string; via: string }>(pc, "/ask", { question: q, nodes: nodesForEye() }, 90_000);
      setTurns((t) => [...t, { who: "eye", text: r.text, via: r.via }]);
    } catch (e) {
      setTurns((t) => [...t, { who: "eye", text: why(e) }]);
    } finally {
      setBusy(false);
    }
  };

  if (!pc)
    return (
      <section className="card">
        <h2>Око</h2>
        <p className="muted">Око живе на ПК з DelphEye. Під'єднай його — і питай про весь дім: що зараз, що було, що буде.</p>
      </section>
    );

  return (
    <>
      <section className="card eye-intro">
        <h2>Око</h2>
        <p className="muted small">Відповідає про всі пристрої й мережу: що зараз, що було і що буде. Лише з фактів — не вигадує.</p>
        <div className="chips">
          {ASK.map((q) => (
            <button key={q} className="chip" disabled={busy} onClick={() => ask(q)}>
              {q}
            </button>
          ))}
        </div>
      </section>
      <div className="talk">
        {turns.map((t, i) => (
          <p key={i} className={t.who}>
            {t.text}
            {t.via === "rules" && <small className="muted"> · з фактів (модель Ока на ПК не обрана)</small>}
          </p>
        ))}
        {busy && <p className="eye muted">Око дивиться…</p>}
      </div>
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
      >
        <input value={text} placeholder="Запитай Око…" onChange={(e) => setText(e.target.value)} />
        <button className="primary" disabled={busy || !text.trim()}>
          ↑
        </button>
      </form>
    </>
  );
}
