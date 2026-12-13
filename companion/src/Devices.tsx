import { useEffect, useState } from "react";
import { AddNode } from "./AddNode";
import { can, checkNow, removeNode, useHub } from "./hub";
import { Icon } from "./icons";
import { fingerprint, type Node } from "./nodes";
import { HomeMap } from "./HomeMap";
import { People } from "./People";
import { L } from "./lang";
import { Nest, move } from "./Nest";
import { Deck } from "./Deck";

/** How a device is reached: over the secure link (with the PC key's fingerprint, to compare with the PC's screen), or in the open. */
function Secured({ node }: { node: Node }) {
  const [fp, setFp] = useState<string | null>(null);
  useEffect(() => {
    if (node.key) fingerprint(node.key).then(setFp).catch(() => setFp(null));
  }, [node.key]);
  return node.key ? (
    <p className="muted small" data-testid="secured">
      🔒 {L("Захищений зв'язок (Noise, протокол v1). Ключ ПК:", "Secure link (Noise, protocol v1). PC key:")} <b>{fp ?? "…"}</b>
    </p>
  ) : (
    <p className="muted small warn">{node.kind === "linux" ? L("Сервер на звичайному зв'язку: онови агента на ньому до 0.12, і телефон перейде на захищений сам.", "The server is on the plain link: update its agent to 0.12 and the phone moves to the secure link by itself.") : L("Звичайний зв'язок: онови DelphEye на ПК до 0.10, і телефон перейде на захищений сам.", "Plain link: update DelphEye on the PC to 0.10 and the phone moves to the secure link by itself.")}</p>
  );
}

/** Every paired PC and server; one opens into its full panel. */
export function Devices({ open, setOpen, path, setPath }: { open: Node | null; setOpen: (n: Node | null) => void; path: string[]; setPath: (p: string[]) => void }) {
  const s = useHub();
  const [adding, setAdding] = useState(s.nodes.length === 0);
  const [forgetting, setForgetting] = useState(false);
  const [checking, setChecking] = useState(false);

  if (open) {
    const l = s.live[open.id];
    return (
      <>
        <Nest node={open} path={path} go={setPath} leave={() => setOpen(null)} />
        {path.length === 0 && l?.forgotten && (
          <div className="confirm" data-testid="forgotten">
            <p className="error">{L(`${open.name} не впізнає цей телефон. Під'єднай його знову — код чи QR на ПК, у розділі «Телефон».`, `${open.name} does not recognise this phone. Connect it again — the code or QR is on the PC, in the Phone section.`)}</p>
            <div className="actions">
              <button
                className="primary"
                onClick={() => {
                  removeNode(open.id);
                  setOpen(null);
                  setAdding(true);
                }}
              >
                {L("Під'єднати знову", "Connect again")}
              </button>
            </div>
          </div>
        )}
        {path.length === 0 && <Secured node={open} />}
        {path.length > 0 ? null : forgetting ? (
          <div className="confirm">
            <p>{L(`Прибрати ${open.name} з телефона? Щоб повернути, треба буде знову ввести код.`, `Remove ${open.name} from the phone? To bring it back you will enter the code again.`)}</p>
            <div className="actions">
              <button
                className="primary"
                onClick={() => {
                  removeNode(open.id);
                  setForgetting(false);
                  setOpen(null);
                }}
              >
                {L("Так, прибрати", "Yes, remove")}
              </button>
              <button onClick={() => setForgetting(false)}>{L("Ні", "No")}</button>
            </div>
          </div>
        ) : (
          <button className="ghost" onClick={() => setForgetting(true)}>
            {L("Прибрати цей пристрій з телефона", "Remove this device from the phone")}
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

  return (
    <div className="screen">
      <Deck nodes={s.nodes} open={(n) => move(() => setOpen(n))} />
      <section className="card">
        <div className="card-head">
          <h2>{L("Зв'язок", "Connection")}</h2>
          <button className="icon-btn" onClick={check} disabled={checking} aria-label={L("Перевірити зв'язок", "Check the connection")}>
            <Icon name="network" />
          </button>
        </div>
        <p className="muted small">{checking ? L("Перевіряю всі пристрої й, якщо треба, шукаю їх у мережі…", "Checking every device and, if needed, looking for them on the network…") : L("Перевіряється сам: на зв'язку — раз на 15 с, а того, що замовк, шукаю за іншими адресами й щораз рідше, щоб не тратити батарею. Можна й зараз:", "It checks itself: every 15 s while in touch; one that went quiet I look for at its other addresses, less and less often, to save the battery. Or now:")}</p>
        <button onClick={check} disabled={checking}>
          {checking ? L("Перевіряю…", "Checking…") : L("Перевірити зв'язок", "Check the connection")}
        </button>
      </section>
      {s.nodes.length > 0 && can.control(s.role) && <HomeMap />}
      {s.nodes.length > 0 && s.role === "admin" && <People />}
      {adding ? (
        <AddNode done={() => setAdding(false)} />
      ) : (
        <button className="primary" onClick={() => setAdding(true)}>
          + {L("Додати ПК чи сервер", "Add a PC or server")}
        </button>
      )}
    </div>
  );
}
